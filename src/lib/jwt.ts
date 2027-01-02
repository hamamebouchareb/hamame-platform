import jwt from "jsonwebtoken";

export interface AccessTokenPayload {
  userId: string;
  // Required (no default): every sign site must pass the user's current
  // version, so a site that forgets fails tsc instead of minting a v1 token.
  tokenVersion: number;
}

export interface VerifiedAccessToken {
  userId: string;
  /** Numeric "tv" claim, or null when the token predates versioning. */
  tokenVersion: number | null;
}

// Access tokens are short-lived-ish; refresh-token flow is not modeled yet (no such
// table in prisma/schema.prisma) and is out of scope for the current task.
const ACCESS_TOKEN_TTL = "7d";
const GOOGLE_TAKEOVER_TOKEN_TTL = "2m";
const GOOGLE_TAKEOVER_PURPOSE = "google_takeover";

function getSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("JWT_SECRET environment variable is not set.");
  }
  return secret;
}

// Used by POST /api/auth/register and POST /api/auth/login (auth.routes.ts).
// Embeds the user's tokenVersion as the numeric "tv" claim; see
// docs/state/14-token-invalidation-plan.md.
export function signAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign(
    { tv: payload.tokenVersion },
    getSecret(),
    { subject: payload.userId, expiresIn: ACCESS_TOKEN_TTL }
  );
}

export function verifyAccessToken(token: string): VerifiedAccessToken {
  const decoded = jwt.verify(token, getSecret(), { algorithms: ["HS256"] });
  if (typeof decoded === "string" || !decoded.sub) {
    throw new Error("Token payload is missing a subject (userId) claim.");
  }
  if ((decoded as { purpose?: unknown }).purpose !== undefined) {
    throw new Error("Token is not an access token.");
  }
  const tv = (decoded as { tv?: unknown }).tv;
  return {
    userId: decoded.sub,
    tokenVersion: typeof tv === "number" && Number.isInteger(tv) ? tv : null,
  };
}

export function signGoogleTakeoverToken(userId: string): string {
  return jwt.sign(
    { purpose: GOOGLE_TAKEOVER_PURPOSE },
    getSecret(),
    { subject: userId, expiresIn: GOOGLE_TAKEOVER_TOKEN_TTL }
  );
}

export function verifyGoogleTakeoverToken(token: string): { userId: string } {
  const decoded = jwt.verify(token, getSecret(), { algorithms: ["HS256"] });
  if (
    typeof decoded === "string" ||
    !decoded.sub ||
    (decoded as { purpose?: unknown }).purpose !== GOOGLE_TAKEOVER_PURPOSE
  ) {
    throw new Error("Invalid Google takeover token.");
  }
  return { userId: decoded.sub };
}
