// CCP / BaridiMob receipt photos in private object storage, using plain fetch
// + Node's built-in crypto (zero-dependency precedent). Receipts are never
// public: the DB stores only the object path, and admins view them through
// short-lived signed URLs.
//
// Provider precedence:
//   1. Cloudflare R2 (primary, S3-compatible AWS Signature Version 4) when
//      R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and (R2_ENDPOINT or R2_ACCOUNT_ID)
//      are configured.
//   2. Supabase Storage REST API (fallback) when SUPABASE_URL and
//      SUPABASE_SERVICE_ROLE_KEY are configured.
//
// Warn-only: with neither provider configured, isReceiptStorageConfigured() is
// false and the upload endpoint returns 503.

import { createHash, createHmac } from "crypto";

const SIGNED_URL_SECONDS = 600;
const TIMEOUT_MS = 20000;
const R2_REGION = "auto";
const R2_SERVICE = "s3";
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export const RECEIPT_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type ReceiptMime = (typeof RECEIPT_MIME_TYPES)[number];
export const RECEIPT_MAX_BYTES = 10 * 1024 * 1024;

interface R2Config {
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}

interface SupabaseConfig {
  url: string;
  key: string;
  bucket: string;
}

function r2Config(): R2Config | null {
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const explicitEndpoint = process.env.R2_ENDPOINT?.trim().replace(/\/+$/, "");
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const endpoint = explicitEndpoint || (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : "");

  if (!accessKeyId || !secretAccessKey || !endpoint) return null;

  const bucket =
    process.env.R2_RECEIPTS_BUCKET?.trim() ||
    process.env.WALLET_RECEIPTS_BUCKET?.trim() ||
    "hamame-receipts";

  return { endpoint, accessKeyId, secretAccessKey, bucket };
}

function supabaseConfig(): SupabaseConfig | null {
  const url = process.env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;
  const bucket = process.env.WALLET_RECEIPTS_BUCKET?.trim() || "wallet-receipts";
  return { url, key, bucket };
}

export function isReceiptStorageConfigured(): boolean {
  return r2Config() !== null || supabaseConfig() !== null;
}

// --- Cloudflare R2 (AWS SigV4) ---

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function sha256Hex(data: Buffer | Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function getSigningKey(secretAccessKey: string, dateStamp: string): Buffer {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, R2_REGION);
  const kService = hmacSha256(kRegion, R2_SERVICE);
  return hmacSha256(kService, "aws4_request");
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { amzDate, dateStamp: amzDate.slice(0, 8) };
}

function buildR2Target(cfg: R2Config, key: string): { origin: string; host: string; canonicalUri: string } {
  const parsed = new URL(cfg.endpoint);
  const baseSegments = parsed.pathname.split("/").filter((s) => s.length > 0);
  const keySegments = key.replace(/^\/+/, "").split("/").filter((s) => s.length > 0);
  const canonicalUri = "/" + [...baseSegments, cfg.bucket, ...keySegments].map(encodeRfc3986).join("/");
  return { origin: parsed.origin, host: parsed.host, canonicalUri };
}

function signR2Request(
  cfg: R2Config,
  method: "PUT" | "DELETE",
  key: string,
  payloadHash: string,
  extraHeaders: Record<string, string> = {},
  now: Date = new Date()
): { url: string; headers: Record<string, string> } {
  const { origin, host, canonicalUri } = buildR2Target(cfg, key);
  const { amzDate, dateStamp } = formatAmzDate(now);
  const credentialScope = `${dateStamp}/${R2_REGION}/${R2_SERVICE}/aws4_request`;

  const canonicalHeaderMap: Record<string, string> = {
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  for (const [name, value] of Object.entries(extraHeaders)) {
    canonicalHeaderMap[name.toLowerCase()] = value;
  }

  const sortedHeaderNames = Object.keys(canonicalHeaderMap).sort();
  const canonicalHeaders = sortedHeaderNames
    .map((name) => `${name}:${canonicalHeaderMap[name].trim().replace(/\s+/g, " ")}\n`)
    .join("");
  const signedHeaders = sortedHeaderNames.join(";");

  const canonicalRequest = [
    method,
    canonicalUri,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const signature = hmacSha256(getSigningKey(cfg.secretAccessKey, dateStamp), stringToSign).toString("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url: `${origin}${canonicalUri}`,
    headers: {
      ...extraHeaders,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: authorization,
    },
  };
}

function presignR2GetUrl(cfg: R2Config, key: string, now: Date = new Date()): string {
  const { origin, host, canonicalUri } = buildR2Target(cfg, key);
  const { amzDate, dateStamp } = formatAmzDate(now);
  const credentialScope = `${dateStamp}/${R2_REGION}/${R2_SERVICE}/aws4_request`;

  const queryParams: Array<[string, string]> = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${cfg.accessKeyId}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(SIGNED_URL_SECONDS)],
    ["X-Amz-SignedHeaders", "host"],
  ];

  const canonicalQueryString = queryParams
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .sort()
    .join("&");

  const canonicalRequest = [
    "GET",
    canonicalUri,
    canonicalQueryString,
    `host:${host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const signature = hmacSha256(getSigningKey(cfg.secretAccessKey, dateStamp), stringToSign).toString("hex");
  return `${origin}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
}

// --- Supabase Storage (fallback) ---

function supabaseHeaders(key: string, extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${key}`, apikey: key, ...extra };
}

let supabaseBucketReadyKey: string | null = null;

// Idempotent: Supabase answers 400/409 "already exists" on a second create.
async function ensureSupabaseBucket(cfg: SupabaseConfig): Promise<void> {
  const cacheKey = `${cfg.url}|${cfg.bucket}`;
  if (supabaseBucketReadyKey === cacheKey) return;
  const response = await fetch(`${cfg.url}/storage/v1/bucket`, {
    method: "POST",
    headers: supabaseHeaders(cfg.key, { "Content-Type": "application/json" }),
    body: JSON.stringify({
      id: cfg.bucket,
      name: cfg.bucket,
      public: false,
      file_size_limit: RECEIPT_MAX_BYTES,
      allowed_mime_types: [...RECEIPT_MIME_TYPES],
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    if (!/already exists|Duplicate/i.test(text)) {
      throw new Error(`Supabase bucket create failed with HTTP ${response.status}`);
    }
  }
  supabaseBucketReadyKey = cacheKey;
}

// --- Public API ---

export async function uploadReceipt(path: string, bytes: Buffer, mime: ReceiptMime): Promise<void> {
  const r2 = r2Config();
  if (r2) {
    const { url, headers } = signR2Request(r2, "PUT", path, sha256Hex(bytes), { "Content-Type": mime });
    const response = await fetch(url, {
      method: "PUT",
      headers,
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`R2 receipt upload failed with HTTP ${response.status}`);
    }
    return;
  }

  const sb = supabaseConfig();
  if (!sb) throw new Error("Receipt storage is not configured");
  await ensureSupabaseBucket(sb);
  const response = await fetch(`${sb.url}/storage/v1/object/${sb.bucket}/${path}`, {
    method: "POST",
    headers: supabaseHeaders(sb.key, { "Content-Type": mime, "x-upsert": "false" }),
    body: new Uint8Array(bytes),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Supabase receipt upload failed with HTTP ${response.status}`);
  }
}

export async function deleteReceipt(path: string): Promise<void> {
  const r2 = r2Config();
  if (r2) {
    const { url, headers } = signR2Request(r2, "DELETE", path, EMPTY_SHA256);
    await fetch(url, {
      method: "DELETE",
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return;
  }

  const sb = supabaseConfig();
  if (!sb) return;
  await fetch(`${sb.url}/storage/v1/object/${sb.bucket}/${path}`, {
    method: "DELETE",
    headers: supabaseHeaders(sb.key),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

function resolveSupabaseSignedUrl(baseUrl: string, rawSignedUrl: string): string {
  const trimmed = rawSignedUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const normalizedPath = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  if (normalizedPath.startsWith("/storage/v1/")) {
    return `${baseUrl}${normalizedPath}`;
  }
  return `${baseUrl}/storage/v1${normalizedPath}`;
}

export async function signedReceiptUrl(path: string): Promise<string | null> {
  const r2 = r2Config();
  if (r2) {
    return presignR2GetUrl(r2, path);
  }

  const sb = supabaseConfig();
  if (!sb) return null;
  const response = await fetch(`${sb.url}/storage/v1/object/sign/${sb.bucket}/${path}`, {
    method: "POST",
    headers: supabaseHeaders(sb.key, { "Content-Type": "application/json" }),
    body: JSON.stringify({ expiresIn: SIGNED_URL_SECONDS }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as {
    signedURL?: string;
    signedUrl?: string;
  } | null;
  const rawSignedUrl = body?.signedURL ?? body?.signedUrl;
  return rawSignedUrl ? resolveSupabaseSignedUrl(sb.url, rawSignedUrl) : null;
}

// Magic-byte sniff so a renamed non-image can't be stored as a "receipt".
export function sniffReceiptMime(bytes: Buffer): ReceiptMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return null;
}
