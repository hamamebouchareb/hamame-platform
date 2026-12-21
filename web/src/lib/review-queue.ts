"use client";

import { useCallback, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { apiFetch } from "@/lib/api";
import { invalidateApiResourceCache } from "@/lib/useApiResource";

export type EnqueueTarget =
  | { lessonId: string; questionId?: never }
  | { questionId: string; lessonId?: never };

type QueuedIds = { questionIds: string[]; lessonIds: string[] };
const REFRESH_MS = 60_000;

// apiFetch authenticates from storage. Another tab may already have switched
// accounts while this tab's AuthContext still describes the previous one.
function isCurrentAccount(userId: string) {
  try {
    const auth = window.localStorage.getItem("hamame_auth");
    return !!auth && JSON.parse(auth)?.user?.id === userId;
  } catch {
    return false;
  }
}

function createQueue(userId: string) {
  const listeners = new Set<() => void>();
  const adding = new Set<string>();
  let ids: Set<string> | null = null;
  let read: AbortController | null = null;
  let addedSinceRead = new Set<string>();

  function notify() {
    for (const listener of listeners) listener();
  }

  async function refresh() {
    if (read || !isCurrentAccount(userId)) return;
    const controller = new AbortController();
    read = controller;
    addedSinceRead = new Set();
    try {
      const data = await apiFetch<QueuedIds>("/reviews/queued-ids", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (read !== controller) return;
      ids = new Set([
        ...data.questionIds.map((id) => `q:${id}`),
        ...data.lessonIds.map((id) => `l:${id}`),
        ...addedSinceRead,
      ]);
    } catch {
      if (read !== controller) return;
      // Fail open: enqueue is idempotent even if membership is unavailable.
      ids = addedSinceRead;
    }
    read = null;
    notify();
  }

  function invalidate() {
    read?.abort();
    read = null;
    ids = null;
    notify();
    void refresh();
  }

  function status(key: string) {
    if (adding.has(key)) return "adding";
    if (!ids) return "checking";
    return ids.has(key) ? "queued" : "idle";
  }

  async function enqueue(key: string, target: EnqueueTarget): Promise<boolean> {
    if (status(key) !== "idle" || !isCurrentAccount(userId)) return false;
    adding.add(key);
    notify();
    try {
      await apiFetch("/reviews/enqueue", { method: "POST", body: JSON.stringify(target) });
      if (!isCurrentAccount(userId)) return false;
      invalidateApiResourceCache("/reviews");
      // A slow background GET must not undo this write. The user may also
      // have navigated to a different page while the POST was pending.
      for (const queue of queues.values()) {
        if (queue.userId === userId) queue.markQueued(key);
      }
      return listeners.size > 0;
    } catch (error) {
      if (!listeners.size || !isCurrentAccount(userId)) return false;
      throw error;
    } finally {
      adding.delete(key);
      notify();
    }
  }

  function markQueued(key: string) {
    ids?.add(key);
    if (read) addedSinceRead.add(key);
    notify();
  }

  function onVisible() {
    if (document.visibilityState === "visible") void refresh();
  }
  function onStorage(event: StorageEvent) {
    if (event.key === null || event.key === "hamame_auth") invalidate();
  }
  const timer = window.setInterval(onVisible, REFRESH_MS);
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("storage", onStorage);
  void refresh();

  function dispose() {
    read?.abort();
    read = null;
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("storage", onStorage);
  }

  return { userId, listeners, status, enqueue, markQueued, invalidate, dispose };
}

// A page transition (notably player → results after auto-enrollment) starts
// fresh. Changing questions within the player reuses the same membership set.
const queues = new Map<string, ReturnType<typeof createQueue>>();

/** Call after bulk enrollment or removal outside the shared button. */
export function invalidateReviewQueue() {
  invalidateApiResourceCache("/reviews");
  for (const queue of queues.values()) queue.invalidate();
}

export function useQueuedReview(userId: string, target: EnqueueTarget) {
  const pathname = usePathname();
  const scope = `${userId}:${pathname}`;
  const key = target.questionId ? `q:${target.questionId}` : `l:${target.lessonId}`;
  const subscribe = useCallback((listener: () => void) => {
    const queue = queues.get(scope) ?? createQueue(userId);
    queues.set(scope, queue);
    queue.listeners.add(listener);
    return () => {
      queue.listeners.delete(listener);
      if (queue.listeners.size) return;
      // Strict Mode unsubscribes and immediately resubscribes on mount.
      queueMicrotask(() => {
        if (queue.listeners.size || queues.get(scope) !== queue) return;
        queues.delete(scope);
        queue.dispose();
      });
    };
  }, [scope, userId]);
  const status = useSyncExternalStore(
    subscribe,
    () => queues.get(scope)?.status(key) ?? "checking",
    () => "checking" as const
  );
  return { status, enqueue: () => queues.get(scope)?.enqueue(key, target) };
}
