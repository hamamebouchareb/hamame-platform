// Slick-Pay API v2 (SATIM CIB / Edahabia) — plain fetch, zero external SDK,
// mirroring src/lib/chargily.ts.
//
// Optional / warn-only integration: when SLICKPAY_PUBLIC_KEY is unset,
// isSlickPayConfigured() is false, the pack checkout UI hides Slick-Pay, and
// Slick-Pay endpoints fail closed with 503.
import { createHmac } from "crypto";

const SANDBOX_BASE = "https://devapi.slick-pay.com/api/v2";
const LIVE_BASE = "https://prodapi.slick-pay.com/api/v2";
const TIMEOUT_MS = 15000;
export const SLICKPAY_MIN_AMOUNT_DZD = 100;

export type SlickPayMode = "sandbox" | "live";

export class SlickPayError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly responseBody?: string;

  constructor(
    message: string,
    opts: { code: string; status?: number; responseBody?: string }
  ) {
    super(message);
    this.name = "SlickPayError";
    this.code = opts.code;
    this.status = opts.status;
    this.responseBody = opts.responseBody;
  }
}

export interface CreateSlickPayInvoiceParams {
  amount: number;
  url: string;
  orderId: string;
  userId: string;
  packName: string;
  firstname?: string | null;
  lastname?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  webhookUrl?: string | null;
  webhookSignature?: string;
}

export interface CreateSlickPayInvoiceResult {
  invoiceId: string;
  paymentUrl: string;
}

export interface SlickPayInvoiceStatus {
  invoiceId: string;
  isPaid: boolean;
  isFailed: boolean;
  status: string | null;
  amount: number | null;
  raw: Record<string, unknown>;
}

function publicKey(): string | null {
  const key = process.env.SLICKPAY_PUBLIC_KEY?.trim();
  return key ? key : null;
}

export function getSlickPayMode(): SlickPayMode {
  return process.env.SLICKPAY_MODE?.trim() === "live" ? "live" : "sandbox";
}

export function getSlickPayBaseUrl(): string {
  return getSlickPayMode() === "live" ? LIVE_BASE : SANDBOX_BASE;
}

export function isSlickPayConfigured(): boolean {
  return Boolean(publicKey());
}

export function getSlickPayWebhookUrl(): string | null {
  const explicit = process.env.SLICKPAY_WEBHOOK_URL?.trim();
  if (explicit) return explicit;
  const apiBase = process.env.API_PUBLIC_URL?.trim();
  if (apiBase) {
    return `${apiBase.replace(/\/+$/, "")}/api/payments/slickpay/webhook`;
  }
  return null;
}

export function computeSlickPayWebhookSignature(
  orderId: string,
  amountDzd: number,
  fallbackToken?: string
): string {
  const secret =
    process.env.SLICKPAY_WEBHOOK_SECRET?.trim() ||
    fallbackToken?.trim() ||
    publicKey() ||
    "slickpay-order-token";
  return createHmac("sha256", secret).update(`${orderId}:${amountDzd}`).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function parseFiniteAmount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const cleaned = value.trim().replace(/\s+/g, "").replace(/,(?=\d{1,2}$)/, ".");
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseCompletedFlag(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return normalized === "1" || normalized === "true" || normalized === "yes";
  }
  return false;
}

async function slickPayRequest(path: string, init: RequestInit): Promise<Record<string, unknown>> {
  const key = publicKey();
  if (!key) {
    throw new SlickPayError("Slick-Pay is not configured", {
      code: "SLICKPAY_NOT_CONFIGURED",
    });
  }

  const response = await fetch(`${getSlickPayBaseUrl()}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const text = await response.text().catch(() => "");
  if (!response.ok) {
    console.error("[slickpay] request failed", {
      mode: getSlickPayMode(),
      method: init.method ?? "GET",
      path,
      status: response.status,
      body: text.slice(0, 500),
    });
    throw new SlickPayError(
      `Slick-Pay ${init.method ?? "GET"} ${path} failed with HTTP ${response.status}`,
      {
        code: "SLICKPAY_HTTP_ERROR",
        status: response.status,
        responseBody: text.slice(0, 500),
      }
    );
  }

  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }

  if (!isRecord(parsed)) {
    throw new SlickPayError(
      `Slick-Pay ${init.method ?? "GET"} ${path} returned an invalid JSON body`,
      {
        code: "SLICKPAY_INVALID_RESPONSE",
        status: response.status,
        responseBody: text.slice(0, 500),
      }
    );
  }

  return parsed;
}

export async function createSlickPayInvoice(
  params: CreateSlickPayInvoiceParams
): Promise<CreateSlickPayInvoiceResult> {
  const contactUuid = process.env.SLICKPAY_CONTACT_UUID?.trim();
  const accountUuid = process.env.SLICKPAY_ACCOUNT_UUID?.trim();
  const webhookUrl = params.webhookUrl !== undefined ? params.webhookUrl : getSlickPayWebhookUrl();
  const webhookSignature =
    params.webhookSignature ?? computeSlickPayWebhookSignature(params.orderId, params.amount);

  const payload: Record<string, unknown> = {
    amount: params.amount,
    url: params.url,
    items: [
      {
        name: params.packName,
        price: params.amount,
        quantity: 1,
      },
    ],
    webhook_signature: webhookSignature,
    webhook_meta_data: [{ orderId: params.orderId, userId: params.userId }],
  };

  if (contactUuid) {
    payload.contact = contactUuid;
  } else {
    payload.firstname = params.firstname?.trim() || "Etudiant";
    payload.lastname = params.lastname?.trim() || "Hamame";
    payload.phone = params.phone?.trim() || "0550000000";
    payload.email = params.email?.trim() || "etudiant@hamame.dz";
    payload.address = params.address?.trim() || "Alger, Algerie";
  }

  if (accountUuid) {
    payload.account = accountUuid;
  }

  if (webhookUrl) {
    payload.webhook_url = webhookUrl;
  }

  const body = await slickPayRequest("/users/invoices", {
    method: "POST",
    body: JSON.stringify(payload),
  });

  const data = isRecord(body.data) ? body.data : body;
  const invoiceId =
    nonEmptyString(data.id) ??
    nonEmptyString(data.invoice_id) ??
    nonEmptyString(body.id) ??
    nonEmptyString(body.invoice_id);
  const paymentUrl =
    nonEmptyString(data.url) ??
    nonEmptyString(data.payment_url) ??
    nonEmptyString(body.url) ??
    nonEmptyString(body.payment_url);

  if (!invoiceId || !paymentUrl) {
    throw new SlickPayError("Slick-Pay invoice response is missing invoiceId or paymentUrl", {
      code: "SLICKPAY_MISSING_PAYMENT_URL",
    });
  }

  return { invoiceId, paymentUrl };
}

const PAID_STATUSES = new Set([
  "paid",
  "payed",
  "completed",
  "succeeded",
  "success",
  "payé",
  "payée",
  "paye",
  "payee",
]);
const FAILED_STATUSES = new Set(["failed", "canceled", "cancelled", "expired", "rejected"]);

export async function getSlickPayInvoice(invoiceId: string): Promise<SlickPayInvoiceStatus> {
  const body = await slickPayRequest(`/users/invoices/${encodeURIComponent(invoiceId)}`, {
    method: "GET",
  });

  const data = isRecord(body.data) ? body.data : body;
  const invoice = isRecord(data.invoice)
    ? data.invoice
    : isRecord(body.invoice)
      ? body.invoice
      : null;

  const rawStatus =
    nonEmptyString(invoice?.status) ??
    nonEmptyString(data.status) ??
    nonEmptyString(body.status);
  const normalizedStatus = rawStatus ? rawStatus.toLowerCase() : null;

  const completed =
    parseCompletedFlag(invoice?.completed) ||
    parseCompletedFlag(invoice?.payed) ||
    parseCompletedFlag(invoice?.is_paid) ||
    parseCompletedFlag(invoice?.isPaid) ||
    parseCompletedFlag(invoice?.paid) ||
    parseCompletedFlag(data.completed) ||
    parseCompletedFlag(data.payed) ||
    parseCompletedFlag(data.is_paid) ||
    parseCompletedFlag(data.isPaid) ||
    parseCompletedFlag(data.paid) ||
    parseCompletedFlag(body.completed) ||
    parseCompletedFlag(body.payed) ||
    parseCompletedFlag(body.is_paid) ||
    parseCompletedFlag(body.isPaid) ||
    parseCompletedFlag(body.paid);

  const isPaid =
    completed || (normalizedStatus !== null && PAID_STATUSES.has(normalizedStatus));
  const isFailed =
    !isPaid && normalizedStatus !== null && FAILED_STATUSES.has(normalizedStatus);

  const amount =
    parseFiniteAmount(invoice?.amount) ??
    parseFiniteAmount(invoice?.total) ??
    parseFiniteAmount(data.amount) ??
    parseFiniteAmount(data.total) ??
    parseFiniteAmount(body.amount) ??
    parseFiniteAmount(body.total);

  return {
    invoiceId:
      nonEmptyString(invoice?.id) ??
      nonEmptyString(invoice?.invoice_id) ??
      nonEmptyString(data.id) ??
      nonEmptyString(data.invoice_id) ??
      nonEmptyString(body.id) ??
      nonEmptyString(body.invoice_id) ??
      invoiceId,
    isPaid,
    isFailed,
    status: normalizedStatus,
    amount,
    raw: body,
  };
}

export function extractSlickPayWebhookIds(payload: unknown): {
  invoiceId: string | null;
  orderId: string | null;
} {
  if (!isRecord(payload)) {
    return { invoiceId: null, orderId: null };
  }

  const data = isRecord(payload.data) ? payload.data : null;
  const invoiceObj = isRecord(payload.invoice) ? payload.invoice : null;

  const invoiceId =
    nonEmptyString(payload.invoice_id) ??
    nonEmptyString(payload.invoiceId) ??
    nonEmptyString(payload.id) ??
    nonEmptyString(data?.invoice_id) ??
    nonEmptyString(data?.invoiceId) ??
    nonEmptyString(data?.id) ??
    nonEmptyString(invoiceObj?.id) ??
    null;

  let orderId =
    nonEmptyString(payload.orderId) ??
    nonEmptyString(payload.order_id) ??
    nonEmptyString(data?.orderId) ??
    nonEmptyString(data?.order_id) ??
    null;

  const metaCandidates = [
    payload.webhook_meta_data,
    payload.meta_data,
    payload.metadata,
    data?.webhook_meta_data,
    data?.meta_data,
    data?.metadata,
  ];

  for (const meta of metaCandidates) {
    if (orderId) break;
    if (Array.isArray(meta)) {
      for (const entry of meta) {
        if (!isRecord(entry)) continue;
        const direct = nonEmptyString(entry.orderId) ?? nonEmptyString(entry.order_id);
        if (direct) {
          orderId = direct;
          break;
        }
        const key = nonEmptyString(entry.key) ?? nonEmptyString(entry.name);
        if (key === "orderId" || key === "order_id") {
          const val = nonEmptyString(entry.value);
          if (val) {
            orderId = val;
            break;
          }
        }
      }
    } else if (isRecord(meta)) {
      orderId = nonEmptyString(meta.orderId) ?? nonEmptyString(meta.order_id) ?? null;
    }
  }

  return { invoiceId, orderId };
}
