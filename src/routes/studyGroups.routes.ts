import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { paginationQuery, uuidParam } from "../lib/common-schemas";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { requireAuth } from "../middleware/auth";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { collectById, pageCollector } from "../jobs/batches";
import { createNotificationBestEffort } from "./notifications.routes";

// ---------------------------------------------------------------------------
// /api/groups — study groups (medspark.online-parity: GroupSpace, Hamame
// shape). Faculty/year-scoped cohorts; FR-10a university layering applies
// through the SHARED university-scope lib (never hand-rolled, never wrapped
// in `if (view)…`). Chat/announcements/attachments are polling+CRUD; no
// realtime transport (zero-new-dependency precedent).
// ---------------------------------------------------------------------------
const router = Router();
router.use(requireAuth);

const VISIBLE_ROLLOUT = ["beta", "live"] as const;

const collectGroupUsers = pageCollector(({ groupId, userId }: { groupId: string; userId: string }) => ({
  groupId_userId: { groupId, userId },
}));

const createGroupBody = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).nullable().optional(),
  facultyId: z.string().uuid(),
  yearId: z.string().uuid(),
  joinPolicy: z.enum(["open", "request"]).default("open"),
});

const messageBody = z.object({
  body: z.string().min(1).max(2000),
});

const announcementBody = z.object({
  title: z.string().min(1).max(120),
  body: z.string().min(1).max(5000),
});

const attachmentBody = z.object({
  title: z.string().min(1).max(200),
  url: z.string().url().max(2000).regex(/^https?:\/\//i, "Attachment URL must use http or https."),
});

const listGroupsQuery = paginationQuery.extend({
  facultyId: z.string().uuid().optional(),
  yearId: z.string().uuid().optional(),
  mine: z.enum(["true", "false"]).optional(),
  q: z.string().trim().max(100).optional(),
});

const messagesQuery = paginationQuery.extend({
  after: z.string().datetime().optional(),
});

const decideBody = z.object({
  action: z.enum(["approve", "reject"]),
});

export function serializeGroup(
  group: {
    id: string;
    name: string;
    description: string | null;
    facultyId: string;
    yearId: string;
    universityId: string | null;
    joinPolicy: string;
    createdAt: Date;
    faculty: { id: string; name: string };
    year: { id: string; label: string };
    _count?: { members: number };
  },
  myRole: string | null,
  hasPendingRequest = false
) {
  return {
    id: group.id,
    name: group.name,
    description: group.description,
    faculty: { id: group.faculty.id, name: group.faculty.name },
    year: { id: group.year.id, label: group.year.label },
    joinPolicy: group.joinPolicy,
    memberCount: group._count?.members ?? null,
    myRole,
    hasPendingRequest,
    createdAt: group.createdAt,
  };
}

async function getGroupOrNotFound(groupId: string, viewerUserId: string) {
  const where = {
    id: groupId,
    faculty: { rolloutStatus: { in: [...VISIBLE_ROLLOUT] } },
  };
  const group = await prisma.studyGroup.findFirst({
    where,
    include: {
      faculty: { select: { id: true, name: true } },
      year: { select: { id: true, label: true } },
      members: { where: { userId: viewerUserId }, select: { role: true } },
      joinRequests: { where: { userId: viewerUserId, status: "pending" }, select: { userId: true } },
      _count: { select: { members: true } },
    },
  });
  if (!group) {
    throw new ApiError(404, "GROUP_NOT_FOUND", "This group does not exist or is not visible to you.");
  }
  return group;
}

type GroupWithMembership = NonNullable<Awaited<ReturnType<typeof getGroupOrNotFound>>>;

function requireMembership(group: GroupWithMembership): { role: string } {
  const membership = group.members[0];
  if (!membership) {
    throw new ApiError(403, "NOT_A_MEMBER", "You must be a member of this group to do that.");
  }
  return membership;
}

function requireGroupOwner(group: GroupWithMembership): void {
  const membership = group.members[0];
  if (!membership || membership.role !== "owner") {
    throw new ApiError(403, "NOT_GROUP_OWNER", "Only the group owner can do that.");
  }
}

// POST /api/groups — create a group for the caller's own faculty/year; the
// university scoping comes from the CREATOR's profile (never from the client).
async function createGroup(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const body = req.body as {
      name: string;
      description?: string | null;
      facultyId: string;
      yearId: string;
      joinPolicy: "open" | "request";
    };

    const faculty = await prisma.faculty.findFirst({
      where: { id: body.facultyId, rolloutStatus: { in: [...VISIBLE_ROLLOUT] } },
    });
    if (!faculty) {
      throw new ApiError(400, "FACULTY_NOT_VISIBLE", "The faculty must exist and be beta/live.");
    }
    const year = await prisma.year.findFirst({ where: { id: body.yearId, facultyId: body.facultyId } });
    if (!year) {
      throw new ApiError(400, "YEAR_MISMATCH", "The year must belong to the given faculty.");
    }

    const group = await prisma.$transaction(async (tx) => {
      const created = await tx.studyGroup.create({
        data: {
          name: body.name,
          description: body.description ?? null,
          facultyId: body.facultyId,
          yearId: body.yearId,
          universityId: null,
          joinPolicy: body.joinPolicy,
          createdBy: userId,
        },
      });
      await tx.groupMember.create({
        data: { groupId: created.id, userId, role: "owner" },
      });
      return created;
    });

    const full = await prisma.studyGroup.findUniqueOrThrow({
      where: { id: group.id },
      include: {
        faculty: { select: { id: true, name: true } },
        year: { select: { id: true, label: true } },
        _count: { select: { members: true } },
      },
    });
    res.status(201).json({ group: serializeGroup(full, "owner") });
  } catch (err) {
    next(err);
  }
}

// GET /api/groups — visible list. facultyId/yearId optional filters; mine=true
// restricts to groups the caller belongs to (filters compose with visibility).
async function listGroups(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const { page, limit, facultyId, yearId, mine, q } = req.query as unknown as {
      page: number;
      limit: number;
      facultyId?: string;
      yearId?: string;
      mine?: string;
      q?: string;
    };
    const where = {
      faculty: { rolloutStatus: { in: [...VISIBLE_ROLLOUT] } },
      ...(facultyId ? { facultyId } : {}),
      ...(yearId ? { yearId } : {}),
      ...(mine === "true" ? { members: { some: { userId } } } : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" as const } },
              { description: { contains: q, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };
    const rows = await prisma.studyGroup.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        faculty: { select: { id: true, name: true } },
        year: { select: { id: true, label: true } },
        members: { where: { userId }, select: { role: true } },
        joinRequests: { where: { userId, status: "pending" }, select: { userId: true } },
        _count: { select: { members: true } },
      },
    });
    const total = await prisma.studyGroup.count({ where });
    res.json({
      groups: rows.map((g) => serializeGroup(g, g.members[0]?.role ?? null, g.joinRequests.length > 0)),
      pagination: { page, limit, total },
    });
  } catch (err) {
    next(err);
  }
}

// GET /api/groups/:id
async function getGroup(req: Request, res: Response, next: NextFunction) {
  try {
    const group = await getGroupOrNotFound(req.params.id, req.auth!.userId);
    res.json({
      group: serializeGroup(group, group.members[0]?.role ?? null, group.joinRequests.length > 0),
    });
  } catch (err) {
    next(err);
  }
}

// POST /api/groups/:id/join — 'open' joins directly; 'request' files a
// pending join request (owner decides). Both idempotent on their composite keys.
async function joinGroup(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const group = await getGroupOrNotFound(req.params.id, userId);
    if (group.members[0]) {
      res.status(200).json({ status: "member", role: group.members[0].role });
      return;
    }
    if (group.joinPolicy === "open") {
      await prisma.groupMember.upsert({
        where: { groupId_userId: { groupId: group.id, userId } },
        update: {},
        create: { groupId: group.id, userId, role: "member" },
      });
      res.status(201).json({ status: "joined" });
      return;
    }
    await prisma.groupJoinRequest.upsert({
      where: { groupId_userId: { groupId: group.id, userId } },
      update: { status: "pending" },
      create: { groupId: group.id, userId },
    });

    const requester = await prisma.user.findUnique({ where: { id: userId }, select: { fullName: true } });
    const owners = await collectGroupUsers((page) =>
      prisma.groupMember.findMany({
        ...page,
        where: { groupId: group.id, role: "owner" },
        orderBy: { userId: "asc" },
        select: { groupId: true, userId: true },
      })
    );
    const requesterName = requester?.fullName?.trim() || "Un étudiant";
    if (owners.length) {
      // Best effort, just like the single-recipient notification helper.
      await prisma.notification.createMany({
        data: owners.map((owner) => ({
          userId: owner.userId,
          category: "social",
          title: "Nouvelle demande d'adhésion",
          body: `${requesterName} souhaite rejoindre « ${group.name} ».`,
        })),
      }).catch(() => undefined);
    }

    res.status(202).json({ status: "requested" });
  } catch (err) {
    next(err);
  }
}

// POST /api/groups/:id/leave — owner cannot leave (must delete the group).
async function leaveGroup(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = req.auth!.userId;
    const membership = await prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: req.params.id, userId } },
    });
    if (!membership) {
      throw new ApiError(404, "NOT_A_MEMBER", "You are not a member of this group.");
    }
    if (membership.role === "owner") {
      throw new ApiError(409, "OWNER_MUST_DELETE", "The owner cannot leave; delete the group instead.");
    }
    await prisma.groupMember.delete({ where: { groupId_userId: { groupId: req.params.id, userId } } });
    res.json({ left: true });
  } catch (err) {
    next(err);
  }
}

// DELETE /api/groups/:id — owner only; hard delete (cascades all children).
async function deleteGroup(req: Request, res: Response, next: NextFunction) {
  try {
    const group = await getGroupOrNotFound(req.params.id, req.auth!.userId);
    requireGroupOwner(group);
    await prisma.studyGroup.delete({ where: { id: group.id } });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
}

async function listMembers(req: Request, res: Response, next: NextFunction) {
  try {
    const group = await getGroupOrNotFound(req.params.id, req.auth!.userId);
    requireMembership(group);
    const members = await collectGroupUsers((page) =>
      prisma.groupMember.findMany({
        ...page,
        where: { groupId: group.id },
        orderBy: [{ joinedAt: "asc" }, { userId: "asc" }],
        include: { user: { select: { id: true, fullName: true, profilePhotoUrl: true } } },
      })
    );
    res.json({
      members: members.map((m) => ({
        userId: m.userId,
        role: m.role,
        joinedAt: m.joinedAt,
        fullName: m.user?.fullName ?? null,
        profilePhotoUrl: m.user?.profilePhotoUrl ?? null,
      })),
    });
  } catch (err) {
    next(err);
  }
}

async function removeMember(req: Request, res: Response, next: NextFunction) {
  try {
    const actorId = req.auth!.userId;
    const { id, memberId } = req.params as unknown as { id: string; memberId: string };
    const group = await getGroupOrNotFound(id, actorId);
    requireGroupOwner(group);
    if (memberId === actorId) {
      throw new ApiError(409, "CANNOT_REMOVE_OWNER", "The group owner cannot be removed.");
    }
    const target = await prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: group.id, userId: memberId } },
    });
    if (!target) {
      throw new ApiError(404, "NOT_A_MEMBER", "This user is not a member of the group.");
    }
    if (target.role === "owner") {
      throw new ApiError(409, "CANNOT_REMOVE_OWNER", "The group owner cannot be removed.");
    }
    await prisma.groupMember.delete({
      where: { groupId_userId: { groupId: group.id, userId: memberId } },
    });
    res.json({ removed: true });
  } catch (err) {
    next(err);
  }
}

async function listJoinRequests(req: Request, res: Response, next: NextFunction) {
  try {
    const group = await getGroupOrNotFound(req.params.id, req.auth!.userId);
    requireGroupOwner(group);
    const requests = await collectGroupUsers((page) =>
      prisma.groupJoinRequest.findMany({
        ...page,
        where: { groupId: group.id, status: "pending" },
        orderBy: [{ requestedAt: "asc" }, { userId: "asc" }],
        include: { user: { select: { id: true, fullName: true } } },
      })
    );
    res.json({
      requests: requests.map((r) => ({
        userId: r.userId,
        fullName: r.user?.fullName ?? null,
        requestedAt: r.requestedAt,
      })),
    });
  } catch (err) {
    next(err);
  }
}

async function decideJoinRequest(req: Request, res: Response, next: NextFunction) {
  try {
    const ownerUserId = req.auth!.userId;
    const { id, requesterId } = req.params as unknown as { id: string; requesterId: string };
    const body = req.body as { action: "approve" | "reject" };
    const group = await getGroupOrNotFound(id, ownerUserId);
    requireGroupOwner(group);
    const request = await prisma.groupJoinRequest.findUnique({
      where: { groupId_userId: { groupId: group.id, userId: requesterId } },
    });
    if (!request || request.status !== "pending") {
      throw new ApiError(404, "REQUEST_NOT_FOUND", "No pending join request from this user.");
    }
    await prisma.$transaction(async (tx) => {
      if (body.action === "approve") {
        await tx.groupMember.upsert({
          where: { groupId_userId: { groupId: group.id, userId: requesterId } },
          update: {},
          create: { groupId: group.id, userId: requesterId, role: "member" },
        });
      }
      await tx.groupJoinRequest.update({
        where: { groupId_userId: { groupId: group.id, userId: requesterId } },
        data: { status: body.action === "approve" ? "approved" : "rejected" },
      });
    });
    void createNotificationBestEffort({
      userId: requesterId,
      category: "social",
      title: body.action === "approve" ? "Demande acceptée" : "Demande refusée",
      body:
        body.action === "approve"
          ? `Votre demande pour rejoindre « ${group.name} » a été acceptée.`
          : `Votre demande pour rejoindre « ${group.name} » a été refusée.`,
    });
    res.json({ status: body.action === "approve" ? "approved" : "rejected" });
  } catch (err) {
    next(err);
  }
}

// Group chat — polling with the same ?after= ISO cursor as DMs (rows created
// after the cursor, ascending, capped at 100; default = last 50 ascending).
const MESSAGE_PAGE_CAP = 100;

function serializeMessage(m: {
  id: string;
  userId: string;
  body: string;
  createdAt: Date;
  user?: { fullName: string | null } | null;
}) {
  return {
    id: m.id,
    userId: m.userId,
    senderName: m.user?.fullName ?? null,
    body: m.body,
    createdAt: m.createdAt,
  };
}

async function listMessages(req: Request, res: Response, next: NextFunction) {
  try {
    const group = await getGroupOrNotFound(req.params.id, req.auth!.userId);
    requireMembership(group);
    const { after } = req.query as unknown as { after?: string };
    if (after) {
      const rows = await prisma.groupMessage.findMany({
        where: { groupId: group.id, createdAt: { gt: new Date(after) } },
        orderBy: { createdAt: "asc" },
        take: MESSAGE_PAGE_CAP,
        include: { user: { select: { id: true, fullName: true } } },
      });
      res.json({ messages: rows.map(serializeMessage) });
      return;
    }
    const rows = await prisma.groupMessage.findMany({
      where: { groupId: group.id },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { user: { select: { id: true, fullName: true } } },
    });
    res.json({ messages: rows.reverse().map(serializeMessage) });
  } catch (err) {
    next(err);
  }
}

async function postMessage(req: Request, res: Response, next: NextFunction) {
  try {
    const group = await getGroupOrNotFound(req.params.id, req.auth!.userId);
    requireMembership(group);
    const { body } = req.body as { body: string };
    const message = await prisma.groupMessage.create({
      data: { groupId: group.id, userId: req.auth!.userId, body },
      include: { user: { select: { id: true, fullName: true } } },
    });
    res.status(201).json({ message: serializeMessage(message) });
  } catch (err) {
    next(err);
  }
}

async function listAnnouncements(req: Request, res: Response, next: NextFunction) {
  try {
    const group = await getGroupOrNotFound(req.params.id, req.auth!.userId);
    requireMembership(group);
    const rows = await collectById((page) =>
      prisma.groupAnnouncement.findMany({
        ...page,
        where: { groupId: group.id },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        include: { author: { select: { fullName: true } } },
      })
    );
    res.json({
      announcements: rows.map((a) => ({
        id: a.id,
        title: a.title,
        body: a.body,
        authorName: a.author?.fullName ?? null,
        createdAt: a.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
}

async function postAnnouncement(req: Request, res: Response, next: NextFunction) {
  try {
    const group = await getGroupOrNotFound(req.params.id, req.auth!.userId);
    requireGroupOwner(group);
    const { title, body } = req.body as { title: string; body: string };
    const row = await prisma.groupAnnouncement.create({
      data: { groupId: group.id, authorId: req.auth!.userId, title, body },
    });
    res.status(201).json({
      announcement: {
        id: row.id,
        title: row.title,
        body: row.body,
        createdAt: row.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
}

async function deleteAnnouncement(req: Request, res: Response, next: NextFunction) {
  try {
    const { id, announcementId } = req.params as unknown as { id: string; announcementId: string };
    const group = await getGroupOrNotFound(id, req.auth!.userId);
    requireGroupOwner(group);
    const announcement = await prisma.groupAnnouncement.findFirst({
      where: { id: announcementId, groupId: group.id },
    });
    if (!announcement) {
      throw new ApiError(404, "ANNOUNCEMENT_NOT_FOUND", "This announcement does not belong to the group.");
    }
    await prisma.groupAnnouncement.delete({ where: { id: announcement.id } });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
}

async function listAttachments(req: Request, res: Response, next: NextFunction) {
  try {
    const group = await getGroupOrNotFound(req.params.id, req.auth!.userId);
    requireMembership(group);
    const rows = await collectById((page) =>
      prisma.groupAttachment.findMany({
        ...page,
        where: { groupId: group.id },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        include: { uploader: { select: { fullName: true } } },
      })
    );
    res.json({
      attachments: rows.map((a) => ({
        id: a.id,
        title: a.title,
        url: a.url,
        uploaderId: a.uploaderId,
        uploadedBy: a.uploader?.fullName ?? null,
        createdAt: a.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
}

async function postAttachment(req: Request, res: Response, next: NextFunction) {
  try {
    const group = await getGroupOrNotFound(req.params.id, req.auth!.userId);
    requireMembership(group);
    const { title, url } = req.body as { title: string; url: string };
    const row = await prisma.groupAttachment.create({
      data: { groupId: group.id, uploaderId: req.auth!.userId, title, url },
    });
    res.status(201).json({ attachment: { id: row.id, title: row.title, url: row.url, createdAt: row.createdAt } });
  } catch (err) {
    next(err);
  }
}

async function deleteAttachment(req: Request, res: Response, next: NextFunction) {
  try {
    const group = await getGroupOrNotFound(req.params.id, req.auth!.userId);
    const membership = requireMembership(group);
    const { attachmentId } = req.params as unknown as { attachmentId: string };
    const attachment = await prisma.groupAttachment.findFirst({
      where: { id: attachmentId, groupId: group.id },
    });
    if (!attachment) {
      throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "This attachment does not belong to the group.");
    }
    const isOwner = membership.role === "owner";
    const isUploader = attachment.uploaderId === req.auth!.userId;
    if (!isOwner && !isUploader) {
      throw new ApiError(403, "NOT_ALLOWED", "Only the owner or the uploader can remove this attachment.");
    }
    await prisma.groupAttachment.delete({ where: { id: attachment.id } });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
}

const idParams = uuidParam("id");
const requesterParams = z.object({ id: z.string().uuid(), requesterId: z.string().uuid() });
const memberParams = z.object({ id: z.string().uuid(), memberId: z.string().uuid() });
const announcementParams = z.object({ id: z.string().uuid(), announcementId: z.string().uuid() });
const attachmentParams = z.object({ id: z.string().uuid(), attachmentId: z.string().uuid() });

router.post("/", validateBody(createGroupBody), createGroup);
router.get("/", validateQuery(listGroupsQuery), listGroups);
router.get("/:id", validateParams(idParams), getGroup);
router.post("/:id/join", validateParams(idParams), joinGroup);
router.post("/:id/leave", validateParams(idParams), leaveGroup);
router.delete("/:id", validateParams(idParams), deleteGroup);
router.get("/:id/members", validateParams(idParams), listMembers);
router.delete("/:id/members/:memberId", validateParams(memberParams), removeMember);
router.get("/:id/requests", validateParams(idParams), listJoinRequests);
router.post(
  "/:id/requests/:requesterId/decide",
  validateParams(requesterParams),
  validateBody(decideBody),
  decideJoinRequest
);
router.get("/:id/messages", validateParams(idParams), validateQuery(messagesQuery), listMessages);
router.post("/:id/messages", validateParams(idParams), validateBody(messageBody), postMessage);
router.get("/:id/announcements", validateParams(idParams), listAnnouncements);
router.post("/:id/announcements", validateParams(idParams), validateBody(announcementBody), postAnnouncement);
router.delete("/:id/announcements/:announcementId", validateParams(announcementParams), deleteAnnouncement);
router.get("/:id/attachments", validateParams(idParams), listAttachments);
router.post("/:id/attachments", validateParams(idParams), validateBody(attachmentBody), postAttachment);
router.delete("/:id/attachments/:attachmentId", validateParams(attachmentParams), deleteAttachment);

export default router;
