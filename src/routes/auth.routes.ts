import { createHash, randomBytes } from "crypto";
import bcrypt from "bcryptjs";
import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { validateBody } from "../middleware/validate";
import { invalidateAccountState, requireAuth } from "../middleware/auth";
import { limitEmailSends, limitLogins, rateLimitByUser } from "../middleware/rateLimit";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { signAccessToken, signGoogleTakeoverToken, verifyGoogleTakeoverToken } from "../lib/jwt";
import { isEffectivelySuspended } from "../lib/suspension";
import { normalizeEmail } from "../lib/normalize-email";
import { normalizePhone, phoneLookupCandidates } from "../lib/normalize-phone";
import { FULL_NAME_MAX_LENGTH, fullNameSchema, phoneSchema } from "../lib/profile-limits";
import {
  clearLoginFailures,
  loginAttemptKeys,
  releaseLoginAttempt,
  reserveLoginAttempt,
} from "../lib/login-throttle";
import { shouldRotatePasswordOnGoogleLink } from "../lib/google-link";
import { sendPasswordResetEmail, sendVerificationEmail } from "../lib/email";
import { sendPasswordResetSms, sendVerificationSms } from "../lib/sms";
import { validateEmailRealness } from "../lib/email-guard";
import { clearEmailOtpForUser, issueEmailOtp, verifyEmailOtp } from "../lib/email-otp";
import {
  checkAndRecordTakeover,
  clearActiveDevice,
  getActiveDeviceConflict,
  getRecentTakeoverCount,
  isSameActiveDevice,
  MAX_DAILY_TAKEOVERS,
  parseDeviceLabel,
  registerActiveDevice,
} from "../lib/device-session";
import { createNotificationBestEffort } from "./notifications.routes";

const BCRYPT_SALT_ROUNDS = 10;

const PASSWORD_RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour

// Verification tokens are valid longer than reset tokens (24h) since there's no
// password-change urgency — the user just needs to click before it lapses.
const VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// Password reset tokens are stored hashed with sha256 (NOT bcrypt) — they're high-entropy
// single-use lookup tokens, not human-memorizable passwords, so a fast deterministic hash
// is the right trade-off: it still prevents a DB leak from exposing usable tokens while
// letting us look the user up directly by hash in reset-password.
function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

// Production-safe token logging: raw single-use tokens must never reach
// production logs (a log leak would be a credential leak). Outside
// production the full token is logged for testability; in production only a
// masked identifier plus the words "token issued".
function maskIdentifier(identifier: string | null | undefined): string {
  if (!identifier) return "unknown";
  const at = identifier.indexOf("@");
  if (at > 0) return `${identifier[0]}***@${identifier.slice(at + 1)}`;
  return `***${identifier.slice(-2)}`;
}

function shouldExposeDevAuthTokens(): boolean {
  return (
    process.env.NODE_ENV === "test" ||
    (process.env.NODE_ENV === "development" && process.env.EXPOSE_DEV_AUTH_TOKENS === "true")
  );
}

function createVerificationToken(channel: "email" | "phone", target: string): {
  rawToken: string;
  tokenHash: string;
} {
  const payload = JSON.stringify({ c: channel, t: target, r: randomBytes(32).toString("hex") });
  const rawToken = Buffer.from(payload, "utf8").toString("base64url");
  return { rawToken, tokenHash: sha256(rawToken) };
}

function parseVerificationToken(rawToken: string): { channel: "email" | "phone"; target: string } | null {
  try {
    const decoded = Buffer.from(rawToken, "base64url").toString("utf8");
    const parsed = JSON.parse(decoded) as { c?: unknown; t?: unknown };
    if ((parsed.c === "email" || parsed.c === "phone") && typeof parsed.t === "string" && parsed.t.length > 0) {
      return { channel: parsed.c, target: parsed.t };
    }
    return null;
  } catch {
    return null;
  }
}

function logTokenIssued(kind: string, identifier: string | null | undefined, rawToken: string): void {
  if (!shouldExposeDevAuthTokens()) {
    console.log(`[auth] ${kind} token issued for ${maskIdentifier(identifier)}`);
    return;
  }
  console.log(`[DEV] ${kind} token for ${identifier ?? "unknown"}: ${rawToken}`);
}

// Fields safe to return to the client. Deliberately excludes passwordHash — callers
// must select passwordHash separately (e.g. for login's comparison) and pass the full
// row through toUserResponse, which strips it before it reaches any response body.
const safeUserSelect = {
  id: true,
  email: true,
  phone: true,
  fullName: true,
  facultyId: true,
  yearId: true,
  university: true,
  wilaya: true,
  profilePhotoUrl: true,
  uiLanguage: true,
  theme: true,
  status: true,
  emailVerifiedAt: true,
  phoneVerifiedAt: true,
  createdAt: true,
} as const;

function toUserResponse(user: {
  id: string;
  email: string | null;
  phone: string | null;
  fullName: string | null;
  facultyId: string | null;
  yearId: string | null;
  university: string | null;
  wilaya: string | null;
  profilePhotoUrl: string | null;
  uiLanguage: string;
  theme: string;
  status: string;
  emailVerifiedAt: Date | null;
  phoneVerifiedAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: user.id,
    email: user.email,
    phone: user.phone,
    fullName: user.fullName,
    facultyId: user.facultyId,
    yearId: user.yearId,
    university: user.university,
    wilaya: user.wilaya,
    profilePhotoUrl: user.profilePhotoUrl,
    uiLanguage: user.uiLanguage,
    theme: user.theme,
    status: user.status,
    emailVerifiedAt: user.emailVerifiedAt,
    phoneVerifiedAt: user.phoneVerifiedAt,
    createdAt: user.createdAt,
  };
}

// docs/hamame_api_contract.md — "Auth & Account" section.
// These endpoints are inherently pre-authentication, so no requireAuth here.
const router = Router();

function preserveRawPhone(req: Request, _res: Response, next: NextFunction) {
  const raw = (req.body as Record<string, unknown> | undefined)?.phone;
  if (typeof raw === "string") {
    (req as Request & { rawPhone?: string }).rawPhone = raw.trim();
  }
  next();
}

const identifierRefinement = <T extends { email?: string; phone?: string }>(data: T, ctx: z.RefinementCtx) => {
  if (!data.email && !data.phone) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Either email or phone is required.",
      path: ["email"],
    });
  }
};

// POST /api/auth/register — FR-1: register via email or phone.
const registerSchema = z
  .object({
    email: z.string().transform((s) => normalizeEmail(s)).pipe(z.string().email()).optional(),
    phone: phoneSchema.optional(),
    password: z.string().min(8),
    fullName: fullNameSchema,
    deviceId: z.string().min(4).max(128).optional(),
  })
  .superRefine(identifierRefinement);

async function register(req: Request, res: Response, next: NextFunction) {
  try {
    const { email, phone, password, fullName, deviceId } = req.body as z.infer<typeof registerSchema>;
    const rawPhone = (req as Request & { rawPhone?: string }).rawPhone;
    const phoneCandidates = phone ? phoneLookupCandidates(phone, rawPhone) : [];
    const deviceLabel = parseDeviceLabel(req.headers?.["user-agent"]);

    if (email) {
      const emailCheck = await validateEmailRealness(email);
      if (!emailCheck.ok) {
        throw new ApiError(
          400,
          emailCheck.code,
          emailCheck.message,
          emailCheck.code === "EMAIL_TYPO_SUGGESTION"
            ? { suggestedEmail: emailCheck.suggestedEmail }
            : undefined
        );
      }
    }

    const existing = await prisma.user.findFirst({
      where: {
        OR: [
          ...(email ? [{ email }] : []),
          ...(phoneCandidates.length > 0 ? [{ phone: { in: phoneCandidates } }] : []),
        ],
      },
      select: { id: true },
    });
    if (existing) {
      throw new ApiError(409, "ALREADY_REGISTERED", "An account with this email or phone already exists.");
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);

    const user = await prisma.user.create({
      data: { email, phone, passwordHash, fullName, lastActiveAt: new Date() },
      select: { ...safeUserSelect, tokenVersion: true },
    });

    // FR-3: mint a single-use verification token right after creation so the new account
    // is ready for POST /api/auth/verify immediately. Same hashing/expiry rationale as
    // the password reset token, but with a 24h TTL since verification isn't urgent.
    const verificationChannel = user.email ? "email" : "phone";
    const verificationTarget = (user.email ?? user.phone)!;
    const { rawToken: rawVerificationToken, tokenHash: verificationTokenHash } = createVerificationToken(
      verificationChannel,
      verificationTarget
    );
    await prisma.user.update({
      where: { id: user.id },
      data: {
        verificationTokenHash,
        verificationTokenExpiresAt: new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS),
      },
    });

    // Testability fallback (same documented pattern as forgot-password): the raw
    // token is logged to the server console and additionally returned in the
    // response ONLY outside production, so FR-3 stays testable when no delivery
    // provider is configured. Never include it in production.
    logTokenIssued("Verification", user.email ?? user.phone, rawVerificationToken);

    // Every new registrant gets the default 'student_free' role (PRD Section 6). The
    // Role row is looked up by name rather than a hardcoded id since prisma/seed.ts
    // generates ids at seed time, not fixed ones. This shouldn't ever be missing once
    // the DB is seeded, but registration itself must not hard-fail on a seeding gap —
    // so a missing role only logs a warning and skips the assignment rather than
    // rejecting the whole signup (the same sequential-await style as the rest of this
    // handler, which has no existing transaction to join).
    const studentFreeRole = await prisma.role.findUnique({ where: { name: "student_free" } });
    if (studentFreeRole) {
      await prisma.userRole.create({ data: { userId: user.id, roleId: studentFreeRole.id } });
    } else {
      console.warn(
        `[auth.routes] 'student_free' role not found — skipping default role assignment for new user ${user.id}. Has prisma/seed.ts been run?`
      );
    }

    registerActiveDevice(user.id, { deviceId, deviceLabel });
    const accessToken = signAccessToken({ userId: user.id, tokenVersion: user.tokenVersion });

    // Warn-only verification: the email/SMS send is best-effort and never fails
    // registration. Phone-only accounts get the token by SMS; email accounts by
    // email (both clickable link token AND 6-digit OTP code). The dev fallback
    // (raw token + code in log/non-production response) stays intact so the flow
    // remains testable with no provider keys configured.
    let verificationEmailSent = false;
    let verificationSmsSent = false;
    let verificationCode: string | undefined;
    if (user.email) {
      const otpResult = issueEmailOtp(user.id, user.email, { bypassCooldown: true });
      if (otpResult.ok) {
        verificationCode = otpResult.code;
        logTokenIssued("Verification OTP", user.email, otpResult.code);
      }
      verificationEmailSent = await sendVerificationEmail({
        to: user.email,
        token: rawVerificationToken,
        code: verificationCode,
        fullName: user.fullName,
      });
    } else if (user.phone) {
      verificationSmsSent = await sendVerificationSms({
        to: user.phone,
        token: rawVerificationToken,
      });
    }

    const responseBody: {
      accessToken: string;
      user: ReturnType<typeof toUserResponse>;
      verificationEmailSent: boolean;
      verificationSmsSent: boolean;
      verificationToken?: string;
      verificationCode?: string;
    } = { accessToken, user: toUserResponse(user), verificationEmailSent, verificationSmsSent };
    if (shouldExposeDevAuthTokens()) {
      responseBody.verificationToken = rawVerificationToken;
      if (verificationCode) {
        responseBody.verificationCode = verificationCode;
      }
    }
    res.status(201).json(responseBody);
  } catch (err) {
    next(err);
  }
}

router.post("/register", limitEmailSends, preserveRawPhone, validateBody(registerSchema), register);

const ADMIN_EXEMPT_ROLES = ["admin", "super_admin"];
const RECENT_STUDY_SESSION_WINDOW_MS = 2 * 60 * 60 * 1000; // 2 hours

async function isAdminUser(userId: string): Promise<boolean> {
  const adminRole = await prisma.userRole.findFirst({
    where: {
      userId,
      role: { name: { in: ADMIN_EXEMPT_ROLES } },
    },
    select: { roleId: true },
  });
  return Boolean(adminRole);
}

async function hasRecentInProgressStudySession(userId: string): Promise<boolean> {
  const activeSession = await prisma.studySession.findFirst({
    where: {
      userId,
      completedAt: null,
      startedAt: { gte: new Date(Date.now() - RECENT_STUDY_SESSION_WINDOW_MS) },
    },
    select: { id: true, mode: true },
  });
  return Boolean(activeSession);
}

async function notifyAdminsOfSuspiciousTakeovers(
  user: { id: string; fullName: string | null; email: string | null; phone: string | null },
  usedToday: number
): Promise<void> {
  try {
    const adminRoles = await prisma.userRole.findMany({
      where: {
        role: { name: { in: ADMIN_EXEMPT_ROLES } },
        user: { status: "active" },
      },
      select: { userId: true },
    });
    const adminIds = [...new Set(adminRoles.map((r) => r.userId))];
    const displayName = user.fullName || user.email || user.phone || user.id;
    const identifier = user.email || user.phone || user.id;
    for (const adminId of adminIds) {
      await createNotificationBestEffort({
        userId: adminId,
        category: "systeme",
        title: "Activité de partage suspecte",
        body: `${displayName} (${identifier}) a dépassé la limite de ${usedToday}/${MAX_DAILY_TAKEOVERS} changements d'appareil en 24h.`,
      });
    }
  } catch {
    // Best-effort admin alert must never interfere with auth response.
  }
}

// POST /api/auth/login
const loginSchema = z
  .object({
    email: z.string().transform((s) => normalizeEmail(s)).pipe(z.string().email()).optional(),
    phone: z.string().transform((s) => normalizePhone(s)).pipe(z.string().min(6)).optional(),
    password: z.string().min(1),
    forceTakeover: z.boolean().optional().default(false),
    deviceId: z.string().min(4).max(128).optional(),
  })
  .superRefine(identifierRefinement);

async function login(req: Request, res: Response, next: NextFunction) {
  const { email, phone, password, forceTakeover, deviceId } = req.body as z.infer<typeof loginSchema>;
  const attemptKeys = loginAttemptKeys({ email, phone });
  try {
    const retryAfter = reserveLoginAttempt(attemptKeys);
    if (retryAfter !== null) {
      res.setHeader("Retry-After", String(retryAfter));
      throw new ApiError(429, "RATE_LIMITED", "Too many failed login attempts. Please try again later.");
    }

    const rawPhone = (req as Request & { rawPhone?: string }).rawPhone;
    const phoneCandidates = phone ? phoneLookupCandidates(phone, rawPhone) : [];

    const user = await prisma.user.findFirst({
      where: {
        OR: [
          ...(email ? [{ email }] : []),
          ...(phoneCandidates.length > 0 ? [{ phone: { in: phoneCandidates } }] : []),
        ],
      },
      select: {
        ...safeUserSelect,
        passwordHash: true,
        suspendedUntil: true,
        tokenVersion: true,
        lastActiveAt: true,
      },
    });

    // Same 401 for "no such account" and "wrong password" to avoid leaking which
    // identifiers are registered.
    const invalidCredentials = () => new ApiError(401, "INVALID_CREDENTIALS", "Invalid email/phone or password.");

    if (!user) {
      throw invalidCredentials();
    }

    if (user.status === "deleted") {
      throw invalidCredentials();
    }

    let passwordMatches: boolean;
    try {
      passwordMatches = await bcrypt.compare(password, user.passwordHash);
    } catch {
      // A malformed/non-bcrypt hash is still an authentication failure, not a server error.
      passwordMatches = false;
    }
    if (!passwordMatches) {
      throw invalidCredentials();
    }
    // Only this account's own identifiers: a request may also name someone else's.
    clearLoginFailures(loginAttemptKeys(user));

    // BR-5: a suspended account gets 403 instead of a token — checked AFTER
    // the password so a wrong password never reveals the suspension. The end
    // date (or null for indefinite) rides in details for the client message.
    if (isEffectivelySuspended(user.status, user.suspendedUntil)) {
      throw new ApiError(403, "ACCOUNT_SUSPENDED", "This account is suspended.", {
        suspendedUntil: user.suspendedUntil ? user.suspendedUntil.toISOString() : null,
      });
    }

    const deviceLabel = parseDeviceLabel(req.headers?.["user-agent"]);
    const admin = await isAdminUser(user.id);

    if (!admin) {
      const conflict = getActiveDeviceConflict(user.id, deviceId, user.lastActiveAt);

      if (conflict && !forceTakeover) {
        const hasActiveStudySession = await hasRecentInProgressStudySession(user.id);
        const switchesUsedToday = getRecentTakeoverCount(user.id);
        throw new ApiError(
          409,
          "ACTIVE_SESSION_EXISTS",
          "Ce compte est déjà connecté sur un autre appareil.",
          {
            deviceLabel: conflict.deviceLabel,
            lastActiveAt: conflict.lastActiveAt,
            hasActiveStudySession,
            switchesUsedToday,
            maxSwitchesPerDay: MAX_DAILY_TAKEOVERS,
          }
        );
      }

      if (conflict && forceTakeover) {
        const takeoverCheck = checkAndRecordTakeover(user.id);
        if (!takeoverCheck.allowed) {
          await notifyAdminsOfSuspiciousTakeovers(user, takeoverCheck.usedToday);
          throw new ApiError(
            429,
            "TOO_MANY_DEVICE_SWITCHES",
            "Trop de changements d'appareil en 24h. Réessayez plus tard ou déconnectez l'autre appareil.",
            {
              nextAllowedAt: takeoverCheck.nextAllowedAt,
              maxSwitchesPerDay: MAX_DAILY_TAKEOVERS,
            }
          );
        }

        const updated = await prisma.user.update({
          where: { id: user.id },
          data: {
            tokenVersion: { increment: 1 },
            lastActiveAt: new Date(),
          },
          select: { tokenVersion: true },
        });
        invalidateAccountState(user.id);
        registerActiveDevice(user.id, { deviceId, deviceLabel });

        const accessToken = signAccessToken({ userId: user.id, tokenVersion: updated.tokenVersion });
        res.status(200).json({
          accessToken,
          user: toUserResponse(user),
          takeoverWarning: takeoverCheck.warning,
          switchesUsedToday: takeoverCheck.usedToday,
          maxSwitchesPerDay: MAX_DAILY_TAKEOVERS,
        });
        return;
      }

      // No active conflict: stamp presence and rotate tokenVersion when switching
      // from an older inactive session on another device (same-device re-login
      // keeps the current tokenVersion).
      const sameDevice = isSameActiveDevice(user.id, deviceId);
      const shouldRotate = !sameDevice && user.lastActiveAt !== null;
      const updated = await prisma.user.update({
        where: { id: user.id },
        data: {
          ...(shouldRotate ? { tokenVersion: { increment: 1 } } : {}),
          lastActiveAt: new Date(),
        },
        select: { tokenVersion: true },
      });
      invalidateAccountState(user.id);
      registerActiveDevice(user.id, { deviceId, deviceLabel });

      const accessToken = signAccessToken({ userId: user.id, tokenVersion: updated.tokenVersion });
      res.status(200).json({ accessToken, user: toUserResponse(user) });
      return;
    }

    const accessToken = signAccessToken({ userId: user.id, tokenVersion: user.tokenVersion });
    res.status(200).json({ accessToken, user: toUserResponse(user) });
  } catch (err) {
    if (!(err instanceof ApiError)) releaseLoginAttempt(attemptKeys);
    next(err);
  }
}

router.post("/login", limitLogins, preserveRawPhone, validateBody(loginSchema), login);

// POST /api/auth/logout — revokes the current token and clears active device state
// so the user can sign in cleanly on another device without triggering a conflict.
async function logout(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    await prisma.user.update({
      where: { id: userId },
      data: {
        tokenVersion: { increment: 1 },
        lastActiveAt: null,
      },
    });
    invalidateAccountState(userId);
    clearActiveDevice(userId);
    res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
}

router.post("/logout", requireAuth, logout);

// POST /api/auth/forgot-password
const forgotPasswordSchema = z
  .object({
    email: z.string().transform((s) => normalizeEmail(s)).pipe(z.string().email()).optional(),
    phone: z.string().transform((s) => normalizePhone(s)).pipe(z.string().min(6)).optional(),
  })
  .superRefine(identifierRefinement);

const RESET_TOKEN_GENERIC_MESSAGE = "If an account exists for that email or phone, a password reset token has been issued.";

async function forgotPassword(req: Request, res: Response, next: NextFunction) {
  try {
    const { email, phone } = req.body as z.infer<typeof forgotPasswordSchema>;
    const rawPhone = (req as Request & { rawPhone?: string }).rawPhone;
    const phoneCandidates = phone ? phoneLookupCandidates(phone, rawPhone) : [];

    const user = await prisma.user.findFirst({
      where: {
        OR: [
          ...(email ? [{ email }] : []),
          ...(phoneCandidates.length > 0 ? [{ phone: { in: phoneCandidates } }] : []),
        ],
      },
      select: { id: true, email: true, phone: true, fullName: true, status: true },
    });

    // Anti-enumeration: respond identically whether or not the identifier is registered.
    // Deleted accounts are treated as not-found too — we never mint a token for them, and
    // the identical 200 hides the difference, mirroring login's handling of deleted users.
    if (user && user.status !== "deleted") {
      const rawToken = randomBytes(32).toString("hex");
      const tokenHash = sha256(rawToken);
      const expiresAt = new Date(Date.now() + PASSWORD_RESET_TOKEN_TTL_MS);

      await prisma.user.update({
        where: { id: user.id },
        data: {
          passwordResetTokenHash: tokenHash,
          passwordResetTokenExpiresAt: expiresAt,
        },
      });

      // The raw token is logged to the server console, and additionally returned
      // in the response ONLY outside production so the flow is testable without
      // real delivery. Never include it in the response when NODE_ENV === 'production'.
      // Delivery itself is best-effort (see above); when no provider is configured
      // the log is the only copy.
      logTokenIssued("Password reset", user.email ?? user.phone, rawToken);

      // Best-effort reset delivery (same pattern as registration): email accounts
      // via Resend, phone-only accounts via SMS. The response stays generic
      // either way — revealing delivery would leak whether the identifier is
      // registered.
      if (user.email) {
        await sendPasswordResetEmail({ to: user.email, token: rawToken, fullName: user.fullName });
      } else if (user.phone) {
        await sendPasswordResetSms({ to: user.phone, token: rawToken });
      }

      if (shouldExposeDevAuthTokens()) {
        res.status(200).json({ message: RESET_TOKEN_GENERIC_MESSAGE, resetToken: rawToken });
      } else {
        res.status(200).json({ message: RESET_TOKEN_GENERIC_MESSAGE });
      }
    } else {
      res.status(200).json({ message: RESET_TOKEN_GENERIC_MESSAGE });
    }
  } catch (err) {
    next(err);
  }
}

router.post("/forgot-password", limitEmailSends, preserveRawPhone, validateBody(forgotPasswordSchema), forgotPassword);

// POST /api/auth/reset-password
const resetPasswordSchema = z.object({
  token: z.string().min(1),
  newPassword: z.string().min(8),
});

// Shared by reset-password and verify — keep the wording token-type-neutral so a
// verify failure doesn't claim the caller's "reset token" is bad.
const invalidOrExpiredToken = () =>
  new ApiError(400, "INVALID_OR_EXPIRED_TOKEN", "The token is invalid or has expired.");

async function resetPassword(req: Request, res: Response, next: NextFunction) {
  try {
    const { token, newPassword } = req.body as z.infer<typeof resetPasswordSchema>;

    const tokenHash = sha256(token);
    const user = await prisma.user.findFirst({
      where: {
        passwordResetTokenHash: tokenHash,
        passwordResetTokenExpiresAt: { gt: new Date() },
      },
      select: { id: true, status: true },
    });

    // Same error for "no matching token", "expired", and "deleted account" — the client
    // learns nothing beyond the token being unusable (no account-status enumeration).
    if (!user || user.status === "deleted") {
      throw invalidOrExpiredToken();
    }

    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS);

    // Single-use: consuming the token clears both reset fields so it can't be replayed.
    // The version bump rides the same write, revoking every older session at once.
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        passwordResetTokenHash: null,
        passwordResetTokenExpiresAt: null,
        tokenVersion: { increment: 1 },
      },
      select: safeUserSelect,
    });
    invalidateAccountState(user.id);
    clearLoginFailures(loginAttemptKeys(updated));

    // Deliberately no accessToken here — resetting a password must not also log the user
    // in; they authenticate again via /login with the new password.
    res.status(200).json({ user: toUserResponse(updated) });
  } catch (err) {
    next(err);
  }
}

router.post("/reset-password", validateBody(resetPasswordSchema), resetPassword);

// POST /api/auth/verify — FR-3: email/phone verification.
const verifySchema = z.object({
  token: z.string().min(1),
});

async function verify(req: Request, res: Response, next: NextFunction) {
  try {
    const { token } = req.body as z.infer<typeof verifySchema>;

    const tokenHash = sha256(token);
    const user = await prisma.user.findFirst({
      where: {
        verificationTokenHash: tokenHash,
        verificationTokenExpiresAt: { gt: new Date() },
      },
      select: {
        id: true,
        status: true,
        email: true,
        phone: true,
        emailVerifiedAt: true,
        phoneVerifiedAt: true,
      },
    });

    // Same error for "no matching token", "expired", and "deleted account" — the client
    // learns nothing beyond the token being unusable (no account-status enumeration).
    if (!user || user.status === "deleted") {
      throw invalidOrExpiredToken();
    }

    const parsedToken = parseVerificationToken(token);
    if (!parsedToken) {
      throw invalidOrExpiredToken();
    }

    let emailVerifiedAt = user.emailVerifiedAt;
    let phoneVerifiedAt = user.phoneVerifiedAt;
    if (parsedToken.channel === "email") {
      if (!user.email || user.email !== parsedToken.target) {
        throw invalidOrExpiredToken();
      }
      emailVerifiedAt = user.emailVerifiedAt ?? new Date();
    } else {
      if (!user.phone || user.phone !== parsedToken.target) {
        throw invalidOrExpiredToken();
      }
      phoneVerifiedAt = user.phoneVerifiedAt ?? new Date();
    }

    // Single-use: consuming the token clears both verification fields so it can't be replayed.
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerifiedAt,
        phoneVerifiedAt,
        verificationTokenHash: null,
        verificationTokenExpiresAt: null,
      },
      select: safeUserSelect,
    });

    if (parsedToken.channel === "email") {
      clearEmailOtpForUser(user.id);
    }
    res.status(200).json({ user: toUserResponse(updated) });
  } catch (err) {
    next(err);
  }
}

router.post("/verify", validateBody(verifySchema), verify);

// POST /api/auth/verify-code — 6-digit email OTP verification (authenticated).
const verifyCodeSchema = z.object({
  code: z.string().min(4).max(12),
});

async function verifyCode(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { code } = req.body as z.infer<typeof verifyCodeSchema>;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: safeUserSelect,
    });
    if (!user || user.status === "deleted") {
      throw new ApiError(404, "USER_NOT_FOUND", "User not found.");
    }
    if (user.emailVerifiedAt) {
      res.status(200).json({ alreadyVerified: true, verified: true, user: toUserResponse(user) });
      return;
    }
    if (!user.email) {
      throw new ApiError(400, "NO_EMAIL_ON_ACCOUNT", "This account has no email address to verify.");
    }

    const otpCheck = verifyEmailOtp(user.id, user.email, code);
    if (!otpCheck.ok) {
      if (otpCheck.code === "OTP_TOO_MANY_ATTEMPTS") {
        throw new ApiError(
          429,
          "OTP_TOO_MANY_ATTEMPTS",
          "Trop de tentatives incorrectes. Demandez un nouveau code de vérification."
        );
      }
      if (otpCheck.code === "OTP_INVALID") {
        throw new ApiError(400, "OTP_INVALID", "Code de vérification incorrect.", {
          remainingAttempts: otpCheck.remainingAttempts,
        });
      }
      throw new ApiError(
        400,
        "OTP_EXPIRED_OR_MISSING",
        "Ce code a expiré ou n'est plus valide. Demandez un nouveau code."
      );
    }

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerifiedAt: new Date(),
        verificationTokenHash: null,
        verificationTokenExpiresAt: null,
      },
      select: safeUserSelect,
    });
    invalidateAccountState(user.id);

    res.status(200).json({ verified: true, user: toUserResponse(updated) });
  } catch (err) {
    next(err);
  }
}

router.post("/verify-code", requireAuth, limitLogins, validateBody(verifyCodeSchema), verifyCode);

// POST /api/auth/resend-verification — re-issue a verification email/SMS to the
// caller themselves. Warn-only policy companion to /verify: authenticated
// (no enumeration risk), idempotent when already verified, mints a fresh 24h
// token since only the hash of the previous one is stored. The send itself is
// best-effort — the endpoint reports whether the message went out. Email
// accounts go by email (Resend), phone-only accounts by SMS (Twilio).
async function resendVerification(req: Request, res: Response, next: NextFunction) {
  try {
    const caller = await prisma.user.findUnique({
      where: { id: req.auth!.userId },
      select: {
        id: true,
        email: true,
        phone: true,
        fullName: true,
        status: true,
        emailVerifiedAt: true,
        phoneVerifiedAt: true,
      },
    });

    if (!caller || caller.status === "deleted") {
      throw new ApiError(404, "USER_NOT_FOUND", "User not found.");
    }

    if (!caller.email && !caller.phone) {
      throw new ApiError(400, "NO_EMAIL_ON_ACCOUNT", "This account has no email address or phone number to verify.");
    }

    const needsEmail = Boolean(caller.email && !caller.emailVerifiedAt);
    const needsPhone = Boolean(caller.phone && !caller.phoneVerifiedAt);

    if (!needsEmail && !needsPhone) {
      res.status(200).json({ alreadyVerified: true, message: "This account is already verified." });
      return;
    }

    const channel = needsEmail ? "email" : "phone";
    const target = (needsEmail ? caller.email : caller.phone)!;

    let otpCode: string | undefined;
    let cooldownSeconds: number | undefined;
    if (needsEmail) {
      const otpResult = issueEmailOtp(caller.id, caller.email!);
      if (!otpResult.ok) {
        res.setHeader("Retry-After", String(otpResult.retryAfterSeconds));
        throw new ApiError(
          429,
          otpResult.code,
          otpResult.code === "OTP_COOLDOWN"
            ? "Veuillez patienter avant de demander un nouveau code."
            : "Limite quotidienne de 5 codes atteinte. Réessayez plus tard.",
          { retryAfterSeconds: otpResult.retryAfterSeconds }
        );
      }
      otpCode = otpResult.code;
      cooldownSeconds = otpResult.cooldownSeconds;
      logTokenIssued("Verification OTP", caller.email, otpCode);
    }

    const { rawToken, tokenHash } = createVerificationToken(channel, target);
    await prisma.user.update({
      where: { id: caller.id },
      data: {
        verificationTokenHash: tokenHash,
        verificationTokenExpiresAt: new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS),
      },
    });

    if (needsEmail) {
      const verificationEmailSent = await sendVerificationEmail({
        to: caller.email!,
        token: rawToken,
        code: otpCode,
        fullName: caller.fullName,
      });

      const responseBody: {
        alreadyVerified: false;
        verificationEmailSent: boolean;
        cooldownSeconds: number;
        message: string;
        verificationCode?: string;
      } = {
        alreadyVerified: false,
        verificationEmailSent,
        cooldownSeconds: cooldownSeconds ?? 60,
        message: verificationEmailSent
          ? "A new verification email has been sent."
          : "A new verification token was issued, but the email could not be sent yet.",
      };
      if (shouldExposeDevAuthTokens() && otpCode) {
        responseBody.verificationCode = otpCode;
      }
      res.status(200).json(responseBody);
      return;
    }

    // Unverified phone (either phone-only or email already verified).
    const verificationSmsSent = await sendVerificationSms({
      to: caller.phone!,
      token: rawToken,
    });

    res.status(200).json({
      alreadyVerified: false,
      verificationSmsSent,
      message: verificationSmsSent
        ? "A new verification SMS has been sent."
        : "A new verification token was issued, but the SMS could not be sent yet.",
    });
  } catch (err) {
    next(err);
  }
}

router.post("/resend-verification", requireAuth, limitEmailSends, resendVerification);

// POST /api/auth/update-unverified-email — lets a student fix a mistyped email
// before verifying it, running the same realness/disposable shield and issuing
// a fresh link token + 6-digit OTP. Capped at 3/hour per user.
const limitUnverifiedEmailUpdates = rateLimitByUser(
  60 * 60 * 1000,
  3,
  "update_unverified_email"
);

const updateUnverifiedEmailSchema = z.object({
  email: z.string().transform((s) => normalizeEmail(s)).pipe(z.string().email()),
});

async function updateUnverifiedEmail(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { email: newEmail } = req.body as z.infer<typeof updateUnverifiedEmailSchema>;

    const caller = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        fullName: true,
        status: true,
        emailVerifiedAt: true,
      },
    });
    if (!caller || caller.status === "deleted") {
      throw new ApiError(404, "USER_NOT_FOUND", "User not found.");
    }
    if (caller.emailVerifiedAt !== null) {
      throw new ApiError(400, "EMAIL_ALREADY_VERIFIED", "Votre adresse e-mail est déjà vérifiée.");
    }

    const emailCheck = await validateEmailRealness(newEmail);
    if (!emailCheck.ok) {
      throw new ApiError(
        400,
        emailCheck.code,
        emailCheck.message,
        emailCheck.code === "EMAIL_TYPO_SUGGESTION"
          ? { suggestedEmail: emailCheck.suggestedEmail }
          : undefined
      );
    }

    const taken = await prisma.user.findFirst({
      where: { email: newEmail, NOT: { id: caller.id } },
      select: { id: true },
    });
    if (taken) {
      throw new ApiError(409, "EMAIL_TAKEN", "Cette adresse e-mail est déjà utilisée par un autre compte.");
    }

    const otpResult = issueEmailOtp(caller.id, newEmail, { bypassCooldown: true });
    if (!otpResult.ok) {
      res.setHeader("Retry-After", String(otpResult.retryAfterSeconds));
      throw new ApiError(
        429,
        otpResult.code,
        "Limite quotidienne de 5 codes atteinte. Réessayez plus tard.",
        { retryAfterSeconds: otpResult.retryAfterSeconds }
      );
    }

    const { rawToken, tokenHash } = createVerificationToken("email", newEmail);
    const updated = await prisma.user.update({
      where: { id: caller.id },
      data: {
        email: newEmail,
        verificationTokenHash: tokenHash,
        verificationTokenExpiresAt: new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS),
      },
      select: safeUserSelect,
    });
    invalidateAccountState(caller.id);

    logTokenIssued("Verification", newEmail, rawToken);
    logTokenIssued("Verification OTP", newEmail, otpResult.code);

    const verificationEmailSent = await sendVerificationEmail({
      to: newEmail,
      token: rawToken,
      code: otpResult.code,
      fullName: updated.fullName,
    });

    const responseBody: {
      user: ReturnType<typeof toUserResponse>;
      verificationEmailSent: boolean;
      cooldownSeconds: number;
      verificationCode?: string;
    } = {
      user: toUserResponse(updated),
      verificationEmailSent,
      cooldownSeconds: otpResult.cooldownSeconds,
    };
    if (shouldExposeDevAuthTokens()) {
      responseBody.verificationCode = otpResult.code;
    }
    res.status(200).json(responseBody);
  } catch (err) {
    next(err);
  }
}

router.post(
  "/update-unverified-email",
  requireAuth,
  limitUnverifiedEmailUpdates,
  validateBody(updateUnverifiedEmailSchema),
  updateUnverifiedEmail
);

// POST /api/auth/change-password — authenticated self-service password change (settings
// page). The caller proves knowledge of the CURRENT password, so unlike reset-password
// there is nothing to invalidate: existing access tokens stay valid and no re-login is
// forced. This router is otherwise pre-auth, hence the per-route requireAuth.
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  // Same strength rule as register/reset-password: min 8.
  newPassword: z.string().min(8),
});

// One generic rejection for every failure mode (bad current password, deleted account)
// — mirroring login's anti-enumeration stance: the response must not reveal which check
// failed.
const changeFailed = () =>
  new ApiError(400, "PASSWORD_CHANGE_FAILED", "Unable to change the password. Verify the current password and try again.");

async function changePassword(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { currentPassword, newPassword } = req.body as z.infer<typeof changePasswordSchema>;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, status: true, passwordHash: true },
    });
    if (!user || user.status === "deleted") {
      throw changeFailed();
    }

    let currentPasswordMatches: boolean;
    try {
      currentPasswordMatches = await bcrypt.compare(currentPassword, user.passwordHash);
    } catch {
      // A malformed/non-bcrypt hash is a failed verification, not a server error.
      currentPasswordMatches = false;
    }
    if (!currentPasswordMatches) {
      throw changeFailed();
    }

    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS);
    const updated = await prisma.user.update({
      where: { id: user.id },
      // Bump the token version in the SAME write that changes the password,
      // so no request can slip between the two (atomic revocation).
      data: {
        passwordHash,
        passwordResetTokenHash: null,
        passwordResetTokenExpiresAt: null,
        tokenVersion: { increment: 1 },
      },
      select: { ...safeUserSelect, tokenVersion: true },
    });
    invalidateAccountState(user.id);

    // Fresh token on the new version (additive field — message and user stay
    // exactly as before), so the changer stays signed in on this device while
    // every older token dies on its next request.
    const accessToken = signAccessToken({ userId: updated.id, tokenVersion: updated.tokenVersion });

    res.status(200).json({ message: "Password updated.", user: toUserResponse(updated), accessToken });
  } catch (err) {
    next(err);
  }
}

router.post("/change-password", requireAuth, limitLogins, validateBody(changePasswordSchema), changePassword);

// ---------------------------------------------------------------------------
// Google OAuth (M9) — authorization-code flow, env-gated (see src/lib/oauth-google.ts).
// Disabled (no GOOGLE_CLIENT_ID/SECRET) = every entry fails closed with 501.
//
// Account-linking rule (decided, documented — the product input the handoff
// asked for): the Google `sub` is the stable identity, never the email.
// Returning sub → log in. Unknown sub + known non-deleted email → link (set
// googleSub, stamp emailVerifiedAt) + log in — safe because Google verified
// the email. Unknown sub + unknown email → create (mirroring register:
// random unusable password, student_free role, email verified immediately).
// Deleted accounts are rejected exactly like password login (generic 401).
// ---------------------------------------------------------------------------
import {
  buildGoogleAuthUrl,
  consumeOAuthState,
  exchangeCodeForProfile,
  frontendLoginRedirect,
  isGoogleConfigured,
  mintOAuthState,
} from "../lib/oauth-google";

function googleNotConfigured() {
  return new ApiError(501, "OAUTH_NOT_CONFIGURED", "Google sign-in is not configured on this server.");
}

// GET /api/auth/providers — advertises third-party logins (public, leaks
// nothing). The frontend hides the Google button when this says false.
router.get("/providers", (_req: Request, res: Response) => {
  res.status(200).json({ providers: { google: isGoogleConfigured() } });
});

// GET /api/auth/google/url — fresh authorization URL (with CSRF state) for
// the frontend button to redirect to.
router.get("/google/url", (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!isGoogleConfigured()) throw googleNotConfigured();
    res.status(200).json({ url: buildGoogleAuthUrl(mintOAuthState()) });
  } catch (err) {
    next(err);
  }
});

// GET /api/auth/google/callback — Google redirects here with ?code=&state=.
// Failures redirect to the frontend login page with ?google_error=<code> (no
// internals leak); success redirects with ?google_token=<jwt>, the same
// query-handoff pattern the /verify page already uses.
router.get("/google/callback", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const frontendBase = (process.env.FRONTEND_URL ?? "http://localhost:3001").replace(/\/+$/, "");
    const fail = (code: string) => res.redirect(`${frontendBase}/login?google_error=${code}`);

    if (!isGoogleConfigured()) throw googleNotConfigured();
    const { code, state } = req.query as { code?: string; state?: string };
    if (!code || !consumeOAuthState(state)) {
      return fail("invalid_state");
    }

    let profile;
    try {
      profile = await exchangeCodeForProfile(code);
    } catch {
      return fail("exchange_failed");
    }
    if (!profile.emailVerified) {
      return fail("unverified_email");
    }

    let isNewUser = false;
    let user = await prisma.user.findUnique({
      where: { googleSub: profile.sub },
      select: { ...safeUserSelect, suspendedUntil: true, tokenVersion: true, lastActiveAt: true },
    });

    if (!user) {
      const byEmail = await prisma.user.findFirst({
        where: { email: normalizeEmail(profile.email) },
        select: { ...safeUserSelect, suspendedUntil: true },
      });
      if (byEmail) {
        if (byEmail.status === "deleted") {
          return fail("account_deleted");
        }
        if (isEffectivelySuspended(byEmail.status, byEmail.suspendedUntil)) {
          return fail("account_suspended");
        }
        // Link hijack guard: when the stored email was never verified, the
        // pre-link password may predate proof of ownership, so replace it
        // with an unusable random hash (same construction as new accounts).
        // An already-verified address keeps its password untouched.
        // Rotation (when the helper says so) also bumps the token version in
        // the same write, killing password-era sessions at the link moment.
        const rotates = shouldRotatePasswordOnGoogleLink(byEmail.emailVerifiedAt);
        user = await prisma.user.update({
          where: { id: byEmail.id },
          data: {
            googleSub: profile.sub,
            emailVerifiedAt: byEmail.emailVerifiedAt ?? new Date(),
            ...(!byEmail.emailVerifiedAt
              ? { verificationTokenHash: null, verificationTokenExpiresAt: null }
              : {}),
            ...(rotates
              ? {
                  passwordHash: await bcrypt.hash(randomBytes(32).toString("hex"), BCRYPT_SALT_ROUNDS),
                  passwordResetTokenHash: null,
                  passwordResetTokenExpiresAt: null,
                  tokenVersion: { increment: 1 },
                }
              : {}),
          },
          select: { ...safeUserSelect, suspendedUntil: true, tokenVersion: true, lastActiveAt: true },
        });
        if (rotates) invalidateAccountState(byEmail.id);
      } else {
        isNewUser = true;
        const passwordHash = await bcrypt.hash(randomBytes(32).toString("hex"), BCRYPT_SALT_ROUNDS);
        const created = await prisma.user.create({
          data: {
            email: normalizeEmail(profile.email),
            passwordHash,
            fullName: profile.fullName?.trim().slice(0, FULL_NAME_MAX_LENGTH) || null,
            googleSub: profile.sub,
            emailVerifiedAt: new Date(),
            lastActiveAt: new Date(),
          },
          select: { ...safeUserSelect, suspendedUntil: true, tokenVersion: true, lastActiveAt: true },
        });
        const studentFreeRole = await prisma.role.findUnique({ where: { name: "student_free" } });
        if (studentFreeRole) {
          await prisma.userRole.create({ data: { userId: created.id, roleId: studentFreeRole.id } });
        }
        user = created;
      }
    }

    if (user.status === "deleted") {
      return fail("account_deleted");
    }
    if (isEffectivelySuspended(user.status, user.suspendedUntil)) {
      return fail("account_suspended");
    }

    const deviceLabel = parseDeviceLabel(req.headers?.["user-agent"]);
    const admin = isNewUser ? false : await isAdminUser(user.id);

    if (!admin && !isNewUser) {
      const conflict = getActiveDeviceConflict(user.id, null, user.lastActiveAt);
      if (conflict) {
        const hasActiveStudySession = await hasRecentInProgressStudySession(user.id);
        const switchesUsedToday = getRecentTakeoverCount(user.id);
        const takeoverToken = signGoogleTakeoverToken(user.id);
        const params = new URLSearchParams({
          googleTakeover: takeoverToken,
          device: conflict.deviceLabel,
          lastActive: conflict.lastActiveAt,
          activeStudy: hasActiveStudySession ? "1" : "0",
          switchesUsed: String(switchesUsedToday),
        });
        return res.redirect(`${frontendBase}/login?${params.toString()}`);
      }
    }

    let tokenVersionToSign = user.tokenVersion;
    if (!admin) {
      if (!isNewUser) {
        const shouldRotate = user.lastActiveAt !== null;
        const updated = await prisma.user.update({
          where: { id: user.id },
          data: {
            ...(shouldRotate ? { tokenVersion: { increment: 1 } } : {}),
            lastActiveAt: new Date(),
          },
          select: { tokenVersion: true },
        });
        tokenVersionToSign = updated.tokenVersion;
        invalidateAccountState(user.id);
      }
      registerActiveDevice(user.id, { deviceId: null, deviceLabel });
    }

    const accessToken = signAccessToken({ userId: user.id, tokenVersion: tokenVersionToSign });
    return res.redirect(frontendLoginRedirect(accessToken));
  } catch (err) {
    next(err);
  }
});

const googleConfirmTakeoverSchema = z.object({
  takeoverToken: z.string().min(1),
  deviceId: z.string().min(4).max(128).optional(),
});

async function confirmGoogleTakeover(req: Request, res: Response, next: NextFunction) {
  try {
    const { takeoverToken, deviceId } = req.body as z.infer<typeof googleConfirmTakeoverSchema>;
    let userId: string;
    try {
      ({ userId } = verifyGoogleTakeoverToken(takeoverToken));
    } catch {
      throw new ApiError(401, "INVALID_OR_EXPIRED_TOKEN", "The takeover token is invalid or has expired.");
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { ...safeUserSelect, suspendedUntil: true, tokenVersion: true },
    });
    if (!user || user.status === "deleted") {
      throw new ApiError(401, "INVALID_OR_EXPIRED_TOKEN", "The takeover token is invalid or has expired.");
    }
    if (isEffectivelySuspended(user.status, user.suspendedUntil)) {
      throw new ApiError(403, "ACCOUNT_SUSPENDED", "This account is suspended.", {
        suspendedUntil: user.suspendedUntil ? user.suspendedUntil.toISOString() : null,
      });
    }

    const deviceLabel = parseDeviceLabel(req.headers?.["user-agent"]);
    const admin = await isAdminUser(user.id);

    if (admin) {
      const accessToken = signAccessToken({ userId: user.id, tokenVersion: user.tokenVersion });
      res.status(200).json({
        accessToken,
        user: toUserResponse(user),
        takeoverWarning: false,
        switchesUsedToday: 0,
        maxSwitchesPerDay: MAX_DAILY_TAKEOVERS,
      });
      return;
    }

    const takeoverCheck = checkAndRecordTakeover(user.id);
    if (!takeoverCheck.allowed) {
      await notifyAdminsOfSuspiciousTakeovers(user, takeoverCheck.usedToday);
      throw new ApiError(
        429,
        "TOO_MANY_DEVICE_SWITCHES",
        "Trop de changements d'appareil en 24h. Réessayez plus tard ou déconnectez l'autre appareil.",
        {
          nextAllowedAt: takeoverCheck.nextAllowedAt,
          maxSwitchesPerDay: MAX_DAILY_TAKEOVERS,
        }
      );
    }

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        tokenVersion: { increment: 1 },
        lastActiveAt: new Date(),
      },
      select: { tokenVersion: true },
    });
    invalidateAccountState(user.id);
    registerActiveDevice(user.id, { deviceId, deviceLabel });

    const accessToken = signAccessToken({ userId: user.id, tokenVersion: updated.tokenVersion });
    res.status(200).json({
      accessToken,
      user: toUserResponse(user),
      takeoverWarning: takeoverCheck.warning,
      switchesUsedToday: takeoverCheck.usedToday,
      maxSwitchesPerDay: MAX_DAILY_TAKEOVERS,
    });
  } catch (err) {
    next(err);
  }
}

router.post(
  "/google/confirm-takeover",
  limitLogins,
  validateBody(googleConfirmTakeoverSchema),
  confirmGoogleTakeover
);

export {
  confirmGoogleTakeover,
  forgotPasswordSchema,
  googleConfirmTakeoverSchema,
  login,
  loginSchema,
  logout,
  register,
  registerSchema,
  resendVerification,
  updateUnverifiedEmail,
  updateUnverifiedEmailSchema,
  verifyCode,
  verifyCodeSchema,
};
export default router;
