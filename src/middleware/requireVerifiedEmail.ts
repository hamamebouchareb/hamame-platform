import { NextFunction, Request, Response } from "express";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";

const ADMIN_EXEMPT_ROLES = new Set(["admin", "super_admin"]);

/**
 * Gates costly or sensitive student actions (AI Tutor generation, Pack Checkout)
 * behind a verified email address. Admins and super_admins are exempt.
 * Always runs after requireAuth.
 */
export async function requireVerifiedEmail(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const userId = req.auth?.userId;
  if (!userId) {
    next(new ApiError(401, "UNAUTHENTICATED", "A Bearer token is required for this endpoint."));
    return;
  }

  const cachedRoles = req.auth?.roles;
  if (cachedRoles && cachedRoles.some((role) => ADMIN_EXEMPT_ROLES.has(role))) {
    next();
    return;
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        email: true,
        emailVerifiedAt: true,
        userRoles: { select: { role: { select: { name: true } } } },
      },
    });

    if (!user) {
      next(new ApiError(401, "UNAUTHENTICATED", "The provided token is invalid or expired."));
      return;
    }

    if (user.userRoles?.some((ur) => ADMIN_EXEMPT_ROLES.has(ur.role.name))) {
      next();
      return;
    }

    if (user.emailVerifiedAt) {
      next();
      return;
    }

    next(
      new ApiError(
        403,
        "EMAIL_NOT_VERIFIED",
        "Please verify your email address to continue.",
        { email: user.email }
      )
    );
  } catch (err) {
    next(err);
  }
}
