import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import {
  DEFAULT_GEMINI_MODEL,
  FAST_FALLBACK_GEMINI_MODEL,
  GeminiError,
  classifyGeminiError,
  extractAndParseJson,
  generateGeminiJson,
  getGeminiModel,
  injectGeminiJsonForTests,
  isAnyAiProviderConfigured,
  redactKeyLike,
  setAiSentryCaptureForTests,
  validatedJsonResult,
  withGeminiTimeoutFallback,
} from "./gemini";

// Mocked (no network, no key needed): pins the provider-error classification table
// and the test-injection seam's guards. Nothing here calls Google.

describe("classifyGeminiError", () => {
  it("maps resource exhaustion and 429 to QUOTA_EXHAUSTED", () => {
    assert.equal(classifyGeminiError(new Error('[429] RESOURCE_EXHAUSTED: "quota exceeded"')), "QUOTA_EXHAUSTED");
    assert.equal(classifyGeminiError(new Error("Rate limit hit (429)")), "QUOTA_EXHAUSTED");
    assert.equal(
      classifyGeminiError(
        new Error('{"error":{"code":429,"message":"You exceeded your current quota","status":"RESOURCE_EXHAUSTED"}}')
      ),
      "QUOTA_EXHAUSTED"
    );
  });

  it("maps unauthenticated/permission errors to CONFIGURATION", () => {
    assert.equal(classifyGeminiError(new Error("[401] API key not valid.")), "CONFIGURATION");
    assert.equal(classifyGeminiError(new Error("[403] PERMISSION_DENIED")), "CONFIGURATION");
  });

  it("maps invalid requests to INVALID_REQUEST", () => {
    assert.equal(classifyGeminiError(new Error("[400] INVALID_ARGUMENT: bad schema")), "INVALID_REQUEST");
  });

  it("maps availability problems before generic provider errors", () => {
    assert.equal(classifyGeminiError(new Error("[503] UNAVAILABLE: high demand")), "PROVIDER_UNAVAILABLE");
    assert.equal(classifyGeminiError(new Error("model is currently experiencing high demand")), "PROVIDER_UNAVAILABLE");
  });

  it("maps timeouts and 504 DEADLINE_EXCEEDED to TIMEOUT", () => {
    assert.equal(classifyGeminiError(new Error("Request timed out")), "TIMEOUT");
    assert.equal(classifyGeminiError(new Error('[504] DEADLINE_EXCEEDED: "Deadline expired"')), "TIMEOUT");
    assert.equal(classifyGeminiError(new Error("HTTP 504 gateway timeout")), "TIMEOUT");
  });

  it("maps unknown failures to PROVIDER_ERROR without leaking a key", () => {
    const classified = classifyGeminiError(new Error("weird AQ.FAKEREDACTIONSAMPLE000000000000 failure"));
    assert.equal(classified, "PROVIDER_ERROR");
    assert.doesNotMatch(redactKeyLike("AQ.FAKEREDACTIONSAMPLE000000000000"), /AQ\./);
  });
});

describe("redactKeyLike", () => {
  it("redacts Google keys, Groq keys, and Bearer tokens", () => {
    assert.equal(redactKeyLike("Bearer AIzaSyVeryLongSecretKey1234567890 done"), "Bearer [redacted] done");
    assert.equal(redactKeyLike("key=AQ.Ab8RVeryLongSecret more"), "key=[redacted] more");
    assert.equal(redactKeyLike("groq gsk_SecretGroqKey1234567890 end"), "groq [redacted] end");
    assert.equal(redactKeyLike("Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"), "Authorization: Bearer [redacted]");
  });
});

describe("isAnyAiProviderConfigured", () => {
  const origGemini = process.env.GEMINI_API_KEY;
  const origCfAccount = process.env.CLOUDFLARE_ACCOUNT_ID;
  const origCfToken = process.env.CLOUDFLARE_AI_API_TOKEN;
  const origGroq = process.env.GROQ_API_KEY;

  afterEach(() => {
    if (origGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGemini;
    if (origCfAccount === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
    else process.env.CLOUDFLARE_ACCOUNT_ID = origCfAccount;
    if (origCfToken === undefined) delete process.env.CLOUDFLARE_AI_API_TOKEN;
    else process.env.CLOUDFLARE_AI_API_TOKEN = origCfToken;
    if (origGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origGroq;
  });

  it("returns true when any of Gemini, Cloudflare AI, or Groq is configured", () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_AI_API_TOKEN;
    delete process.env.GROQ_API_KEY;
    assert.equal(isAnyAiProviderConfigured(), false);

    process.env.GROQ_API_KEY = "gsk_test_placeholder";
    assert.equal(isAnyAiProviderConfigured(), true);
    delete process.env.GROQ_API_KEY;

    process.env.CLOUDFLARE_ACCOUNT_ID = "acc123";
    assert.equal(isAnyAiProviderConfigured(), false);
    process.env.CLOUDFLARE_AI_API_TOKEN = "tok123";
    assert.equal(isAnyAiProviderConfigured(), true);
  });
});

describe("getGeminiModel", () => {
  const original = process.env.GEMINI_MODEL;
  afterEach(() => {
    if (original === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = original;
  });

  it("defaults to the verified free-tier model", () => {
    delete process.env.GEMINI_MODEL;
    assert.equal(getGeminiModel(), DEFAULT_GEMINI_MODEL);
    assert.equal(DEFAULT_GEMINI_MODEL, "gemini-3.5-flash");
  });

  it("accepts gemini-3.6-flash as a valid allowlisted model and rejects unlisted models", () => {
    process.env.GEMINI_MODEL = "gemini-3.6-flash";
    assert.equal(getGeminiModel(), "gemini-3.6-flash");

    process.env.GEMINI_MODEL = "gemini-99-unlisted";
    assert.throws(
      () => getGeminiModel(),
      (err: unknown) => err instanceof GeminiError && err.kind === "CONFIGURATION"
    );
  });

  it("rejects a model id with URL-hostile characters (fail loud, never pass through)", () => {
    process.env.GEMINI_MODEL = "evil/../../admin";
    assert.throws(() => getGeminiModel(), GeminiError);
    assert.throws(() => getGeminiModel(), (err: unknown) => (err as GeminiError).kind === "CONFIGURATION");
  });
});

describe("injectGeminiJsonForTests guards", () => {
  const original = process.env.HAMAME_AI_TEST_STUB;
  beforeEach(() => {
    delete process.env.HAMAME_AI_TEST_STUB;
    injectGeminiJsonForTests(null);
  });
  afterEach(() => {
    if (original === undefined) delete process.env.HAMAME_AI_TEST_STUB;
    else process.env.HAMAME_AI_TEST_STUB = original;
    injectGeminiJsonForTests(null);
  });

  it("refuses to arm a stub without the explicit HAMAME_AI_TEST_STUB=1 flag", () => {
    const stub = async () => ({ data: null, usage: { inputTokens: 0, outputTokens: 0 }, model: "stub", timeoutMs: 1 });
    assert.throws(() => injectGeminiJsonForTests(stub), /HAMAME_AI_TEST_STUB/);
  });

  it("arms a stub only when the flag is set, and clearing always disarms", () => {
    const stub = async () => ({ data: null, usage: { inputTokens: 0, outputTokens: 0 }, model: "stub", timeoutMs: 1 });
    process.env.HAMAME_AI_TEST_STUB = "1";
    injectGeminiJsonForTests(stub);
    injectGeminiJsonForTests(null);
  });
});

describe("validatedJsonResult", () => {
  const schema = z.object({ a: z.number().int() });
  it("returns parsed data for a valid payload", () => {
    const value = validatedJsonResult({ data: { a: 3 }, usage: { inputTokens: 1, outputTokens: 1 }, model: "m", timeoutMs: 1 }, schema, "test");
    assert.deepEqual(value, { a: 3 });
  });

  it("throws SCHEMA_INVALID on a malformed payload (the zod check is the contract)", () => {
    assert.throws(
      () => validatedJsonResult({ data: { a: "no" }, usage: { inputTokens: 1, outputTokens: 1 }, model: "m", timeoutMs: 1 }, schema, "test"),
      (err: unknown) => (err as GeminiError).kind === "SCHEMA_INVALID"
    );
  });
});

describe("generateGeminiJson (public path, injected stub)", () => {
  const originalStubFlag = process.env.HAMAME_AI_TEST_STUB;
  const baseRequest = {
    system: "sys",
    user: "user text",
    jsonSchema: {} as Record<string, unknown>,
  };

  beforeEach(() => {
    process.env.HAMAME_AI_TEST_STUB = "1";
  });

  afterEach(() => {
    if (originalStubFlag === undefined) delete process.env.HAMAME_AI_TEST_STUB;
    else process.env.HAMAME_AI_TEST_STUB = originalStubFlag;
    injectGeminiJsonForTests(null);
  });

  it("routes the call through the armed stub and returns its structured result", async () => {
    let sawSystem = "";
    let sawUser = "";
    injectGeminiJsonForTests(async (request) => {
      sawSystem = request.system;
      sawUser = request.user;
      return {
        data: { ok: 1 },
        usage: { inputTokens: 2, outputTokens: 3 },
        model: "stub",
        timeoutMs: 1,
      };
    });
    const result = await generateGeminiJson(baseRequest);
    assert.equal(sawSystem, "sys");
    assert.equal(sawUser, "user text");
    assert.deepEqual(result.data, { ok: 1 });
    assert.deepEqual(result.usage, { inputTokens: 2, outputTokens: 3 });
  });

  it("propagates an armed quota failure as the same GeminiError kind (the route refunds on this)", async () => {
    injectGeminiJsonForTests(async () => {
      throw new GeminiError("QUOTA_EXHAUSTED", '429 RESOURCE_EXHAUSTED: "quota exceeded"');
    });
    await assert.rejects(
      generateGeminiJson(baseRequest),
      (err: unknown) => err instanceof GeminiError && err.kind === "QUOTA_EXHAUSTED"
    );
  });
});

describe("extractAndParseJson", () => {
  it("strips <think>...</think> reasoning blocks before parsing JSON", () => {
    const raw = `<think>Let me analyze {some: "draft"} carefully.\nStep 2...</think>\n{"directExplanation":"ok","learningPoints":["a"]}`;
    assert.deepEqual(extractAndParseJson(raw), {
      directExplanation: "ok",
      learningPoints: ["a"],
    });

    const fenced = `<THINK>\nreasoning\n</THINK>\n\`\`\`json\n{"ok":true}\n\`\`\``;
    assert.deepEqual(extractAndParseJson(fenced), { ok: true });
  });
});

describe("withGeminiTimeoutFallback", () => {
  const originalModel = process.env.GEMINI_MODEL;
  afterEach(() => {
    if (originalModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = originalModel;
  });

  it("retries once on gemini-3.5-flash-lite on retryable failure kinds when GEMINI_MODEL is unset", async () => {
    delete process.env.GEMINI_MODEL;
    for (const kind of [
      "TIMEOUT",
      "PROVIDER_UNAVAILABLE",
      "QUOTA_EXHAUSTED",
      "EMPTY_RESPONSE",
      "PROVIDER_ERROR",
      "SCHEMA_INVALID",
    ] as const) {
      const seen: string[] = [];
      const result = await withGeminiTimeoutFallback(async (model) => {
        seen.push(model);
        if (model === DEFAULT_GEMINI_MODEL) {
          throw new GeminiError(kind, `fail ${kind}`);
        }
        return { model, ok: true };
      });
      assert.deepEqual(seen, [DEFAULT_GEMINI_MODEL, FAST_FALLBACK_GEMINI_MODEL]);
      assert.deepEqual(result, { model: FAST_FALLBACK_GEMINI_MODEL, ok: true });
    }
  });

  it("falls back to gemini-3.5-flash-lite even when GEMINI_MODEL is explicitly set to another model", async () => {
    for (const configured of [DEFAULT_GEMINI_MODEL, "gemini-3.6-flash"] as const) {
      process.env.GEMINI_MODEL = configured;
      const seen: string[] = [];
      const result = await withGeminiTimeoutFallback(async (model) => {
        seen.push(model);
        if (model === configured) {
          throw new GeminiError("TIMEOUT", "504 DEADLINE_EXCEEDED");
        }
        return { model, ok: true };
      });
      assert.deepEqual(seen, [configured, FAST_FALLBACK_GEMINI_MODEL]);
      assert.deepEqual(result, { model: FAST_FALLBACK_GEMINI_MODEL, ok: true });
    }
  });

  it("does not fall back on CONFIGURATION, INVALID_REQUEST, or when GEMINI_MODEL is already flash-lite", async () => {
    delete process.env.GEMINI_MODEL;
    for (const kind of ["CONFIGURATION", "INVALID_REQUEST"] as const) {
      const seenNonRetryable: string[] = [];
      await assert.rejects(
        withGeminiTimeoutFallback(async (model) => {
          seenNonRetryable.push(model);
          throw new GeminiError(kind, `non-retryable ${kind}`);
        }),
        (err: unknown) => err instanceof GeminiError && err.kind === kind
      );
      assert.deepEqual(seenNonRetryable, [DEFAULT_GEMINI_MODEL]);
    }

    process.env.GEMINI_MODEL = FAST_FALLBACK_GEMINI_MODEL;
    const seenLite: string[] = [];
    await assert.rejects(
      withGeminiTimeoutFallback(async (model) => {
        seenLite.push(model);
        throw new GeminiError("TIMEOUT", "504 DEADLINE_EXCEEDED");
      }),
      (err: unknown) => err instanceof GeminiError && err.kind === "TIMEOUT"
    );
    assert.deepEqual(seenLite, [FAST_FALLBACK_GEMINI_MODEL]);
  });
});

describe("Sentry alert when all 4 AI providers fail", () => {
  const origEnv = {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GEMINI_MODEL: process.env.GEMINI_MODEL,
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
    CLOUDFLARE_AI_API_TOKEN: process.env.CLOUDFLARE_AI_API_TOKEN,
    GROQ_API_KEY: process.env.GROQ_API_KEY,
  };
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    injectGeminiJsonForTests(null);
    setAiSentryCaptureForTests(null);
    delete process.env.GEMINI_MODEL;
    process.env.GEMINI_API_KEY = "AIzaSyTestFakeKey1234567890";
    process.env.CLOUDFLARE_ACCOUNT_ID = "cf-test-account";
    process.env.CLOUDFLARE_AI_API_TOKEN = "cf-test-token";
    process.env.GROQ_API_KEY = "gsk_test_fake_groq_key_123456";
  });

  afterEach(() => {
    setAiSentryCaptureForTests(null);
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("reports to Sentry with feature=ai_fallback_exhausted when all 4 providers fail", async () => {
    const captured: Array<{
      error: unknown;
      context: { tags: { feature: string }; extra: { reason: string; providersTried: string[] } };
    }> = [];
    setAiSentryCaptureForTests((error, context) => {
      captured.push({ error, context });
    });

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: "503 overloaded" } }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    await assert.rejects(
      generateGeminiJson({
        system: "sys",
        user: "user",
        jsonSchema: { type: "object" },
      }),
      GeminiError
    );

    assert.equal(captured.length, 1);
    assert.equal(captured[0]!.context.tags.feature, "ai_fallback_exhausted");
    assert.equal(captured[0]!.context.extra.reason, "PROVIDER_UNAVAILABLE");
    const tried = captured[0]!.context.extra.providersTried;
    assert.ok(tried.some((p) => p.startsWith("gemini:gemini-3.5-flash")));
    assert.ok(tried.includes("gemini:gemini-3.5-flash-lite"));
    assert.ok(tried.some((p) => p.startsWith("cloudflare:")));
    assert.ok(tried.some((p) => p.startsWith("groq:")));
  });

  it("does NOT report to Sentry when a fallback provider succeeds", async () => {
    const captured: unknown[] = [];
    setAiSentryCaptureForTests((error, context) => {
      captured.push({ error, context });
    });

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("api.cloudflare.com")) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ error: { message: "503 overloaded" } }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const result = await generateGeminiJson({
      system: "sys",
      user: "user",
      jsonSchema: { type: "object" },
    });

    assert.deepEqual(result.data, { ok: true });
    assert.equal(captured.length, 0);
  });
});
