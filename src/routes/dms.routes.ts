import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { validateBody, validateParams, validateQuery } from "../middleware/validate";
import { paginationQuery, uuidParam } from "../lib/common-schemas";
import { requireAuth } from "../middleware/auth";
import { limitDirectMessages } from "../middleware/rateLimit";
import { ApiError } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { resolveViewerUniversityId, universityScopeFilter } from "../lib/university-scope";
import { createNotificationBestEffort } from "./notifications.routes";
import { isOnline } from "../lib/presence";
import {
  ATTACHMENT_FILE_KIND,
  ATTACHMENT_IMAGE_KIND,
  MAX_FILE_CHARS,
  validateAttachment,
} from "../lib/dm-attachments";

// Direct messages (DMs) between accepted friends. MedSparkDZ-parity feature —
// their client talks to a Supabase `conversations` table with Realtime
// subscriptions; Hamame's stack has no realtime transport and the zero-new-
// dependency precedent forbids adding one, so this surface is POLLING-based:
// the thread endpoint supports an `after` ISO-datetime cursor for cheap
// incremental polls, and the conversation list carries unread counts derived
// from unread message rows (no denormalized counters to drift).
//
// PAIR CONVENTION (mirrors the Friendship A/B convention in friends.routes.ts):
//   - conversation rows store the user pair SORTED (lexicographically smaller
//     id in userAId), with a unique constraint, so a pair of users has exactly
//     one conversation and (me,them)/(them,me) resolve to the same row.
const router = Router();

router.use(requireAuth);

const MAX_MESSAGE_LENGTH = 2000;

function conversationPair(a: string, b: string): { userAId: string; userBId: string } {
  return a < b ? { userAId: a, userBId: b } : { userAId: b, userBId: a };
}

async function requireAcceptedFriendship(me: string, other: string): Promise<void> {
  const friendship = await prisma.friendship.findFirst({
    where: {
      status: "accepted",
      OR: [
        { userIdA: me, userIdB: other },
        { userIdA: other, userIdB: me },
      ],
    },
    select: { userIdA: true },
  });
  if (!friendship) {
    throw new ApiError(403, "NOT_FRIENDS", "Direct messages are limited to accepted friends.");
  }
}

async function getConversationForMe(me: string, conversationId: string) {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, OR: [{ userAId: me }, { userBId: me }] },
    include: {
      userA: { select: { id: true, fullName: true, status: true } },
      userB: { select: { id: true, fullName: true, status: true } },
    },
  });
  if (!conversation) {
    throw new ApiError(404, "CONVERSATION_NOT_FOUND", "No conversation exists with this id for you.");
  }
  const other = conversation.userAId === me ? conversation.userB : conversation.userA;
  return { conversation, other };
}

// POST /api/dms/conversations — open (or return, idempotently) the conversation
// with another accepted friend. The friend gate keeps DMs inside the existing
// social graph; a non-friend or soft-deleted user surfaces as 404/403.
const openConversationSchema = z.object({ userId: z.string().uuid() });

async function openConversation(req: Request, res: Response, next: NextFunction) {
  try {
    const me = req.auth!.userId;
    const { userId } = req.body as z.infer<typeof openConversationSchema>;

    if (userId === me) {
      throw new ApiError(400, "CANNOT_MESSAGE_SELF", "You cannot open a conversation with yourself.");
    }

    const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, status: true } });
    if (!target || target.status !== "active") {
      throw new ApiError(404, "USER_NOT_FOUND", "No active user exists with this id.");
    }

    await requireAcceptedFriendship(me, userId);

    const pair = conversationPair(me, userId);
    const conversation = await prisma.conversation.upsert({
      where: { userAId_userBId: { userAId: pair.userAId, userBId: pair.userBId } },
      create: pair,
      update: {},
      select: { id: true, userAId: true, userBId: true, createdAt: true },
    });

    res.status(200).json({ conversation });
  } catch (err) {
    next(err);
  }
}

router.post("/conversations", validateBody(openConversationSchema), openConversation);

// GET /api/dms/conversations — my conversations, most recently active first,
// each with the other user's basic info, the latest message preview and the
// count of my unread incoming messages.
async function listConversations(req: Request, res: Response, next: NextFunction) {
  try {
    const me = req.auth!.userId;
    const { page, limit } = req.query as unknown as z.infer<typeof paginationQuery>;

    const conversations = await prisma.conversation.findMany({
      where: { OR: [{ userAId: me }, { userBId: me }] },
      orderBy: { lastMessageAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        userA: { select: { id: true, fullName: true, profilePhotoUrl: true, lastActiveAt: true } },
        userB: { select: { id: true, fullName: true, profilePhotoUrl: true, lastActiveAt: true } },
        messages: { orderBy: { createdAt: "desc" }, take: 1, select: { body: true, senderId: true, createdAt: true } },
      },
    });

    const ids = conversations.map((c) => c.id);
    // groupBy unread counts for this page's conversations only. Sequential
    // await (never Promise.all) per the Supabase pooler limit.
    const unreadRows = ids.length
      ? await prisma.directMessage.groupBy({
          by: ["conversationId"],
          where: { conversationId: { in: ids }, senderId: { not: me }, readAt: null },
          _count: { _all: true },
        })
      : [];
    const unreadByConversation = new Map(unreadRows.map((row) => [row.conversationId, row._count._all]));

    const total = await prisma.conversation.count({ where: { OR: [{ userAId: me }, { userBId: me }] } });

    res.status(200).json({
      conversations: conversations.map((c) => {
        const other = c.userAId === me ? c.userB : c.userA;
        const last = c.messages[0] ?? null;
        return {
          id: c.id,
          otherUser: {
            id: other.id,
            fullName: other.fullName,
            profilePhotoUrl: other.profilePhotoUrl,
            online: isOnline(other.lastActiveAt),
          },
          lastMessage: last ? { body: last.body, fromMe: last.senderId === me, createdAt: last.createdAt } : null,
          unreadCount: unreadByConversation.get(c.id) ?? 0,
          lastMessageAt: c.lastMessageAt,
        };
      }),
      pagination: { page, limit, total },
    });
  } catch (err) {
    next(err);
  }
}

router.get("/conversations", validateQuery(paginationQuery), listConversations);

// GET /api/dms/conversations/:id/messages — thread messages ascending.
// Pagination:
//   - `?after=<ISO datetime>` returns messages created strictly after that
//     cursor (the incremental polling path).
//   - `?before=<ISO datetime>` returns up to `limit` messages created strictly
//     before that cursor (the load-older-messages path), ascending, with
//     `hasMore` indicating whether even older messages exist.
//   - Without `after` or `before`, returns the most recent `limit` messages
//     ascending, with `hasMore`.
// `after` and `before` are mutually exclusive.
// Also returns `otherUserLastReadAt`: the latest `createdAt` among messages
// sent by `me` that the other participant has read (`readAt != null`), so the
// client can update ✓ -> ✓✓ read receipts during `?after=` polling without
// re-fetching old messages.
export const messagesQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).optional().default(50),
    after: z.string().datetime().optional(),
    before: z.string().datetime().optional(),
  })
  .refine((q) => !(q.after && q.before), {
    message: "Cannot specify both 'after' and 'before'.",
  });

export async function listMessages(req: Request, res: Response, next: NextFunction) {
  try {
    const me = req.auth!.userId;
    const { id } = req.params;
    const { limit, after, before } = req.query as unknown as z.infer<typeof messagesQuerySchema>;

    await getConversationForMe(me, id);

    let messages: Array<{
      id: string;
      senderId: string;
      body: string;
      readAt: Date | null;
      createdAt: Date;
    }>;
    let hasMore = false;

    if (after) {
      messages = await prisma.directMessage.findMany({
        where: { conversationId: id, createdAt: { gt: new Date(after) } },
        orderBy: { createdAt: "asc" },
        take: limit,
        select: { id: true, senderId: true, body: true, readAt: true, createdAt: true },
      });
    } else {
      const rows = await prisma.directMessage.findMany({
        where: {
          conversationId: id,
          ...(before ? { createdAt: { lt: new Date(before) } } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: limit + 1,
        select: { id: true, senderId: true, body: true, readAt: true, createdAt: true },
      });
      hasMore = rows.length > limit;
      messages = hasMore ? rows.slice(0, limit) : rows;
      messages.reverse();
    }

    // Sequential lightweight query (never Promise.all around Prisma) to surface
    // live ✓ -> ✓✓ read receipts during incremental polling.
    const latestRead = await prisma.directMessage.findFirst({
      where: { conversationId: id, senderId: me, readAt: { not: null } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    const otherUserLastReadAt =
      latestRead?.createdAt instanceof Date
        ? latestRead.createdAt.toISOString()
        : typeof latestRead?.createdAt === "string"
          ? latestRead.createdAt
          : null;

    res.status(200).json({ messages, hasMore, otherUserLastReadAt });
  } catch (err) {
    next(err);
  }
}

router.get("/conversations/:id/messages", validateParams(uuidParam("id")), validateQuery(messagesQuerySchema), listMessages);

// POST /api/dms/conversations/:id/messages — send a message. Bumps the
// conversation's lastMessageAt in the same transaction as the insert, and
// notifies the recipient best-effort (never fails the send).
const SHARE_PREFIX = "[[hamame]]";

// Attachments ride inside the [[hamame]] body convention (see
// src/lib/dm-attachments.ts for the WHY and the caps). One attachment per
// message; a text note may accompany it.
const attachmentSchema = z.object({
  kind: z.enum([ATTACHMENT_IMAGE_KIND, ATTACHMENT_FILE_KIND]),
  name: z.string().trim().min(1).max(200),
  mime: z.string().trim().min(3).max(120),
  dataUrl: z.string().max(MAX_FILE_CHARS).refine((value) => value.startsWith("data:") && value.includes(";base64,"), {
    message: "An attachment must be a base64 data URL.",
  }),
});

const sendMessageSchema = z
  .object({
    body: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH).optional(),
    questionId: z.string().uuid().optional(),
    resourceId: z.string().uuid().optional(),
    imageUrl: z.string().trim().url().max(500).optional(),
    attachment: attachmentSchema.optional(),
  })
  .refine(
    (value) => Boolean(value.body || value.questionId || value.resourceId || value.imageUrl || value.attachment),
    { message: "A message needs text or something to share." }
  )
  .refine(
    (value) =>
      Boolean(value.questionId || value.resourceId || value.imageUrl || value.attachment) ||
      !value.body?.startsWith(SHARE_PREFIX),
    { message: "Plain-text messages cannot start with the share prefix.", path: ["body"] }
  );

function snippet(raw: string): string {
  return raw.replace(/[{}"\\[\]]/g, " ").replace(/\b(text|type|content|attrs)\s*:/gi, " ").replace(/\s+/g, " ").trim().slice(0, 140);
}

/** Plain text of a question body ({ text } or { blocks: [{ text }] }). */
function richText(doc: unknown): string {
  if (!doc || typeof doc !== "object") return "";
  const record = doc as { text?: unknown; blocks?: Array<{ text?: unknown }> };
  if (Array.isArray(record.blocks)) {
    return record.blocks
      .map((block) => (typeof block?.text === "string" ? block.text : ""))
      .filter(Boolean)
      .join("\n\n")
      .trim();
  }
  return typeof record.text === "string" ? record.text.trim() : snippet(JSON.stringify(doc));
}

async function composeBody(
  input: z.infer<typeof sendMessageSchema>,
  viewerUniversityId: string | null
): Promise<{ stored: string; preview: string }> {
  const note = input.body?.trim();
  if (input.questionId) {
    const question = await prisma.question.findFirst({
      where: {
        id: input.questionId,
        status: "approved",
        unit: { module: { year: { faculty: { rolloutStatus: { in: ["beta", "live"] } } } } },
        AND: [universityScopeFilter(viewerUniversityId)],
      },
      select: {
        id: true,
        unitId: true,
        bodyRichtext: true,
        examYear: true,
        sittingLabel: true,
        options: { orderBy: { orderIndex: "asc" }, select: { bodyText: true } },
        unit: { select: { name: true, module: { select: { name: true } } } },
      },
    });
    if (!question) throw new ApiError(404, "QUESTION_NOT_FOUND", "That question is not available to share.");
    const text = richText(question.bodyRichtext);
    // A readable "screenshot" of the question: the chat renders it as a card
    // without a second fetch. No correctness data ever rides in a share.
    const payload = {
      kind: "question" as const,
      id: question.id,
      unitId: question.unitId,
      title: text.slice(0, 140),
      text: text.slice(0, 900),
      options: question.options.slice(0, 8).map((option) => option.bodyText.slice(0, 200)),
      module: question.unit.module.name,
      unit: question.unit.name,
      sitting: question.sittingLabel ?? (question.examYear !== null ? String(question.examYear) : undefined),
      note: note || undefined,
    };
    return { stored: SHARE_PREFIX + JSON.stringify(payload), preview: payload.title || "Question" };
  }
  if (input.resourceId) {
    const resource = await prisma.resource.findUnique({
      where: { id: input.resourceId },
      select: { id: true, title: true },
    });
    if (!resource) throw new ApiError(404, "RESOURCE_NOT_FOUND", "That resource is not available to share.");
    const payload = { kind: "resource" as const, id: resource.id, title: resource.title, note: note || undefined };
    return { stored: SHARE_PREFIX + JSON.stringify(payload), preview: resource.title };
  }
  if (input.imageUrl) {
    if (!input.imageUrl.startsWith("https://")) {
      throw new ApiError(400, "IMAGE_URL_INVALID", "A shared photo must be an https link.");
    }
    const payload = { kind: "image" as const, url: input.imageUrl, note: note || undefined };
    return { stored: SHARE_PREFIX + JSON.stringify(payload), preview: "Photo" };
  }
  if (input.attachment) {
    if (process.env.ALLOW_DM_BASE64_ATTACHMENTS !== "true") {
      throw new ApiError(
        400,
        "DM_ATTACHMENTS_DISABLED",
        "File and photo uploads in chat are temporarily disabled."
      );
    }
    // Server-side trust boundary for file/image attachments (kind "file") —
    // mirror-imported so the route stays thin. throws on bad type/size.
    const attachment = validateAttachment({
      kind: input.attachment.kind === ATTACHMENT_FILE_KIND ? ATTACHMENT_FILE_KIND : ATTACHMENT_IMAGE_KIND,
      name: input.attachment.name,
      mime: input.attachment.mime,
      dataUrl: input.attachment.dataUrl,
    });
    const payload =
      attachment.kind === ATTACHMENT_FILE_KIND
        ? {
            kind: "file" as const,
            name: attachment.name,
            mime: attachment.mime,
            size: attachment.size,
            url: attachment.dataUrl,
            note: note || undefined,
          }
        : {
            kind: "image" as const,
            url: attachment.dataUrl,
            name: attachment.name,
            note: note || undefined,
          };
    return { stored: SHARE_PREFIX + JSON.stringify(payload), preview: attachment.kind === ATTACHMENT_FILE_KIND ? attachment.name : "Photo" };
  }
  return { stored: note ?? "", preview: note ?? "" };
}

async function sendMessage(req: Request, res: Response, next: NextFunction) {
  try {
    const me = req.auth!.userId;
    const { id } = req.params;
    const input = req.body as z.infer<typeof sendMessageSchema>;

    if (input.attachment && process.env.ALLOW_DM_BASE64_ATTACHMENTS !== "true") {
      throw new ApiError(
        400,
        "DM_ATTACHMENTS_DISABLED",
        "File and photo uploads in chat are temporarily disabled."
      );
    }

    const { conversation, other } = await getConversationForMe(me, id);
    if (other.status !== "active") {
      throw new ApiError(404, "USER_NOT_FOUND", "No active user exists with this id.");
    }
    await requireAcceptedFriendship(me, other.id);

    const viewerUniversityId = await resolveViewerUniversityId(prisma, me);
    const { stored, preview } = await composeBody(input, viewerUniversityId);

    const [message] = await prisma.$transaction([
      prisma.directMessage.create({
        data: { conversationId: conversation.id, senderId: me, body: stored },
        select: { id: true, senderId: true, body: true, readAt: true, createdAt: true },
      }),
      prisma.conversation.update({
        where: { id: conversation.id },
        data: { lastMessageAt: new Date() },
        select: { id: true },
      }),
    ]);

    const sender = await prisma.user.findUnique({ where: { id: me }, select: { fullName: true } });
    await createNotificationBestEffort({
      userId: other.id,
      category: "social",
      title: `${sender?.fullName ?? "Un camarade"} vous a écrit`,
      body: preview.length > 80 ? `${preview.slice(0, 80)}…` : preview,
    });

    res.status(201).json({ message });
  } catch (err) {
    next(err);
  }
}

router.post("/conversations/:id/messages", limitDirectMessages, validateParams(uuidParam("id")), validateBody(sendMessageSchema), sendMessage);

// POST /api/dms/conversations/:id/read — mark all my unread incoming messages
// in this conversation as read. Idempotent; the updateMany matches nothing
// when there is nothing unread.
async function markConversationRead(req: Request, res: Response, next: NextFunction) {
  try {
    const me = req.auth!.userId;
    const { id } = req.params;

    await getConversationForMe(me, id);

    const result = await prisma.directMessage.updateMany({
      where: { conversationId: id, senderId: { not: me }, readAt: null },
      data: { readAt: new Date() },
    });

    res.status(200).json({ markedRead: result.count });
  } catch (err) {
    next(err);
  }
}

router.post("/conversations/:id/read", validateParams(uuidParam("id")), markConversationRead);

export default router;
