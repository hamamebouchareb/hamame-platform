import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { isSentryEnabled, Sentry } from "../sentry";

// AI provider layer — free-tier-only model gate for the AI Study Assistant.
//
// Primary provider: Google's official @google/genai SDK (GEMINI_API_KEY) with
// verified free-tier models (gemini-3.5-flash -> gemini-3.5-flash-lite).
//
// Optional zero-dependency (fetch-based) OpenAI-compatible free-tier fallback chain
// invoked ONLY when all Gemini attempts fail with a retryable failure kind in
// FALLBACK_TRIGGER_KINDS (or when Gemini is unconfigured while a fallback provider
// is configured), and NEVER when the test stub (`injectedJsonGenerator`) is active:
//   1. Cloudflare Workers AI (CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_AI_API_TOKEN)
//   2. Groq (GROQ_API_KEY)

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash";
export const FAST_FALLBACK_GEMINI_MODEL = "gemini-3.5-flash-lite";

const FREE_TIER_MODELS = new Set(["gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-3.6-flash"]);
const GEMINI_MODEL_PATTERN = /^[A-Za-z0-9._-]+$/;

export const DEFAULT_CLOUDFLARE_MODEL = "@cf/qwen/qwen3-30b-a3b-fp8";
const CLOUDFLARE_FREE_TIER_MODELS = new Set([DEFAULT_CLOUDFLARE_MODEL]);

export const GROQ_FREE_TIER_MODELS = [
  "openai/gpt-oss-120b",
  "qwen/qwen3.8-27b",
  "openai/gpt-oss-20b",
] as const;

const FALLBACK_TRIGGER_KINDS = new Set<GeminiFailureKind>([
  "TIMEOUT",
  "PROVIDER_UNAVAILABLE",
  "QUOTA_EXHAUSTED",
  "PROVIDER_ERROR",
  "EMPTY_RESPONSE",
  "SCHEMA_INVALID",
]);

export function getGeminiModel(): string {
  const raw = process.env.GEMINI_MODEL?.trim();
  const model = raw && raw.length > 0 ? raw : DEFAULT_GEMINI_MODEL;
  if (!GEMINI_MODEL_PATTERN.test(model) || !FREE_TIER_MODELS.has(model)) {
    throw new GeminiError(
      "CONFIGURATION",
      `GEMINI_MODEL "${model}" is not a verified free-tier model (allowed: ${[...FREE_TIER_MODELS].join(", ")}). Verify it against a billing-free key first, then extend FREE_TIER_MODELS in src/lib/ai/gemini.ts.`
    );
  }
  return model;
}

function getCloudflareModel(): string {
  const raw = process.env.CLOUDFLARE_AI_MODEL?.trim();
  const model = raw && raw.length > 0 ? raw : DEFAULT_CLOUDFLARE_MODEL;
  if (!CLOUDFLARE_FREE_TIER_MODELS.has(model)) {
    throw new GeminiError(
      "CONFIGURATION",
      `CLOUDFLARE_AI_MODEL "${model}" is not in the verified free-tier allowlist.`
    );
  }
  return model;
}

const DEFAULT_TIMEOUT_MS = 30_000;
export const MIN_GEMINI_TIMEOUT_MS = 3_000;
export const MAX_GEMINI_TIMEOUT_MS = 60_000;

function getTimeoutMs(): number {
  const raw = Number(process.env.GEMINI_TIMEOUT_MS ?? "");
  const timeout = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(timeout, MIN_GEMINI_TIMEOUT_MS), MAX_GEMINI_TIMEOUT_MS);
}

const DEFAULT_MAX_OUTPUT_TOKENS = 3_000;
export const MIN_GEMINI_MAX_TOKENS = 100;
export const MAX_GEMINI_MAX_TOKENS = 8_000;

function getMaxOutputTokens(): number {
  const raw = Number(process.env.GEMINI_MAX_OUTPUT_TOKENS ?? "");
  const value = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MAX_OUTPUT_TOKENS;
  return Math.min(Math.max(value, MIN_GEMINI_MAX_TOKENS), MAX_GEMINI_MAX_TOKENS);
}

export function isGeminiConfigured(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return typeof key === "string" && key.trim().length > 0;
}

export function isCloudflareAiConfigured(): boolean {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const token = process.env.CLOUDFLARE_AI_API_TOKEN?.trim();
  return Boolean(accountId && token);
}

export function isGroqConfigured(): boolean {
  const key = process.env.GROQ_API_KEY;
  return typeof key === "string" && key.trim().length > 0;
}

export function isAnyAiProviderConfigured(): boolean {
  return isGeminiConfigured() || isCloudflareAiConfigured() || isGroqConfigured();
}

export type GeminiFailureKind =
  | "NOT_CONFIGURED"
  | "CONFIGURATION"
  | "QUOTA_EXHAUSTED"
  | "TIMEOUT"
  | "PROVIDER_UNAVAILABLE"
  | "INVALID_REQUEST"
  | "PROVIDER_ERROR"
  | "EMPTY_RESPONSE"
  | "SCHEMA_INVALID";

export class GeminiError extends Error {
  constructor(
    readonly kind: GeminiFailureKind,
    message: string,
    readonly detail?: string
  ) {
    super(message);
    this.name = "GeminiError";
  }
}

// Scrubs API keys (Google AIza/AQ., Groq gsk_, and Bearer tokens) before any log line.
const KEY_LIKE_PATTERN = /(AIza[0-9A-Za-z_-]{10,}|AQ\.[0-9A-Za-z_-]{10,}|gsk_[0-9A-Za-z_-]{10,})/g;
const BEARER_TOKEN_PATTERN = /(Bearer\s+)[0-9A-Za-z._~+/-]{10,}=*/gi;

export function redactKeyLike(text: string): string {
  return text
    .replace(KEY_LIKE_PATTERN, "[redacted]")
    .replace(BEARER_TOKEN_PATTERN, "$1[redacted]");
}

export function classifyGeminiError(err: unknown): GeminiFailureKind {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  const message = redactKeyLike(raw);
  if (/RESOURCE_EXHAUSTED|\b429\b|rate limit|quota/i.test(message)) {
    return "QUOTA_EXHAUSTED";
  }
  if (/\b401\b|\b403\b|UNAUTHENTICATED|PERMISSION_DENIED|API key not valid/i.test(message)) {
    return "CONFIGURATION";
  }
  if (/\b400\b|INVALID_ARGUMENT|malformed/i.test(message)) {
    return "INVALID_REQUEST";
  }
  if (/\b503\b|UNAVAILABLE|overloaded|high demand/i.test(message)) {
    return "PROVIDER_UNAVAILABLE";
  }
  if (/\b504\b|DEADLINE_EXCEEDED|timeout|timed out|aborted/i.test(message)) {
    return "TIMEOUT";
  }
  return "PROVIDER_ERROR";
}

interface GeminiUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface GeminiTextRequest {
  system: string;
  messages: { role: "user" | "assistant"; content: string }[];
  temperature?: number;
}

export interface GeminiJsonRequest {
  system: string;
  user: string;
  jsonSchema: Record<string, unknown>;
  temperature?: number;
  /** Optional schema validator run per candidate so SCHEMA_INVALID can trigger fallbacks. */
  validate?: (result: GeminiJsonResult) => void;
}

export interface GeminiTextResult {
  text: string;
  usage: GeminiUsage;
  model: string;
  timeoutMs: number;
}

export interface GeminiJsonResult {
  data: unknown;
  usage: GeminiUsage;
  model: string;
  timeoutMs: number;
}

export type GeminiJsonGenerator = (request: GeminiJsonRequest) => Promise<GeminiJsonResult>;

// Test-only injection seam. Requires HAMAME_AI_TEST_STUB=1 and refuses in production.
let injectedJsonGenerator: GeminiJsonGenerator | null = null;

export function injectGeminiJsonForTests(generator: GeminiJsonGenerator | null): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Gemini test injection is forbidden when NODE_ENV is production.");
  }
  if (generator !== null && process.env.HAMAME_AI_TEST_STUB !== "1") {
    throw new Error("Gemini test injection requires HAMAME_AI_TEST_STUB=1.");
  }
  injectedJsonGenerator = generator;
}

export type AiSentryCaptureHook = (
  error: unknown,
  context: {
    tags: { feature: "ai_fallback_exhausted" };
    extra: { reason: string; providersTried: string[] };
  }
) => void;

let injectedSentryCapture: AiSentryCaptureHook | null = null;

export function setAiSentryCaptureForTests(hook: AiSentryCaptureHook | null): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Sentry test injection is forbidden when NODE_ENV is production.");
  }
  injectedSentryCapture = hook;
}

function reportAiFallbackExhausted(finalError: unknown, reason: string, providersTried: string[]): void {
  const safeError =
    finalError instanceof GeminiError
      ? new GeminiError(finalError.kind, redactKeyLike(finalError.message))
      : new Error(redactKeyLike(finalError instanceof Error ? finalError.message : String(finalError)));
  const context = {
    tags: { feature: "ai_fallback_exhausted" as const },
    extra: { reason, providersTried: [...providersTried] },
  };
  if (injectedSentryCapture) {
    injectedSentryCapture(safeError, context);
    return;
  }
  if (!isSentryEnabled()) return;
  Sentry.captureException(safeError, context);
}

let client: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiError("NOT_CONFIGURED", "GEMINI_API_KEY is not set — see .env.example.");
  }
  if (!client) {
    client = new GoogleGenAI({ apiKey });
  }
  return client;
}

function usageFrom(response: {
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}): GeminiUsage {
  const usage = response.usageMetadata ?? {};
  return {
    inputTokens: usage.promptTokenCount ?? 0,
    outputTokens: usage.candidatesTokenCount ?? 0,
  };
}

/**
 * Runs a Gemini call using the configured model, retrying once on `FAST_FALLBACK_GEMINI_MODEL`
 * when the configured model is not already `FAST_FALLBACK_GEMINI_MODEL` and fails with any kind
 * in `FALLBACK_TRIGGER_KINDS`.
 */
export async function withGeminiTimeoutFallback<T>(
  run: (model: string) => Promise<T>,
  providersTried?: string[]
): Promise<T> {
  const model = getGeminiModel();
  const canFallback = model !== FAST_FALLBACK_GEMINI_MODEL;
  providersTried?.push(`gemini:${model}`);
  try {
    return await run(model);
  } catch (err) {
    if (canFallback && err instanceof GeminiError && FALLBACK_TRIGGER_KINDS.has(err.kind)) {
      providersTried?.push(`gemini:${FAST_FALLBACK_GEMINI_MODEL}`);
      return await run(FAST_FALLBACK_GEMINI_MODEL);
    }
    throw err;
  }
}

interface OpenAiChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface OpenAiChatResponse {
  choices?: Array<{ message?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

async function callOpenAiCompatible(args: {
  providerLabel: string;
  url: string;
  apiKey: string;
  model: string;
  messages: OpenAiChatMessage[];
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  jsonMode: boolean;
}): Promise<{ text: string; usage: GeminiUsage; model: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), args.timeoutMs);
  try {
    const body: Record<string, unknown> = {
      model: args.model,
      messages: args.messages,
      temperature: args.temperature,
      max_tokens: args.maxTokens,
    };
    if (args.jsonMode) {
      body.response_format = { type: "json_object" };
    }

    const res = await fetch(args.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${args.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = redactKeyLike((await res.text().catch(() => "")).slice(0, 400));
      const kind = classifyGeminiError(new Error(`[${res.status}] ${args.providerLabel}: ${errText}`));
      throw new GeminiError(kind, `[${res.status}] ${args.providerLabel} error`);
    }

    const payload = (await res.json()) as OpenAiChatResponse;
    const text = (payload.choices?.[0]?.message?.content ?? "").trim();
    if (!text) {
      throw new GeminiError("EMPTY_RESPONSE", `${args.providerLabel} returned an empty response.`);
    }
    return {
      text,
      usage: {
        inputTokens: payload.usage?.prompt_tokens ?? 0,
        outputTokens: payload.usage?.completion_tokens ?? 0,
      },
      model: `${args.providerLabel}:${args.model}`,
    };
  } catch (err) {
    if (err instanceof GeminiError) throw err;
    const kind = classifyGeminiError(err);
    throw new GeminiError(kind, redactKeyLike(err instanceof Error ? err.message : String(err)));
  } finally {
    clearTimeout(timer);
  }
}

async function runOpenAiFallbackChain(args: {
  messages: OpenAiChatMessage[];
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  jsonMode: boolean;
  providersTried?: string[];
  validateText?: (candidate: { text: string; usage: GeminiUsage; model: string }) => void;
}): Promise<{ text: string; usage: GeminiUsage; model: string } | null> {
  let lastError: GeminiError | null = null;

  // 1. Cloudflare Workers AI
  if (isCloudflareAiConfigured()) {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID!.trim();
    const token = process.env.CLOUDFLARE_AI_API_TOKEN!.trim();
    const cfModel = getCloudflareModel();
    args.providersTried?.push(`cloudflare:${cfModel}`);
    try {
      const candidate = await callOpenAiCompatible({
        providerLabel: "cloudflare",
        url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1/chat/completions`,
        apiKey: token,
        model: cfModel,
        messages: args.messages,
        temperature: args.temperature,
        maxTokens: args.maxTokens,
        timeoutMs: args.timeoutMs,
        jsonMode: args.jsonMode,
      });
      args.validateText?.(candidate);
      return candidate;
    } catch (err) {
      lastError = err instanceof GeminiError ? err : new GeminiError("PROVIDER_ERROR", redactKeyLike(String(err)));
      console.warn(`[ai:fallback] Cloudflare Workers AI failed (${lastError.kind}), trying next provider.`);
    }
  }

  // 2. Groq (free-tier allowlist tried in order)
  if (isGroqConfigured()) {
    const groqKey = process.env.GROQ_API_KEY!.trim();
    for (const groqModel of GROQ_FREE_TIER_MODELS) {
      args.providersTried?.push(`groq:${groqModel}`);
      try {
        const candidate = await callOpenAiCompatible({
          providerLabel: "groq",
          url: "https://api.groq.com/openai/v1/chat/completions",
          apiKey: groqKey,
          model: groqModel,
          messages: args.messages,
          temperature: args.temperature,
          maxTokens: args.maxTokens,
          timeoutMs: args.timeoutMs,
          jsonMode: args.jsonMode,
        });
        args.validateText?.(candidate);
        return candidate;
      } catch (err) {
        lastError = err instanceof GeminiError ? err : new GeminiError("PROVIDER_ERROR", redactKeyLike(String(err)));
        if (!FALLBACK_TRIGGER_KINDS.has(lastError.kind)) break;
        console.warn(`[ai:fallback] Groq model ${groqModel} failed (${lastError.kind}), trying next.`);
      }
    }
  }

  if (lastError) throw lastError;
  return null;
}

// One plain-text completion (chat turns).
export async function generateGeminiText(request: GeminiTextRequest): Promise<GeminiTextResult> {
  const timeoutMs = getTimeoutMs();
  const maxTokens = getMaxOutputTokens();
  const temperature = request.temperature ?? 0.4;
  const openAiMessages: OpenAiChatMessage[] = [
    { role: "system", content: request.system },
    ...request.messages.map((m) => ({ role: m.role, content: m.content })),
  ];

  const providersTried: string[] = [];

  if (!isGeminiConfigured()) {
    try {
      const fallback = await runOpenAiFallbackChain({
        messages: openAiMessages,
        temperature,
        maxTokens,
        timeoutMs,
        jsonMode: false,
        providersTried,
      });
      if (fallback) return { ...fallback, timeoutMs };
    } catch (fallbackErr) {
      const reason = fallbackErr instanceof GeminiError ? fallbackErr.kind : "PROVIDER_ERROR";
      reportAiFallbackExhausted(fallbackErr, reason, providersTried);
      throw fallbackErr;
    }
    throw new GeminiError("NOT_CONFIGURED", "No AI provider is configured — see .env.example.");
  }

  const contents = request.messages.map((message) => ({
    role: message.role === "assistant" ? "model" : "user",
    parts: [{ text: message.content }],
  }));

  try {
    return await withGeminiTimeoutFallback(async (model) => {
      let response: {
        text?: string;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      try {
        response = await getGeminiClient().models.generateContent({
          model,
          contents,
          config: {
            systemInstruction: request.system,
            temperature,
            maxOutputTokens: maxTokens,
            httpOptions: { timeout: timeoutMs },
          },
        });
      } catch (err) {
        const kind = isGeminiConfigured() ? classifyGeminiError(err) : "NOT_CONFIGURED";
        throw new GeminiError(kind, redactKeyLike(err instanceof Error ? err.message : String(err)));
      }

      const text = (response.text ?? "").trim();
      if (text.length === 0) {
        throw new GeminiError("EMPTY_RESPONSE", "Gemini returned an empty response.");
      }
      return { text, usage: usageFrom(response), model, timeoutMs };
    }, providersTried);
  } catch (err) {
    if (err instanceof GeminiError && FALLBACK_TRIGGER_KINDS.has(err.kind)) {
      try {
        const fallback = await runOpenAiFallbackChain({
          messages: openAiMessages,
          temperature,
          maxTokens,
          timeoutMs,
          jsonMode: false,
          providersTried,
        });
        if (fallback) return { ...fallback, timeoutMs };
      } catch (fallbackErr) {
        const reason = fallbackErr instanceof GeminiError ? fallbackErr.kind : "PROVIDER_ERROR";
        reportAiFallbackExhausted(fallbackErr, reason, providersTried);
        throw fallbackErr;
      }
      reportAiFallbackExhausted(err, err.kind, providersTried);
    }
    throw err;
  }
}

// One structured JSON completion.
export async function generateGeminiJson(request: GeminiJsonRequest): Promise<GeminiJsonResult> {
  if (injectedJsonGenerator !== null) {
    return injectedJsonGenerator(request);
  }
  const timeoutMs = getTimeoutMs();
  const maxTokens = getMaxOutputTokens();
  const temperature = request.temperature ?? 0.3;
  const openAiMessages: OpenAiChatMessage[] = [
    {
      role: "system",
      content: `${request.system}\n\nRespond with a valid JSON object matching this schema:\n${JSON.stringify(request.jsonSchema)}`,
    },
    { role: "user", content: request.user },
  ];

  const parseFallbackJson = (candidate: { text: string; usage: GeminiUsage; model: string }): GeminiJsonResult => {
    const data = extractAndParseJson(candidate.text);
    if (data === null) {
      throw new GeminiError("EMPTY_RESPONSE", "Fallback AI provider returned no parsable JSON.");
    }
    const result: GeminiJsonResult = { data, usage: candidate.usage, model: candidate.model, timeoutMs };
    request.validate?.(result);
    return result;
  };

  const providersTried: string[] = [];

  if (!isGeminiConfigured()) {
    try {
      const fallback = await runOpenAiFallbackChain({
        messages: openAiMessages,
        temperature,
        maxTokens,
        timeoutMs,
        jsonMode: true,
        providersTried,
        validateText: (candidate) => {
          parseFallbackJson(candidate);
        },
      });
      if (fallback) {
        return parseFallbackJson(fallback);
      }
    } catch (fallbackErr) {
      const reason = fallbackErr instanceof GeminiError ? fallbackErr.kind : "PROVIDER_ERROR";
      reportAiFallbackExhausted(fallbackErr, reason, providersTried);
      throw fallbackErr;
    }
    throw new GeminiError("NOT_CONFIGURED", "No AI provider is configured — see .env.example.");
  }

  try {
    return await withGeminiTimeoutFallback(async (model) => {
      let response: {
        parsed?: unknown;
        text?: string;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      try {
        response = await getGeminiClient().models.generateContent({
          model,
          contents: [{ role: "user", parts: [{ text: request.user }] }],
          config: {
            systemInstruction: request.system,
            temperature,
            maxOutputTokens: maxTokens,
            responseMimeType: "application/json",
            responseJsonSchema: request.jsonSchema,
            httpOptions: { timeout: timeoutMs },
          },
        });
      } catch (err) {
        const kind = isGeminiConfigured() ? classifyGeminiError(err) : "NOT_CONFIGURED";
        throw new GeminiError(kind, redactKeyLike(err instanceof Error ? err.message : String(err)));
      }

      const data = response.parsed ?? extractAndParseJson(response.text ?? "");
      if (data === null) {
        throw new GeminiError("EMPTY_RESPONSE", "Gemini returned no parsable JSON.");
      }
      const result: GeminiJsonResult = { data, usage: usageFrom(response), model, timeoutMs };
      request.validate?.(result);
      return result;
    }, providersTried);
  } catch (err) {
    if (err instanceof GeminiError && FALLBACK_TRIGGER_KINDS.has(err.kind)) {
      try {
        const fallback = await runOpenAiFallbackChain({
          messages: openAiMessages,
          temperature,
          maxTokens,
          timeoutMs,
          jsonMode: true,
          providersTried,
          validateText: (candidate) => {
            parseFallbackJson(candidate);
          },
        });
        if (fallback) {
          return parseFallbackJson(fallback);
        }
      } catch (fallbackErr) {
        const reason = fallbackErr instanceof GeminiError ? fallbackErr.kind : "PROVIDER_ERROR";
        reportAiFallbackExhausted(fallbackErr, reason, providersTried);
        throw fallbackErr;
      }
      reportAiFallbackExhausted(err, err.kind, providersTried);
    }
    throw err;
  }
}

function safeParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function extractAndParseJson(text: string): unknown {
  const stripped = text.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "").trim();
  if (!stripped) return null;
  const direct = safeParseJson(stripped);
  if (direct !== null) return direct;
  // Handle ```json ... ``` or prose-wrapped JSON objects from OpenAI-compatible models
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(stripped);
  if (fenceMatch) {
    const fenced = safeParseJson(fenceMatch[1]!.trim());
    if (fenced !== null) return fenced;
  }
  const firstBrace = stripped.indexOf("{");
  const lastBrace = stripped.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return safeParseJson(stripped.slice(firstBrace, lastBrace + 1));
  }
  return null;
}

// Shared zod check used by both structured features so their validation cannot drift.
export function validatedJsonResult<T>(
  result: GeminiJsonResult,
  schema: z.ZodType<T>,
  featureLabel: string
): T {
  const parsed = schema.safeParse(result.data);
  if (!parsed.success) {
    throw new GeminiError(
      "SCHEMA_INVALID",
      `${featureLabel}: Gemini response failed validation.`,
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ")
    );
  }
  return parsed.data;
}
