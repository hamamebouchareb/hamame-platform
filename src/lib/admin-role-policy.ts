import type { Prisma } from "@prisma/client";
import { ApiError } from "./errors";

export type UserMutation =
  | "verify-email" | "suspend" | "reactivate" | "qcm-block" | "qcm-unblock"
  | "limits" | "badge" | "restrict" | "revoke-grants"
  | { type: "grant" | "revoke"; roleName: string };

export function isAdminRole(name: string): boolean {
  return name === "admin" || name === "super_admin";
}

// Pure hierarchy policy. Route-specific self-action guards still apply.
export function canManageUser(
  actorRoles: readonly string[],
  targetRoles: readonly string[],
  action: UserMutation
): boolean {
  if (targetRoles.includes("super_admin") &&
      (action === "suspend" || action === "qcm-block" || action === "restrict")) {
    return false;
  }
  if (actorRoles.includes("super_admin")) return true;
  if (targetRoles.some(isAdminRole)) return false;
  if (typeof action === "object" && isAdminRole(action.roleName)) return false;
  if (actorRoles.includes("admin")) return true;
  return action === "restrict" && actorRoles.includes("moderator") && !targetRoles.includes("moderator");
}

// All managed role writes take these same locks. Read roles *after* locking,
// not from the auth cache, and keep the mutation in this transaction so neither
// a concurrent promotion nor a demotion can interleave with the decision.
export async function lockAndAuthorizeUserMutation(
  tx: Prisma.TransactionClient,
  actorId: string,
  targetId: string,
  action: UserMutation
) {
  const users = await tx.$queryRaw<{ id: string; status: string }[]>`
    SELECT id, status FROM users
    WHERE id IN (${actorId}::uuid, ${targetId}::uuid)
    ORDER BY id FOR UPDATE`;
  const target = users.find((user) => user.id === targetId.toLowerCase());
  if (!target) {
    throw new ApiError(404, "USER_NOT_FOUND", "No user exists with this id.");
  }
  const rows = await tx.userRole.findMany({
    where: { userId: { in: [actorId, targetId] } },
    select: { userId: true, role: { select: { name: true } } },
  });
  const rolesOf = (id: string) => rows.filter((row) => row.userId === id).map((row) => row.role.name);
  if (!canManageUser(rolesOf(actorId.toLowerCase()), rolesOf(target.id), action)) {
    throw new ApiError(403, "FORBIDDEN", "You cannot perform this action on this account.");
  }
  return target;
}
