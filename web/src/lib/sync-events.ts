const FRIENDS_CHANGED_EVENT = "hamame:friends-changed";
const NOTIFICATIONS_CHANGED_EVENT = "hamame:notifications-changed";

export function emitFriendsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(FRIENDS_CHANGED_EVENT));
}

export function onFriendsChanged(handler: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(FRIENDS_CHANGED_EVENT, handler);
  return () => window.removeEventListener(FRIENDS_CHANGED_EVENT, handler);
}

export function emitNotificationsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(NOTIFICATIONS_CHANGED_EVENT));
}

export function onNotificationsChanged(handler: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, handler);
  return () => window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, handler);
}
