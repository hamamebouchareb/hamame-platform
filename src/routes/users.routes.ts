import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { invalidateAccountState, requireAuth } from "../middleware/auth";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { uuidParam } from "../lib/common-schemas";
import { profilePhotoUrlSchema } from "../lib/avatar";
import { normalizePhone, phoneLookupCandidates } from "../lib/normalize-phone";
import { fullNameSchema, phoneSchema } from "../lib/profile-limits";
import { ensureUserReferralCode } from "../lib/pack-pricing";
import { buildProgressSummary } from "./progress.routes";
import { collectById } from "../jobs/batches";

// docs/hamame_api_contract.md — "Auth & Account" section (profile-related endpoints).
const router = Router();

router.use(requireAuth);

// Safe profile fields only — never include passwordHash.
const safeUserSelect = {
  id: true,
  email: true,
  phone: true,
  fullName: true,
  facultyId: true,
  yearId: true,
  university: true,
  universityId: true,
  wilaya: true,
  profilePhotoUrl: true,
  uiLanguage: true,
  theme: true,
  status: true,
  emailVerifiedAt: true,
  phoneVerifiedAt: true,
  referralCode: true,
  referredById: true,
  createdAt: true,
} as const;

// GET /api/users/me — current profile plus role names (for frontend role-aware UI).
async function getCurrentProfile(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        ...safeUserSelect,
        userRoles: {
          select: { role: { select: { name: true } } },
        },
      },
    });

    if (!user) {
      throw new ApiError(404, "USER_NOT_FOUND", "User not found.");
    }

    const referralCode = user.referralCode ?? (await ensureUserReferralCode(prisma, userId));
    const { userRoles, ...profile } = user;
    res.status(200).json({
      ...profile,
      referralCode,
      roles: userRoles.map((ur) => ur.role.name),
    });
  } catch (err) {
    next(err);
  }
}

router.get("/me", getCurrentProfile);

// GET /api/users/search — find users to befriend (Phase 4 friends search UI).
//
// Enumeration-resistant by design: no username column exists, so the approved
// "username-style" lookup maps to (a) EXACT email match (unique → at most one
// row; the caller must already know the address) or (b) fullName PREFIX match
// (startsWith, case-insensitive) with a 3-character minimum and a 10-row cap.
// Free-text substring search is deliberately NOT offered. router-level
// requireAuth applies; self and soft-deleted accounts are excluded. Returns id
// + fullName only — the same PII discipline as the friends lists. If a real
// handle column is ever added, extend this endpoint rather than loosening
// these rules.
const searchUsersQuerySchema = z.object({
  q: z.string().trim().min(3).max(120),
});

async function searchUsers(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { q } = req.query as unknown as z.infer<typeof searchUsersQuerySchema>;

    const users = await prisma.user.findMany({
      where: {
        id: { not: userId },
        status: { not: "deleted" },
        OR: [{ email: q }, { fullName: { startsWith: q, mode: "insensitive" } }],
      },
      select: { id: true, fullName: true, profilePhotoUrl: true },
      take: 10,
    });

    // Server-derived relationship per row. WHY: the caller's locally loaded
    // friend/request lists go stale the instant the OTHER person acts — they
    // can accept your request while your chip still reads "pending" (that
    // stale chip was a reported bug). Deriving here makes every fresh search
    // the database's truth. One extra ≤10-row query, both directions.
    // friends.routes.ts guarantees a single row per pair (never a duplicate
    // opposite-direction row); defensively, an accepted row would still win
    // over a leftover pending if the invariant were ever violated.
    const relationships = new Map<string, string>();
    if (users.length > 0) {
      const rows = await prisma.friendship.findMany({
        where: {
          OR: [
            { userIdA: userId, userIdB: { in: users.map((user) => user.id) } },
            { userIdB: userId, userIdA: { in: users.map((user) => user.id) } },
          ],
        },
        select: { userIdA: true, userIdB: true, status: true },
      });
      for (const row of rows) {
        const other = row.userIdA === userId ? row.userIdB : row.userIdA;
        const relationship =
          row.status === "accepted" ? "friend" : row.userIdA === userId ? "pending_sent" : "pending_received";
        if (!relationships.has(other) || relationship === "friend") {
          relationships.set(other, relationship);
        }
      }
    }

    res.status(200).json({
      users: users.map((user) => ({
        id: user.id,
        fullName: user.fullName,
        profilePhotoUrl: user.profilePhotoUrl,
        relationship: relationships.get(user.id) ?? "none",
      })),
    });
  } catch (err) {
    next(err);
  }
}

router.get("/search", validateQuery(searchUsersQuerySchema), searchUsers);

// GET /api/users/:id/profile — a friend's public profile with their progress.
//
// Gate ORDER matters and is deliberate: the user row is looked up FIRST, so
// an unknown or soft-deleted account 404s (USER_NOT_FOUND) and the
// NOT_FRIENDS verdict never attaches to a phantom id. Only an account that
// actually exists can produce 403 — "this profile is visible to friends
// only" asserts the account is real, which the sanctioned /users/search
// discovery surface also reveals. Friend gate: accepted friendship row in
// either direction (A=sender / B=receiver convention — friends.routes.ts);
// the caller's own id is always allowed so the page can render self too.
// PII discipline: no email, no phone, no status — the same public fields as
// the friends lists, plus faculty/year/wilaya/photo labels.
//
// The progress block REUSES buildProgressSummary() from progress.routes.ts
// verbatim (the one-accuracy-surface invariant — see the note there): it is
// the identical payload GET /api/progress/me would return for that user, NOT
// a re-implementation. Sequential awaits throughout per the pooler
// concurrency discipline.
async function getFriendProfile(req: Request, res: Response, next: NextFunction) {
  try {
    const me = req.auth!.userId;
    const { id } = req.params as unknown as { id: string };

    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        fullName: true,
        facultyId: true,
        yearId: true,
        wilaya: true,
        profilePhotoUrl: true,
        createdAt: true,
        status: true,
      },
    });
    if (!user || user.status === "deleted") {
      throw new ApiError(404, "USER_NOT_FOUND", "User not found.");
    }

    if (id !== me) {
      const friendship = await prisma.friendship.findFirst({
        where: {
          status: "accepted",
          OR: [
            { userIdA: me, userIdB: id },
            { userIdA: id, userIdB: me },
          ],
        },
        select: { userIdA: true },
      });
      if (!friendship) {
        throw new ApiError(403, "NOT_FRIENDS", "This profile is visible to friends only.");
      }
    }

    const { status: _status, ...safeUser } = user;

    const facultyName = user.facultyId
      ? (await prisma.faculty.findUnique({ where: { id: user.facultyId }, select: { name: true } }))?.name ?? null
      : null;

    const yearLabel = user.yearId
      ? (await prisma.year.findUnique({ where: { id: user.yearId }, select: { label: true } }))?.label ?? null
      : null;

    const progress = await buildProgressSummary(id);

    res.status(200).json({
      user: {
        ...safeUser,
        facultyName,
        yearLabel,
      },
      progress,
    });
  } catch (err) {
    next(err);
  }
}

router.get("/:id/profile", validateParams(uuidParam("id")), getFriendProfile);

// PUT /api/users/me — FR-4: full_name, phone, faculty, year, university, wilaya, photo.
//
// universityId is what drives FR-10a content visibility (src/lib/university-scope.ts), so
// it is validated against the universities table rather than trusted: an unknown id must
// not be persisted, or the user would silently resolve to a scope that matches nothing.
// Passing null explicitly clears it, returning the user to global-content-only.
//
// phone was missing from this schema since the endpoint was written, which silently
// stripped any phone the client sent (validateBody drops unknown keys) — profile
// editing could never add or modify a phone number. It shares the register schema
// (normalized, so login by phone finds it) plus `nullable` so an explicit null
// clears it like the other profile fields.
export const updateProfileSchema = z.object({
  fullName: fullNameSchema.nullable().optional(),
  phone: phoneSchema.nullable().optional(),
  facultyId: z.string().uuid().nullable().optional(),
  yearId: z.string().uuid().nullable().optional(),
  university: z.string().trim().min(1).max(120).nullable().optional(),
  universityId: z.string().uuid().nullable().optional(),
  wilaya: z.string().trim().min(1).max(80).nullable().optional(),
  profilePhotoUrl: profilePhotoUrlSchema,
});

async function updateCurrentProfile(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const body = req.body as z.infer<typeof updateProfileSchema>;

    // Phone: User.phone is @unique, so a conflicting number must fail as a
    // 409 PHONE_IN_USE rather than a raw 500 from the unique-violation race.
    // Verification binds to the NUMBER, not the account: changing (or
    // clearing) the phone resets phoneVerifiedAt, while re-sending the
    // identical value leaves verification untouched.
    let phoneFields:
      | {
          phone: string | null;
          phoneVerifiedAt: Date | null;
          verificationTokenHash?: null;
          verificationTokenExpiresAt?: null;
        }
      | undefined;
    if (body.phone !== undefined) {
      if (body.phone === null) {
        phoneFields = {
          phone: null,
          phoneVerifiedAt: null,
          verificationTokenHash: null,
          verificationTokenExpiresAt: null,
        };
      } else {
        const current = await prisma.user.findUnique({
          where: { id: userId },
          select: { phone: true },
        });
        if (current === null) {
          throw new ApiError(404, "USER_NOT_FOUND", "User not found.");
        }
        // Compared normalized: re-sending a number stored in an older format is
        // not a change and must not drop its verification.
        if (current.phone === null || normalizePhone(current.phone) !== body.phone) {
          // Sequential lookups, not Promise.all, per the session pooler's
          // concurrency limit. Soft-deleted rows only block reuse while they
          // still belong to a live account.
          const clash = await prisma.user.findFirst({
            where: { phone: { in: phoneLookupCandidates(body.phone) }, id: { not: userId }, status: { not: "deleted" } },
            select: { id: true },
          });
          if (clash) {
            throw new ApiError(409, "PHONE_IN_USE", "Another account already uses this phone number.");
          }
          phoneFields = {
            phone: body.phone,
            phoneVerifiedAt: null,
            verificationTokenHash: null,
            verificationTokenExpiresAt: null,
          };
        }
      }
    }

    // Each referenced row is checked sequentially rather than with Promise.all, per the
    // session pooler's concurrency limit.
    if (body.facultyId) {
      const faculty = await prisma.faculty.findUnique({ where: { id: body.facultyId }, select: { id: true } });
      if (!faculty) {
        throw new ApiError(404, "FACULTY_NOT_FOUND", "No faculty exists with this id.");
      }
    }

    if (body.yearId) {
      const year = await prisma.year.findUnique({ where: { id: body.yearId }, select: { facultyId: true } });
      if (!year) {
        throw new ApiError(404, "YEAR_NOT_FOUND", "No year exists with this id.");
      }
      // A year belongs to exactly one faculty, so an inconsistent pair would leave the
      // profile describing a curriculum position that doesn't exist.
      const effectiveFacultyId =
        body.facultyId ??
        (await prisma.user.findUnique({ where: { id: userId }, select: { facultyId: true } }))?.facultyId;
      if (effectiveFacultyId && year.facultyId !== effectiveFacultyId) {
        throw new ApiError(400, "YEAR_FACULTY_MISMATCH", "This year does not belong to the selected faculty.");
      }
    }

    if (body.universityId) {
      const university = await prisma.university.findUnique({
        where: { id: body.universityId },
        select: { id: true },
      });
      if (!university) {
        throw new ApiError(404, "UNIVERSITY_NOT_FOUND", "No university exists with this id.");
      }
    }

    let user;
    try {
      user = await prisma.user.update({
        where: { id: userId },
        // Only keys actually present in the body are written, so omitting a field leaves it
        // untouched while an explicit null on universityId clears it.
        data: {
          ...(body.fullName !== undefined ? { fullName: body.fullName } : {}),
          ...(body.facultyId !== undefined ? { facultyId: body.facultyId } : {}),
          ...(body.yearId !== undefined ? { yearId: body.yearId } : {}),
          ...(body.university !== undefined ? { university: body.university } : {}),
          ...(body.universityId !== undefined ? { universityId: body.universityId } : {}),
          ...(body.wilaya !== undefined ? { wilaya: body.wilaya } : {}),
          ...(body.profilePhotoUrl !== undefined ? { profilePhotoUrl: body.profilePhotoUrl } : {}),
          ...(phoneFields ?? {}),
        },
        select: safeUserSelect,
      });
    } catch (err) {
      // Race backstop: the pre-check above (findFirst) cannot fully serialize
      // the write — a phone claimed between the check and this update must
      // still surface as 409 PHONE_IN_USE, not the errorHandler's raw 500.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new ApiError(409, "PHONE_IN_USE", "Another account already uses this phone number.");
      }
      throw err;
    }

    res.status(200).json(user);
  } catch (err) {
    next(err);
  }
}

router.put("/me", validateBody(updateProfileSchema), updateCurrentProfile);

// PUT /api/users/me/preferences — FR-5, FR-6: language, theme, notification prefs.
const updatePreferencesSchema = z.object({
  uiLanguage: z.enum(["fr", "en"]).optional(),
  theme: z.enum(["light", "dark", "system"]).optional(),
  notificationPreferences: z
    .array(
      z.object({
        category: z.enum(["revision", "subscription", "content_update", "moderation", "social"]),
        channel: z.enum(["in_app", "email", "push"]),
        enabled: z.boolean(),
      })
    )
    .optional(),
});

// Real persistence (was a 501 stub): uiLanguage/theme write straight onto the
// User row (columns already existed); notificationPreferences entries upsert
// into NotificationPreference (composite PK [userId, category, channel] —
// untouched by /api/push/preferences, which owns the separate PushPreference
// table, so the two preference centers cannot clobber each other). Partial
// update: only keys actually present in the body are written. Response echoes
// the full canonical state, not just what was sent.
async function updateCurrentPreferences(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const body = req.body as z.infer<typeof updatePreferencesSchema>;

    // Sequential awaits (pooler guidance: no large Promise.all).
    if (body.uiLanguage !== undefined || body.theme !== undefined) {
      await prisma.user.update({
        where: { id: userId },
        data: {
          ...(body.uiLanguage !== undefined ? { uiLanguage: body.uiLanguage } : {}),
          ...(body.theme !== undefined ? { theme: body.theme } : {}),
        },
      });
    }

    if (body.notificationPreferences?.length) {
      // Last duplicate wins, matching the previous sequential upserts. PostgreSQL
      // cannot update the same conflict row twice in one INSERT ... ON CONFLICT.
      const entries = [
        ...new Map(body.notificationPreferences.map((entry) => [`${entry.category}:${entry.channel}`, entry])).values(),
      ];
      await prisma.$executeRaw`
        INSERT INTO notification_preferences (user_id, category, channel, enabled)
        VALUES ${Prisma.join(
          entries.map(
            (entry) => Prisma.sql`(${userId}::uuid, ${entry.category}, ${entry.channel}, ${entry.enabled})`
          )
        )}
        ON CONFLICT (user_id, category, channel) DO UPDATE SET enabled = EXCLUDED.enabled`;
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { uiLanguage: true, theme: true },
    });
    const notificationPreferences = await prisma.notificationPreference.findMany({
      where: { userId },
      select: { category: true, channel: true, enabled: true },
      orderBy: [{ category: "asc" }, { channel: "asc" }],
    });

    res.status(200).json({
      preferences: {
        uiLanguage: user!.uiLanguage,
        theme: user!.theme,
        notificationPreferences,
      },
    });
  } catch (err) {
    next(err);
  }
}

router.put("/me/preferences", validateBody(updatePreferencesSchema), updateCurrentPreferences);

// GET /api/users/me/export — FR-8 / NFR-5: Law 18-07 data portability compliance (same
// legal category as the account-deletion endpoint below).
//
// Read-only snapshot of everything the requesting user owns, returned as a downloadable
// JSON attachment (Content-Disposition) so the data can be taken elsewhere. Deliberately
// no :id param — a user can only export their own data (req.auth.userId). All queries
// are read-only and scoped to the caller's id. NOTE: deliberately executed SEQUENTIALLY
// (one await at a time, no Promise.all) — this endpoint is not a hot path (a user
// exports rarely), and firing all queries concurrently trips the Supabase session
// pooler's connection limit (reproduced as intermittent P1001). Serial execution trades
// a little latency for reliability. The profile uses safeUserSelect (no passwordHash /
// no reset/verification token hashes).
async function exportCurrentUserData(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;

    const profile = await prisma.user.findUnique({ where: { id: userId }, select: safeUserSelect });

    // Exports must stay complete. Keyset batches cap each query's result size;
    // an id tie-breaker keeps equal timestamps on a stable cursor.
    const studySessions = await collectById(
      (page) =>
        prisma.studySession.findMany({
          ...page,
          where: { userId },
          include: { sessionQuestions: { include: { attempts: true } } },
          orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        }),
      50
    );

    const notes = await collectById((page) =>
      prisma.note.findMany({ ...page, where: { userId }, orderBy: [{ createdAt: "desc" }, { id: "asc" }] })
    );

    const progress = await collectById((page) =>
      prisma.progress.findMany({ ...page, where: { userId }, orderBy: [{ lastStudiedAt: "desc" }, { id: "asc" }] })
    );

    const streak = await prisma.streak.findUnique({ where: { userId } });

    const subscriptions = await collectById((page) =>
      prisma.subscription.findMany({
        ...page,
        where: { userId },
        include: { payments: true },
        orderBy: [{ startedAt: "desc" }, { id: "asc" }],
      })
    );

    // Authored content: only identity/status fields + title (via lesson relation) —
    // deliberately no reviewer-only fields (reviewedBy/reviewedAt/reviewComment).
    const authoredLessonVersions = await collectById((page) =>
      prisma.lessonVersion.findMany({
        ...page,
        where: { authoredBy: userId },
        select: {
          id: true,
          lesson: { select: { title: true } },
          status: true,
          createdAt: true,
        },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      })
    );

    // Same shape as lesson versions: identity + status fields. Questions have no title,
    // so type/source stand in as the identifying label.
    const authoredQuestions = await collectById((page) =>
      prisma.question.findMany({
        ...page,
        where: { authoredBy: userId },
        select: { id: true, type: true, source: true, status: true, createdAt: true },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      })
    );

    const reports = await collectById((page) =>
      prisma.report.findMany({
        ...page,
        where: { reporterUserId: userId },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      })
    );

    const notificationPreferences = await prisma.notificationPreference.findMany({ where: { userId } });

    if (!profile) {
      throw new ApiError(404, "USER_NOT_FOUND", "User not found.");
    }

    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="hamame-data-export-${userId}.json"`);
    res.status(200).json({
      exportedAt: new Date().toISOString(),
      profile,
      studySessions,
      notes,
      progress,
      streak,
      subscriptions,
      authoredContent: {
        lessonVersions: authoredLessonVersions,
        questions: authoredQuestions,
      },
      reports,
      notificationPreferences,
    });
  } catch (err) {
    next(err);
  }
}

router.get("/me/export", exportCurrentUserData);

// DELETE /api/users/me — FR-8 / NFR-5, per docs/hamame-user-deletion-policy.md Part 1.
//
// This is a SOFT delete, not `DELETE FROM users`: the row and its id stay intact (so
// every FK referencing it — subscriptions, payments, authored content, moderation
// reports — stays valid), status flips to 'deleted', and PII fields are scrubbed to
// anonymized placeholders. email/phone placeholders embed the user's id to satisfy
// their @unique constraints across multiple deleted accounts.
async function deleteCurrentUser(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;

    const anonymizedUser = await prisma.user.update({
      where: { id: userId },
      data: {
        status: "deleted",
        email: `deleted-${userId}@hamame.invalid`,
        phone: `deleted-${userId}`,
        fullName: "Deleted User",
        profilePhotoUrl: null,
        // Invalidates the password outright — no real hash could ever match this.
        passwordHash: crypto.randomBytes(32).toString("hex"),
        googleSub: null,
        telegramChatId: null,
        telegramLinkCode: null,
        telegramLinkExpiresAt: null,
        passwordResetTokenHash: null,
        passwordResetTokenExpiresAt: null,
        verificationTokenHash: null,
        verificationTokenExpiresAt: null,
        tokenVersion: { increment: 1 },
      },
      select: { id: true, status: true },
    });

    // The token just used is now a deleted account's — drop the cached state
    // so any in-flight retry 401s immediately instead of lingering as authed.
    invalidateAccountState(userId);

    res.status(200).json({ id: anonymizedUser.id, status: anonymizedUser.status });
  } catch (err) {
    next(err);
  }
}

router.delete("/me", deleteCurrentUser);

export default router;
