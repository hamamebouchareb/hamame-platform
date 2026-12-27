import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ContextualHintError,
  HINT_PROMPT_VERSION,
  generateContextualHint,
  type HintPersonalization,
  type HintQuestion,
} from "./contextual-hint";
import { injectGeminiJsonForTests } from "./gemini";

const fixtureQuestion = {
  id: "00000000-0000-4000-8000-00000000h001",
  type: "QCM",
  difficulty: "medium",
  bodyRichtext: { text: "Quel nerf assure l'innervation motrice du muscle deltoïde ?" },
  options: [
    { id: "opt-1", bodyText: "Le nerf axillaire (circonflexe)", isCorrect: true, orderIndex: 0 },
    { id: "opt-2", bodyText: "Le nerf radial", isCorrect: false, orderIndex: 1 },
    { id: "opt-3", bodyText: "Le nerf musculo-cutané", isCorrect: false, orderIndex: 2 },
  ],
  unit: {
    name: "Membre supérieur",
    moduleId: "00000000-0000-4000-8000-00000000m001",
    module: {
      name: "Anatomie",
      year: { label: "1ère année", faculty: { name: "Médecine" } },
    },
  },
} as unknown as HintQuestion;

const fixturePersonalization: HintPersonalization = {
  band: "mixed",
  moduleAttemptCount: 10,
  moduleAccuracyPercent: 60,
  missedThisQuestionBefore: false,
};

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

describe("generateContextualHint (Gemini -> Cloudflare -> Groq chain)", () => {
  it("generates a safe hint via the Gemini JSON chain without ANTHROPIC_API_KEY", async () => {
    await withEnv(
      {
        DATABASE_URL: undefined,
        GEMINI_API_KEY: undefined,
        ANTHROPIC_API_KEY: undefined,
        HAMAME_AI_TEST_STUB: "1",
      },
      async () => {
        try {
          injectGeminiJsonForTests(async (req) => {
            assert.doesNotMatch(req.user, /isCorrect/);
            return {
              data: {
                hint: "Pensez au nerf issu du faisceau postérieur qui contourne le col chirurgical de l'humérus.",
              },
              usage: { inputTokens: 120, outputTokens: 30 },
              model: "gemini-3.5-flash",
              timeoutMs: 30_000,
            };
          });

          const result = await generateContextualHint(fixtureQuestion, fixturePersonalization);
          assert.equal(result.attempts, 1);
          assert.equal(result.model, "gemini-3.5-flash");
          assert.equal(result.promptVersion, HINT_PROMPT_VERSION);
          assert.deepEqual(result.usage, { inputTokens: 120, outputTokens: 30 });
          assert.match(result.hintText, /col chirurgical/i);
        } finally {
          injectGeminiJsonForTests(null);
        }
      }
    );
  });

  it("falls back to Groq when ANTHROPIC_API_KEY and GEMINI_API_KEY are unset", async () => {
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
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      hint: "Rappelez-vous quel nerf passe par l'espace quadrilatère de Velpeau pour innerver le moignon de l'épaule.",
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 90, completion_tokens: 24 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }) as typeof fetch;

        try {
          const result = await generateContextualHint(fixtureQuestion, fixturePersonalization);
          assert.match(calledUrl, /api\.groq\.com/);
          assert.match(result.model, /^groq:/);
          assert.equal(result.attempts, 1);
          assert.match(result.hintText, /Velpeau/);
        } finally {
          globalThis.fetch = origFetch;
        }
      }
    );
  });

  it("retries once when attempt 1 leaks an option and succeeds on a clean attempt 2", async () => {
    await withEnv(
      {
        DATABASE_URL: undefined,
        GEMINI_API_KEY: undefined,
        ANTHROPIC_API_KEY: undefined,
        HAMAME_AI_TEST_STUB: "1",
      },
      async () => {
        let callCount = 0;
        try {
          injectGeminiJsonForTests(async () => {
            callCount += 1;
            if (callCount === 1) {
              return {
                data: { hint: "La bonne réponse est l'option A : Le nerf axillaire (circonflexe)." },
                usage: { inputTokens: 100, outputTokens: 20 },
                model: "gemini-3.5-flash",
                timeoutMs: 30_000,
              };
            }
            return {
              data: {
                hint: "Distinguons les branches terminales du faisceau postérieur selon leur trajet autour de l'humérus.",
              },
              usage: { inputTokens: 110, outputTokens: 25 },
              model: "gemini-3.5-flash",
              timeoutMs: 30_000,
            };
          });

          const result = await generateContextualHint(fixtureQuestion, fixturePersonalization);
          assert.equal(result.attempts, 2);
          assert.equal(result.rejectedFindings.length, 1);
          assert.deepEqual(result.usage, { inputTokens: 210, outputTokens: 45 });
        } finally {
          injectGeminiJsonForTests(null);
        }
      }
    );
  });

  it("throws UNSAFE_HINT when all attempts leak the answer", async () => {
    await withEnv(
      {
        DATABASE_URL: undefined,
        GEMINI_API_KEY: undefined,
        ANTHROPIC_API_KEY: undefined,
        HAMAME_AI_TEST_STUB: "1",
      },
      async () => {
        try {
          injectGeminiJsonForTests(async () => ({
            data: { hint: "La bonne réponse est l'option A." },
            usage: { inputTokens: 50, outputTokens: 10 },
            model: "gemini-3.5-flash",
            timeoutMs: 30_000,
          }));

          await assert.rejects(
            generateContextualHint(fixtureQuestion, fixturePersonalization),
            (err: unknown) => err instanceof ContextualHintError && err.reason === "UNSAFE_HINT"
          );
        } finally {
          injectGeminiJsonForTests(null);
        }
      }
    );
  });
});
