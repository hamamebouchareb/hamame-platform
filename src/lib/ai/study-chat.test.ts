import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GeminiError } from "./gemini";
import { generateStudyChatReply, STUDY_CHAT_PROMPT_VERSION } from "./study-chat";

async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const prev = new Map<string, string | undefined>();
  for (const key of Object.keys(vars)) {
    prev.set(key, process.env[key]);
    const next = vars[key];
    if (next === undefined) delete process.env[key];
    else process.env[key] = next;
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of prev.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe("generateStudyChatReply fallback chain", () => {
  it("falls back to Cloudflare Workers AI when GEMINI_API_KEY is unset", async () => {
    const origFetch = globalThis.fetch;
    await withEnv(
      {
        DATABASE_URL: undefined,
        GEMINI_API_KEY: undefined,
        ANTHROPIC_API_KEY: undefined,
        CLOUDFLARE_ACCOUNT_ID: "cf_acc_test",
        CLOUDFLARE_AI_API_TOKEN: "cf_tok_test",
        GROQ_API_KEY: undefined,
      },
      async () => {
        let calledUrl = "";
        globalThis.fetch = (async (input: string | URL | Request) => {
          calledUrl = String(input);
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: "L'insuffisance cardiaque gauche provoque une dyspnée d'effort." } }],
              usage: { prompt_tokens: 40, completion_tokens: 18 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }) as typeof fetch;

        try {
          const result = await generateStudyChatReply(
            [{ role: "user", content: "Explique la dyspnée de l'ICG." }],
            null
          );
          assert.match(calledUrl, /api\.cloudflare\.com/);
          assert.match(result.model, /^cloudflare:/);
          assert.equal(result.promptVersion, STUDY_CHAT_PROMPT_VERSION);
          assert.match(result.replyText, /dyspnée/);
        } finally {
          globalThis.fetch = origFetch;
        }
      }
    );
  });

  it("falls back to Groq when GEMINI_API_KEY and Cloudflare are unset", async () => {
    const origFetch = globalThis.fetch;
    await withEnv(
      {
        DATABASE_URL: undefined,
        GEMINI_API_KEY: undefined,
        ANTHROPIC_API_KEY: undefined,
        CLOUDFLARE_ACCOUNT_ID: undefined,
        CLOUDFLARE_AI_API_TOKEN: undefined,
        GROQ_API_KEY: "gsk_unit_test_placeholder",
      },
      async () => {
        let calledUrl = "";
        globalThis.fetch = (async (input: string | URL | Request) => {
          calledUrl = String(input);
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: "Le nerf vague innerve le parasympathique thoraco-abdominal." } }],
              usage: { prompt_tokens: 35, completion_tokens: 15 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }) as typeof fetch;

        try {
          const result = await generateStudyChatReply(
            [{ role: "user", content: "Rôle du nerf vague ?" }],
            null
          );
          assert.match(calledUrl, /api\.groq\.com/);
          assert.match(result.model, /^groq:/);
          assert.match(result.replyText, /nerf vague/);
        } finally {
          globalThis.fetch = origFetch;
        }
      }
    );
  });

  it("throws GeminiError(NOT_CONFIGURED) when none of Gemini, Cloudflare, or Groq are configured", async () => {
    await withEnv(
      {
        DATABASE_URL: undefined,
        GEMINI_API_KEY: undefined,
        ANTHROPIC_API_KEY: undefined,
        CLOUDFLARE_ACCOUNT_ID: undefined,
        CLOUDFLARE_AI_API_TOKEN: undefined,
        GROQ_API_KEY: undefined,
      },
      async () => {
        await assert.rejects(
          generateStudyChatReply([{ role: "user", content: "Bonjour" }], null),
          (err: unknown) => err instanceof GeminiError && err.kind === "NOT_CONFIGURED"
        );
      }
    );
  });
});
