import compression from "compression";
import cors from "cors";
import express from "express";
import apiRoutes from "./routes";
import { isSentryEnabled, Sentry } from "./lib/sentry";
import { requireAuth } from "./middleware/auth";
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

  // Railway is the single proxy in front of this process, so req.ip is the last
  // X-Forwarded-For entry: the address Railway itself observed.
  app.set("trust proxy", 1);

  app.use(cors(corsOptions));
  app.use(compression({ threshold: 1024 }));
  // rawBody: the Chargily webhook signature is an HMAC of the exact bytes.
  const keepRawBody = (req: express.Request, _res: express.Response, buf: Buffer) => {
    (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
  };
  const defaultJson = express.json({ verify: keepRawBody, limit: "256kb" });
  // Base64 uploads get a larger limit, and only once the caller is authenticated:
  // an anonymous request is refused before its body is read.
  const receiptJson = express.json({ limit: "14mb" }); // receipt image, ≤10 MB raw
  const attachmentJson = express.json({ limit: "6mb" }); // DM attachment, ≤4 MiB raw
  const uploadParserFor = (req: express.Request) => {
    if (req.method !== "POST") return null;
    if (req.path === "/api/wallet/transfer-deposits" || /^\/api\/packs\/[^/]+\/orders$/.test(req.path)) {
      return receiptJson;
    }
    if (
      process.env.ALLOW_DM_BASE64_ATTACHMENTS === "true" &&
      /^\/api\/dms\/conversations\/[^/]+\/messages$/.test(req.path)
    ) {
      return attachmentJson;
    }
    return null;
  };
  app.use((req, res, next) => {
    const uploadJson = uploadParserFor(req);
    if (!uploadJson) return defaultJson(req, res, next);
    void requireAuth(req, res, (err?: unknown) => (err ? next(err) : uploadJson(req, res, next)));
  });
  app.use("/api", apiRoutes);

  app.use(notFoundHandler);
  if (isSentryEnabled()) {
    Sentry.setupExpressErrorHandler(app);
  }
  app.use(errorHandler);

  return app;
}
