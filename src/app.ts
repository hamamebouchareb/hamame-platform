import compression from "compression";
import cors from "cors";
import express from "express";
import apiRoutes from "./routes";
import { isSentryEnabled, Sentry } from "./lib/sentry";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";

// Allowed browser origins for the API, read from the ALLOWED_ORIGINS env var as a
// comma-separated list (e.g. "https://hamame.dz,https://www.hamame.dz"); each entry is
// trimmed. CORS_ORIGIN is honored as a legacy fallback. Defaults to the local frontend
// dev server so existing dev setups work with zero config changes. This is a JSON API
// using Bearer token auth (no cookies), so `credentials: true` isn't needed.
function parseCorsOrigins(raw: string | undefined): string[] {
  const defaultValue = "http://localhost:3001";
  if (!raw || raw.trim() === "") {
    return [defaultValue];
  }
  return raw
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

const corsOptions: cors.CorsOptions = {
  origin: parseCorsOrigins(process.env.ALLOWED_ORIGINS ?? process.env.CORS_ORIGIN),
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "sentry-trace", "baggage"],
  maxAge: 86400,
};

export function createApp() {
  const app = express();

  app.use(cors(corsOptions));
  app.use(compression({ threshold: 1024 }));
  // rawBody: the Chargily webhook signature is an HMAC of the exact bytes.
  // Receipt uploads carry a base64 image (≤10 MB raw), so only those routes
  // get the larger limit; everything else keeps this default. DM
  // attachments (base64 data URLs inside DirectMessage.body, up to 4 MiB
  // binary ≈ 5.6 MB of JSON) need a wider default than Express's 100kb —
  // everything else stays bounded by per-route validators.
  const keepRawBody = (req: express.Request, _res: express.Response, buf: Buffer) => {
    (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
  };
  const defaultJson = express.json({ verify: keepRawBody, limit: "6mb" });
  const receiptJson = express.json({ limit: "14mb" });
  // Routes that accept a base64 receipt image: wallet transfer deposits and
  // pack orders (POST /api/packs/:packKey/orders, transfer method).
  const isReceiptUploadRoute = (req: express.Request) =>
    req.method === "POST" &&
    (req.path === "/api/wallet/transfer-deposits" || /^\/api\/packs\/[^/]+\/orders$/.test(req.path));
  app.use((req, res, next) =>
    isReceiptUploadRoute(req)
      ? receiptJson(req, res, next)
      : defaultJson(req, res, next)
  );
  app.use("/api", apiRoutes);

  app.use(notFoundHandler);
  if (isSentryEnabled()) {
    Sentry.setupExpressErrorHandler(app);
  }
  app.use(errorHandler);

  return app;
}
