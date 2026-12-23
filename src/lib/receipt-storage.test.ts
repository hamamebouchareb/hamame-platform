import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "crypto";
import {
  deleteReceipt,
  isReceiptStorageConfigured,
  signedReceiptUrl,
  uploadReceipt,
} from "./receipt-storage";

const ENV_KEYS = [
  "R2_ENDPOINT",
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_RECEIPTS_BUCKET",
  "WALLET_RECEIPTS_BUCKET",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const;

type EnvOverrides = Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>;

async function withEnvAndFetch(
  overrides: EnvOverrides,
  mockFetch: typeof fetch,
  fn: () => Promise<void> | void
): Promise<void> {
  const savedEnv: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) process.env[key] = value;
  }

  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  }
}

const unexpectedFetch: typeof fetch = async () => {
  throw new Error("fetch should not have been called");
};

test("isReceiptStorageConfigured handles R2, Supabase fallback, and incomplete configs", async () => {
  await withEnvAndFetch({}, unexpectedFetch, () => {
    assert.equal(isReceiptStorageConfigured(), false);
  });

  // Missing R2_ACCESS_KEY_ID
  await withEnvAndFetch(
    { R2_ACCOUNT_ID: "acct123", R2_SECRET_ACCESS_KEY: "secret-key" },
    unexpectedFetch,
    () => {
      assert.equal(isReceiptStorageConfigured(), false);
    }
  );

  // Missing R2_SECRET_ACCESS_KEY
  await withEnvAndFetch(
    { R2_ACCOUNT_ID: "acct123", R2_ACCESS_KEY_ID: "access-key" },
    unexpectedFetch,
    () => {
      assert.equal(isReceiptStorageConfigured(), false);
    }
  );

  // Missing both R2_ENDPOINT and R2_ACCOUNT_ID
  await withEnvAndFetch(
    { R2_ACCESS_KEY_ID: "access-key", R2_SECRET_ACCESS_KEY: "secret-key" },
    unexpectedFetch,
    () => {
      assert.equal(isReceiptStorageConfigured(), false);
    }
  );

  // R2 configured with R2_ACCOUNT_ID
  await withEnvAndFetch(
    {
      R2_ACCOUNT_ID: "acct123",
      R2_ACCESS_KEY_ID: "access-key",
      R2_SECRET_ACCESS_KEY: "secret-key",
    },
    unexpectedFetch,
    () => {
      assert.equal(isReceiptStorageConfigured(), true);
    }
  );

  // R2 configured with explicit R2_ENDPOINT
  await withEnvAndFetch(
    {
      R2_ENDPOINT: "https://custom.r2.example.com/",
      R2_ACCESS_KEY_ID: "access-key",
      R2_SECRET_ACCESS_KEY: "secret-key",
    },
    unexpectedFetch,
    () => {
      assert.equal(isReceiptStorageConfigured(), true);
    }
  );

  // Supabase fallback configured
  await withEnvAndFetch(
    {
      SUPABASE_URL: "https://proj.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
    },
    unexpectedFetch,
    () => {
      assert.equal(isReceiptStorageConfigured(), true);
    }
  );
});

test("R2 uploadReceipt sends SigV4-signed PUT to expected bucket/key URL", async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return new Response(null, { status: 200 });
  };

  const payload = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const expectedSha256 = createHash("sha256").update(payload).digest("hex");

  await withEnvAndFetch(
    {
      R2_ACCOUNT_ID: "acct123",
      R2_ACCESS_KEY_ID: "AKIA_TEST_KEY",
      R2_SECRET_ACCESS_KEY: "test-secret-key",
      // Also set Supabase to verify R2 takes precedence
      SUPABASE_URL: "https://proj.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
    },
    mockFetch,
    async () => {
      await uploadReceipt("orders/user 1/receipt(1).jpg", payload, "image/jpeg");
    }
  );

  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://acct123.r2.cloudflarestorage.com/hamame-receipts/orders/user%201/receipt%281%29.jpg"
  );
  assert.equal(calls[0].init?.method, "PUT");

  const hdrs = calls[0].init?.headers as Record<string, string>;
  assert.equal(hdrs["Content-Type"], "image/jpeg");
  assert.equal(hdrs["x-amz-content-sha256"], expectedSha256);
  assert.match(hdrs["x-amz-date"], /^\d{8}T\d{6}Z$/);
  assert.match(
    hdrs["Authorization"],
    /^AWS4-HMAC-SHA256 Credential=AKIA_TEST_KEY\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/
  );
});

test("R2 deleteReceipt sends SigV4-signed DELETE to expected bucket/key URL", async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return new Response(null, { status: 204 });
  };

  await withEnvAndFetch(
    {
      R2_ENDPOINT: "https://custom.r2.cloudflarestorage.com/",
      R2_ACCESS_KEY_ID: "AKIA_TEST_KEY",
      R2_SECRET_ACCESS_KEY: "test-secret-key",
      R2_RECEIPTS_BUCKET: "custom-receipts",
    },
    mockFetch,
    async () => {
      await deleteReceipt("packs/order-42.png");
    }
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://custom.r2.cloudflarestorage.com/custom-receipts/packs/order-42.png");
  assert.equal(calls[0].init?.method, "DELETE");

  const hdrs = calls[0].init?.headers as Record<string, string>;
  assert.equal(
    hdrs["x-amz-content-sha256"],
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
  );
  assert.match(hdrs["x-amz-date"], /^\d{8}T\d{6}Z$/);
  assert.match(
    hdrs["Authorization"],
    /^AWS4-HMAC-SHA256 Credential=AKIA_TEST_KEY\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/
  );
});

test("R2 signedReceiptUrl returns a valid 600s SigV4 presigned GET URL", async () => {
  let signed: string | null = null;

  await withEnvAndFetch(
    {
      R2_ACCOUNT_ID: "acct999",
      R2_ACCESS_KEY_ID: "AKIA_PRESIGN",
      R2_SECRET_ACCESS_KEY: "presign-secret",
      WALLET_RECEIPTS_BUCKET: "fallback-bucket",
    },
    unexpectedFetch,
    async () => {
      signed = await signedReceiptUrl("wallet/tx-1/img.webp");
    }
  );

  assert.ok(signed, "expected a presigned URL");
  const parsed = new URL(signed);
  assert.equal(parsed.protocol, "https:");
  assert.equal(parsed.host, "acct999.r2.cloudflarestorage.com");
  assert.equal(parsed.pathname, "/fallback-bucket/wallet/tx-1/img.webp");
  assert.equal(parsed.searchParams.get("X-Amz-Algorithm"), "AWS4-HMAC-SHA256");
  assert.match(
    parsed.searchParams.get("X-Amz-Credential") ?? "",
    /^AKIA_PRESIGN\/\d{8}\/auto\/s3\/aws4_request$/
  );
  assert.match(parsed.searchParams.get("X-Amz-Date") ?? "", /^\d{8}T\d{6}Z$/);
  assert.equal(parsed.searchParams.get("X-Amz-Expires"), "600");
  assert.equal(parsed.searchParams.get("X-Amz-SignedHeaders"), "host");
  assert.match(parsed.searchParams.get("X-Amz-Signature") ?? "", /^[0-9a-f]{64}$/);
});

test("Supabase fallback is used for uploadReceipt and signedReceiptUrl when R2 vars are unset", async () => {
  const calls: Array<{ url: string; method: string | undefined; headers: Record<string, string> }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method,
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    if (url.endsWith("/storage/v1/bucket")) {
      return new Response(JSON.stringify({ name: "wallet-receipts" }), { status: 200 });
    }
    if (url.includes("/storage/v1/object/sign/")) {
      return new Response(
        JSON.stringify({ signedURL: "/object/sign/wallet-receipts/u1/r1.png?token=abc123" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(JSON.stringify({ Key: "wallet-receipts/u1/r1.png" }), { status: 200 });
  };

  let signed: string | null = null;
  await withEnvAndFetch(
    {
      SUPABASE_URL: "https://demo.supabase.co/",
      SUPABASE_SERVICE_ROLE_KEY: "sb-service-key",
    },
    mockFetch,
    async () => {
      await uploadReceipt("u1/r1.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]), "image/png");
      signed = await signedReceiptUrl("u1/r1.png");
    }
  );

  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, "https://demo.supabase.co/storage/v1/bucket");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[1].url, "https://demo.supabase.co/storage/v1/object/wallet-receipts/u1/r1.png");
  assert.equal(calls[1].method, "POST");
  assert.equal(calls[1].headers["Authorization"], "Bearer sb-service-key");
  assert.equal(calls[1].headers["Content-Type"], "image/png");
  assert.equal(calls[2].url, "https://demo.supabase.co/storage/v1/object/sign/wallet-receipts/u1/r1.png");
  assert.equal(calls[2].method, "POST");
  assert.equal(
    signed,
    "https://demo.supabase.co/storage/v1/object/sign/wallet-receipts/u1/r1.png?token=abc123"
  );
});

test("Supabase signedReceiptUrl normalizes /storage/v1 prefix and absolute URLs without duplication", async () => {
  const cases: Array<{ returned: string; expected: string }> = [
    {
      returned: "/object/sign/wallet-receipts/u1/a.png?token=t1",
      expected: "https://demo.supabase.co/storage/v1/object/sign/wallet-receipts/u1/a.png?token=t1",
    },
    {
      returned: "/storage/v1/object/sign/wallet-receipts/u1/b.png?token=t2",
      expected: "https://demo.supabase.co/storage/v1/object/sign/wallet-receipts/u1/b.png?token=t2",
    },
    {
      returned: "https://demo.supabase.co/storage/v1/object/sign/wallet-receipts/u1/c.png?token=t3",
      expected: "https://demo.supabase.co/storage/v1/object/sign/wallet-receipts/u1/c.png?token=t3",
    },
  ];

  for (const tc of cases) {
    let signed: string | null = null;
    await withEnvAndFetch(
      {
        SUPABASE_URL: "https://demo.supabase.co/",
        SUPABASE_SERVICE_ROLE_KEY: "sb-service-key",
      },
      async () =>
        new Response(JSON.stringify({ signedURL: tc.returned }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      async () => {
        signed = await signedReceiptUrl("u1/test.png");
      }
    );
    assert.equal(signed, tc.expected);
  }
});
