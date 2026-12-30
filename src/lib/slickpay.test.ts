import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";
import {
  SLICKPAY_MIN_AMOUNT_DZD,
  SlickPayError,
  computeSlickPayWebhookSignature,
  createSlickPayInvoice,
  extractSlickPayWebhookIds,
  getSlickPayBaseUrl,
  getSlickPayInvoice,
  getSlickPayMode,
  isSlickPayConfigured,
} from "./slickpay";
import {
  approvePackOrder,
  enrichPackOrderForResponse,
  formatFrenchPackLabel,
  handleSlickPayWebhookPayload,
} from "./pack-orders";
import { buildAdminOrdersWhere } from "../routes/admin.routes";

const ENV_KEYS = [
  "SLICKPAY_PUBLIC_KEY",
  "SLICKPAY_MODE",
  "SLICKPAY_WEBHOOK_SECRET",
  "SLICKPAY_WEBHOOK_URL",
  "SLICKPAY_CONTACT_UUID",
  "SLICKPAY_ACCOUNT_UUID",
  "API_PUBLIC_URL",
] as const;

let savedEnv: Record<string, string | undefined> = {};
let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  originalFetch = globalThis.fetch;
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
  globalThis.fetch = originalFetch;
});

describe("Slick-Pay configuration", () => {
  it("reports isSlickPayConfigured false when unset or whitespace and true when set", () => {
    assert.equal(isSlickPayConfigured(), false);
    process.env.SLICKPAY_PUBLIC_KEY = "   ";
    assert.equal(isSlickPayConfigured(), false);
    process.env.SLICKPAY_PUBLIC_KEY = "  test-public-key  ";
    assert.equal(isSlickPayConfigured(), true);
  });

  it("defaults SLICKPAY_MODE to sandbox when unset or invalid, and switches to live when live", () => {
    assert.equal(getSlickPayMode(), "sandbox");
    assert.equal(getSlickPayBaseUrl(), "https://devapi.slick-pay.com/api/v2");

    process.env.SLICKPAY_MODE = "invalid";
    assert.equal(getSlickPayMode(), "sandbox");
    assert.equal(getSlickPayBaseUrl(), "https://devapi.slick-pay.com/api/v2");

    process.env.SLICKPAY_MODE = "live";
    assert.equal(getSlickPayMode(), "live");
    assert.equal(getSlickPayBaseUrl(), "https://prodapi.slick-pay.com/api/v2");
  });
});

describe("createSlickPayInvoice", () => {
  it("posts to sandbox /users/invoices with auth headers, defaults, webhook metadata, and parses data.id / data.url", async () => {
    process.env.SLICKPAY_PUBLIC_KEY = "  sp_test_123  ";
    process.env.SLICKPAY_MODE = "sandbox";
    process.env.SLICKPAY_WEBHOOK_SECRET = "whsec_test";
    process.env.API_PUBLIC_URL = "https://api.hamame.dz/";

    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          success: 1,
          data: { id: 98765, url: "https://devapi.slick-pay.com/pay/98765" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const result = await createSlickPayInvoice({
      amount: 1200,
      url: "https://hamame.dz/qcm/packs/externat-y1/acheter?orderId=ord-1&provider=slickpay",
      orderId: "ord-1",
      userId: "user-1",
      packName: "Hamame Pack Externat Y1 (3m)",
      firstname: "Amina",
      lastname: "Benali",
      email: "amina@example.com",
    });

    assert.equal(capturedUrl, "https://devapi.slick-pay.com/api/v2/users/invoices");
    assert.equal(capturedInit?.method, "POST");
    const headers = capturedInit?.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer sp_test_123");
    assert.equal(headers.Accept, "application/json");
    assert.equal(headers["Content-Type"], "application/json");

    const sentBody = JSON.parse(String(capturedInit?.body));
    assert.equal(sentBody.amount, 1200);
    assert.equal(sentBody.firstname, "Amina");
    assert.equal(sentBody.lastname, "Benali");
    assert.equal(sentBody.phone, "0550000000");
    assert.equal(sentBody.address, "Alger, Algerie");
    assert.equal(sentBody.webhook_url, "https://api.hamame.dz/api/payments/slickpay/webhook");
    assert.equal(
      sentBody.webhook_signature,
      computeSlickPayWebhookSignature("ord-1", 1200)
    );
    assert.deepEqual(sentBody.webhook_meta_data, [{ orderId: "ord-1", userId: "user-1" }]);
    assert.deepEqual(sentBody.items, [
      { name: "Hamame Pack Externat Y1 (3m)", price: 1200, quantity: 1 },
    ]);

    assert.deepEqual(result, {
      invoiceId: "98765",
      paymentUrl: "https://devapi.slick-pay.com/pay/98765",
    });
  });

  it("handles invoice_id / payment_url response keys and optional contact/account UUIDs", async () => {
    process.env.SLICKPAY_PUBLIC_KEY = "sp_live_key";
    process.env.SLICKPAY_MODE = "live";
    process.env.SLICKPAY_CONTACT_UUID = "contact-uuid-1";
    process.env.SLICKPAY_ACCOUNT_UUID = "account-uuid-2";

    let capturedBody: Record<string, unknown> = {};
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          data: {
            invoice_id: "inv_abc",
            payment_url: "https://prodapi.slick-pay.com/pay/inv_abc",
          },
        }),
        { status: 201 }
      );
    }) as typeof fetch;

    const result = await createSlickPayInvoice({
      amount: 2500,
      url: "https://hamame.dz/return",
      orderId: "ord-2",
      userId: "user-2",
      packName: "Pack 1y",
    });

    assert.equal(capturedBody.contact, "contact-uuid-1");
    assert.equal(capturedBody.account, "account-uuid-2");
    assert.equal(capturedBody.firstname, undefined);
    assert.deepEqual(result, {
      invoiceId: "inv_abc",
      paymentUrl: "https://prodapi.slick-pay.com/pay/inv_abc",
    });
  });

  it("throws SlickPayError on non-2xx status or missing payment URL", async () => {
    process.env.SLICKPAY_PUBLIC_KEY = "sp_test_err";

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 })) as typeof fetch;

    await assert.rejects(
      () =>
        createSlickPayInvoice({
          amount: 500,
          url: "https://hamame.dz/return",
          orderId: "ord-3",
          userId: "user-3",
          packName: "Pack 1m",
        }),
      (err: unknown) => err instanceof SlickPayError && err.code === "SLICKPAY_HTTP_ERROR" && err.status === 401
    );

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ success: 1, data: { id: "inv-no-url" } }), { status: 200 })) as typeof fetch;

    await assert.rejects(
      () =>
        createSlickPayInvoice({
          amount: 500,
          url: "https://hamame.dz/return",
          orderId: "ord-4",
          userId: "user-4",
          packName: "Pack 1m",
        }),
      (err: unknown) => err instanceof SlickPayError && err.code === "SLICKPAY_MISSING_PAYMENT_URL"
    );
  });
});

describe("getSlickPayInvoice", () => {
  it("normalizes paid, pending (even with top-level success:1), and failed invoices", async () => {
    process.env.SLICKPAY_PUBLIC_KEY = "sp_test_get";

    // Paid via completed: 1
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ success: 1, completed: 1, data: { id: "inv-1", amount: "1200.00", status: "completed" } }),
        { status: 200 }
      )) as typeof fetch;
    const paid = await getSlickPayInvoice("inv-1");
    assert.equal(paid.isPaid, true);
    assert.equal(paid.isFailed, false);
    assert.equal(paid.amount, 1200);

    // Unpaid pending invoice (top-level success:1 only means API request succeeded)
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ success: 1, completed: 0, data: { id: "inv-2", amount: 1200, status: "pending" } }),
        { status: 200 }
      )) as typeof fetch;
    const pending = await getSlickPayInvoice("inv-2");
    assert.equal(pending.isPaid, false);
    assert.equal(pending.isFailed, false);
    assert.equal(pending.amount, 1200);

    // Failed invoice
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ success: 1, completed: 0, data: { id: "inv-3", amount: 1200, status: "failed" } }),
        { status: 200 }
      )) as typeof fetch;
    const failed = await getSlickPayInvoice("inv-3");
    assert.equal(failed.isPaid, false);
    assert.equal(failed.isFailed, true);

    // French "payée" status + nested invoice object + space/comma formatted amount
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: 1,
          data: { invoice: { id: "inv-4", status: "Payée", amount: "1 200,00" } },
        }),
        { status: 200 }
      )) as typeof fetch;
    const frenchPaid = await getSlickPayInvoice("inv-4");
    assert.equal(frenchPaid.isPaid, true);
    assert.equal(frenchPaid.amount, 1200);

    // payed / is_paid flags
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ success: 1, data: { id: "inv-5", payed: 1, total: "500" } }),
        { status: 200 }
      )) as typeof fetch;
    const payedFlag = await getSlickPayInvoice("inv-5");
    assert.equal(payedFlag.isPaid, true);
    assert.equal(payedFlag.amount, 500);
  });
});

describe("SLICKPAY_MIN_AMOUNT_DZD and order response enrichment", () => {
  it("enforces SLICKPAY_MIN_AMOUNT_DZD = 100", () => {
    assert.equal(SLICKPAY_MIN_AMOUNT_DZD, 100);
  });

  it("enrichPackOrderForResponse attaches facultyName, facultySlug, yearLabel, and subscription end date when approved", async () => {
    const endDate = new Date("2027-03-30T00:00:00.000Z");
    const fakePrisma = {
      packOrder: {
        findUnique: async () => ({
          id: "ord-enrich-1",
          userId: "u-1",
          orderRef: "HM-ENRICH-1",
          packSlug: "residanat-fac-alger",
          facultyId: "fac-1",
          yearId: "yr-1",
          duration: "3m",
          paymentMethod: "slickpay",
          finalPriceDzd: 1700,
          status: "approved",
          faculty: { name: "Faculté de Médecine d'Alger", slug: "fac-alger" },
          year: { label: "Résidanat" },
        }),
      },
      subscription: {
        findFirst: async () => ({ currentPeriodEnd: endDate }),
      },
    } as unknown as PrismaClient;

    const enriched = await enrichPackOrderForResponse(fakePrisma, {
      id: "ord-enrich-1",
      userId: "u-1",
      facultyId: "fac-1",
      yearId: "yr-1",
      status: "approved",
    });

    assert.equal(enriched.facultyName, "Faculté de Médecine d'Alger");
    assert.equal(enriched.facultySlug, "fac-alger");
    assert.equal(enriched.yearLabel, "Résidanat");
    assert.equal(enriched.currentPeriodEnd, endDate);
    assert.equal(enriched.subscriptionEndDate, endDate);
  });
});

describe("Admin orders traceability filtering & best-effort receipt email", () => {
  it("buildAdminOrdersWhere excludes abandoned >30m online pending orders by default, and applies method + q filters", () => {
    const now = new Date("2026-12-30T12:00:00.000Z");

    const defaultPending = buildAdminOrdersWhere({ status: "pending" }, now);
    assert.ok(Array.isArray(defaultPending.AND));
    assert.equal(defaultPending.AND.length, 2);
    const notClause = defaultPending.AND[1] as {
      NOT?: { status: string; paymentMethod: { in: string[] }; createdAt: { lt: Date } };
    };
    assert.equal(notClause.NOT?.status, "pending");
    assert.deepEqual(notClause.NOT?.paymentMethod.in, ["slickpay", "edahabia_cib"]);
    assert.equal(
      notClause.NOT?.createdAt.lt.toISOString(),
      new Date(now.getTime() - 30 * 60 * 1000).toISOString()
    );

    const filtered = buildAdminOrdersWhere(
      { status: "approved", method: "slickpay", q: "INV-99" },
      now
    );
    assert.ok(Array.isArray(filtered.AND));
    assert.equal(filtered.AND.length, 3);
    assert.deepEqual(filtered.AND[0], { status: "approved" });
    assert.deepEqual(filtered.AND[1], { paymentMethod: "slickpay" });
    const orClause = (filtered.AND[2] as { OR?: unknown[] }).OR;
    assert.ok(Array.isArray(orClause) && orClause.length === 5);
  });

  it("approvePackOrder sends a best-effort receipt email and never rolls back approval if email fails", async () => {
    const baseOrder = {
      id: "ord-email-1",
      orderRef: "HM-EMAIL-1",
      userId: "u-email-1",
      packSlug: "residanat-fac-alger",
      facultyId: "fac-1",
      yearId: "yr-1",
      duration: "3m",
      paymentMethod: "slickpay",
      providerCheckoutId: "sp_inv_777",
      originalPriceDzd: 1700,
      discountDzd: 0,
      finalPriceDzd: 1700,
      discountReason: null,
      promoCodeId: null,
      referralUserId: null,
      groupMemberIds: null,
      status: "pending",
      faculty: { id: "fac-1", name: "Faculté de Médecine d'Alger", slug: "fac-alger" },
      year: { id: "yr-1", label: "Résidanat" },
      promoCode: null,
    };

    const currentOrder = { ...baseOrder };
    const fakePrisma = {
      packOrder: {
        findUnique: async () => ({ ...currentOrder }),
      },
      plan: {
        findFirst: async () => ({ id: "plan-prem", name: "premium", isActive: true }),
      },
      pricingSettings: {
        findUnique: async () => null,
      },
      user: {
        findUnique: async () => ({ email: "student@hamame.dz", fullName: "Amina Benali" }),
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          $executeRaw: async () => 0,
          packOrder: {
            updateMany: async () => {
              currentOrder.status = "approved";
              return { count: 1 };
            },
          },
          subscription: {
            findMany: async () => [],
            create: async ({ data }: { data: { currentPeriodEnd: Date } }) => ({
              id: "sub-1",
              currentPeriodEnd: data.currentPeriodEnd,
            }),
          },
          payment: {
            create: async () => ({ id: "pay-1" }),
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaClient;

    let capturedEmail: Record<string, unknown> | null = null;
    const result = await approvePackOrder(
      fakePrisma,
      {
        orderId: "ord-email-1",
        deciderId: null,
        paymentCaptured: true,
        idempotentIfApproved: true,
      },
      {
        notify: async () => {},
        sendReceiptEmail: async (input) => {
          capturedEmail = input as unknown as Record<string, unknown>;
          throw new Error("Simulated Resend outage");
        },
      }
    );

    assert.equal(result.order.status, "approved");
    assert.equal(result.grantedCount, 1);
    assert.ok(capturedEmail !== null);
    assert.equal((capturedEmail as Record<string, unknown>).to, "student@hamame.dz");
    assert.equal((capturedEmail as Record<string, unknown>).orderRef, "HM-EMAIL-1");
    assert.equal((capturedEmail as Record<string, unknown>).providerCheckoutId, "sp_inv_777");
    assert.equal(
      (capturedEmail as Record<string, unknown>).packLabel,
      "Résidanat · Faculté de Médecine d'Alger"
    );
    assert.equal(
      (capturedEmail as Record<string, unknown>).paymentMethodLabel,
      "Carte CIB / Edahabia (Slick-Pay)"
    );
  });

  it("formatFrenchPackLabel normalizes raw slugs and Year 1..6 into clean French labels", () => {
    assert.equal(
      formatFrenchPackLabel({
        packSlug: "externat-y2",
        facultyName: "Faculté de Médecine d'Alger",
        yearLabel: "Year 2",
      }),
      "Externat 2ème année · Faculté de Médecine d'Alger"
    );
    assert.equal(
      formatFrenchPackLabel({
        packSlug: "residanat-fac-oran",
        facultyName: "Faculté de Médecine d'Oran",
        yearLabel: "Résidanat",
      }),
      "Résidanat · Faculté de Médecine d'Oran"
    );
    assert.equal(
      formatFrenchPackLabel({
        packSlug: "annales-national",
      }),
      "Annales Officielles"
    );
  });
});

describe("Slick-Pay webhook verification & idempotent fulfillment", () => {
  type FakeOrder = {
    id: string;
    orderRef: string;
    packSlug: string;
    duration: string;
    paymentMethod: string;
    finalPriceDzd: number;
    status: string;
    providerCheckoutId: string | null;
  };

  function makeFakePrisma(initialOrder: FakeOrder) {
    const order = { ...initialOrder };
    const prisma = {
      packOrder: {
        findUnique: async ({ where }: { where: { id?: string; providerCheckoutId?: string } }) => {
          if (where.id && where.id === order.id) return { ...order };
          if (where.providerCheckoutId && where.providerCheckoutId === order.providerCheckoutId) {
            return { ...order };
          }
          return null;
        },
        updateMany: async ({
          where,
          data,
        }: {
          where: { id: string; status: string };
          data: { status: string };
        }) => {
          if (where.id === order.id && where.status === order.status) {
            order.status = data.status;
            return { count: 1 };
          }
          return { count: 0 };
        },
      },
    } as unknown as PrismaClient;
    return { prisma, order };
  }

  it("extracts invoiceId and orderId from webhook metadata", () => {
    const ids = extractSlickPayWebhookIds({
      id: "inv-42",
      webhook_meta_data: [{ orderId: "ord-42", userId: "u-1" }],
    });
    assert.deepEqual(ids, { invoiceId: "inv-42", orderId: "ord-42" });
  });

  it("fulfills a valid paid webhook after server-side invoice verification", async () => {
    const { prisma, order } = makeFakePrisma({
      id: "ord-100",
      orderRef: "HM-100",
      packSlug: "externat-y1",
      duration: "3m",
      paymentMethod: "slickpay",
      finalPriceDzd: 1200,
      status: "pending",
      providerCheckoutId: "inv-100",
    });

    let approveCalls = 0;
    const res = await handleSlickPayWebhookPayload(
      prisma,
      { invoice_id: "inv-100", webhook_meta_data: [{ orderId: "ord-100" }] },
      {
        getInvoice: async (id) => {
          assert.equal(id, "inv-100");
          return {
            invoiceId: "inv-100",
            isPaid: true,
            isFailed: false,
            status: "completed",
            amount: 1200,
            raw: {},
          };
        },
        approveOrder: (async (
          _p: unknown,
          opts: { orderId: string; paymentCaptured?: boolean; idempotentIfApproved?: boolean }
        ) => {
          approveCalls += 1;
          assert.equal(opts.orderId, "ord-100");
          assert.equal(opts.paymentCaptured, true);
          assert.equal(opts.idempotentIfApproved, true);
          order.status = "approved";
          return {
            order: { ...order },
            grantedCount: 1,
            grantedSubscriptions: [],
            referrerRewarded: false,
            alreadyApproved: false,
          };
        }) as unknown as typeof import("./pack-orders").approvePackOrder,
      }
    );

    assert.equal(res.received, true);
    assert.equal(res.status, "approved");
    assert.equal(res.alreadyApproved, false);
    assert.equal(approveCalls, 1);
  });

  it("does NOT fulfill when invoice is unpaid/rejected even if webhook body claims paid", async () => {
    const { prisma, order } = makeFakePrisma({
      id: "ord-101",
      orderRef: "HM-101",
      packSlug: "externat-y1",
      duration: "1m",
      paymentMethod: "slickpay",
      finalPriceDzd: 500,
      status: "pending",
      providerCheckoutId: "inv-101",
    });

    let approveCalls = 0;
    const res = await handleSlickPayWebhookPayload(
      prisma,
      { id: "inv-101", status: "paid", completed: 1 },
      {
        getInvoice: async () => ({
          invoiceId: "inv-101",
          isPaid: false,
          isFailed: true,
          status: "failed",
          amount: 500,
          raw: {},
        }),
        approveOrder: (async () => {
          approveCalls += 1;
          throw new Error("should not approve");
        }) as unknown as typeof import("./pack-orders").approvePackOrder,
      }
    );

    assert.equal(res.received, true);
    assert.equal(res.status, "rejected");
    assert.equal(order.status, "rejected");
    assert.equal(approveCalls, 0);
  });

  it("blocks fulfillment on amount mismatch", async () => {
    const { prisma, order } = makeFakePrisma({
      id: "ord-102",
      orderRef: "HM-102",
      packSlug: "externat-y1",
      duration: "1y",
      paymentMethod: "slickpay",
      finalPriceDzd: 2500,
      status: "pending",
      providerCheckoutId: "inv-102",
    });

    let approveCalls = 0;
    const res = await handleSlickPayWebhookPayload(
      prisma,
      { invoice_id: "inv-102" },
      {
        getInvoice: async () => ({
          invoiceId: "inv-102",
          isPaid: true,
          isFailed: false,
          status: "paid",
          amount: 500,
          raw: {},
        }),
        approveOrder: (async () => {
          approveCalls += 1;
          throw new Error("should not approve");
        }) as unknown as typeof import("./pack-orders").approvePackOrder,
      }
    );

    assert.equal(res.received, true);
    assert.equal(res.status, "amount_mismatch");
    assert.equal(order.status, "pending");
    assert.equal(approveCalls, 0);
  });

  it("handles duplicate idempotent webhook without double-granting", async () => {
    const { prisma } = makeFakePrisma({
      id: "ord-103",
      orderRef: "HM-103",
      packSlug: "externat-y1",
      duration: "3m",
      paymentMethod: "slickpay",
      finalPriceDzd: 1200,
      status: "approved",
      providerCheckoutId: "inv-103",
    });

    let fetchCalls = 0;
    let approveCalls = 0;
    const res = await handleSlickPayWebhookPayload(
      prisma,
      { invoice_id: "inv-103" },
      {
        getInvoice: async () => {
          fetchCalls += 1;
          throw new Error("should not re-fetch already approved order");
        },
        approveOrder: (async () => {
          approveCalls += 1;
          throw new Error("should not double-grant");
        }) as unknown as typeof import("./pack-orders").approvePackOrder,
      }
    );

    assert.equal(res.received, true);
    assert.equal(res.status, "approved");
    assert.equal(res.alreadyApproved, true);
    assert.equal(fetchCalls, 0);
    assert.equal(approveCalls, 0);
  });
});
