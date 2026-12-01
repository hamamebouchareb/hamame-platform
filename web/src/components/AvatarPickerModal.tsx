"use client";

import { useState } from "react";
import { apiFetch, ApiError } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import type { I18nKey } from "@/lib/i18n";
import { Button } from "@/components/Button";
import { Modal } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import {
  AVATAR_COLORS,
  AVATAR_ICONS,
  buildAvatarPreset,
  parseAvatarPreset,
  UserAvatar,
  type AvatarColorId,
  type AvatarIconId,
} from "@/components/UserAvatar";

const ICON_LABEL_KEYS: Record<AvatarIconId, I18nKey> = {
  initials: "avatar.icon.initials",
  stethoscope: "avatar.icon.stethoscope",
  dna: "avatar.icon.dna",
  heart: "avatar.icon.heart",
  book: "avatar.icon.book",
  microscope: "avatar.icon.microscope",
  brain: "avatar.icon.brain",
  graduation: "avatar.icon.graduation",
};

export function AvatarPickerPanel({
  currentPhotoUrl,
  userName,
  userId,
  onSaved,
  onCancel,
  compact = false,
}: {
  currentPhotoUrl?: string | null;
  userName?: string | null;
  userId?: string | null;
  onSaved?: (newUrl: string) => void;
  onCancel?: () => void;
  compact?: boolean;
}) {
  const { refreshProfile } = useAuth();
  const { t } = useLanguage();
  const toast = useToast();

  const initialPreset = parseAvatarPreset(currentPhotoUrl);
  const [icon, setIcon] = useState<AvatarIconId>(initialPreset?.icon ?? "initials");
  const [color, setColor] = useState<AvatarColorId>(initialPreset?.color ?? "indigo");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const previewPreset = buildAvatarPreset(icon, color);

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      await apiFetch("/users/me", {
        method: "PUT",
        body: JSON.stringify({ profilePhotoUrl: previewPreset }),
      });
      await refreshProfile();
      toast.success({ title: t("avatar.saved") });
      onSaved?.(previewPreset);
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : t("avatar.saveError");
      setError(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-4">
        <UserAvatar
          name={userName}
          seed={userId}
          photoUrl={previewPreset}
          size={compact ? 64 : 80}
          className="ring-2 ring-border shadow-sm"
        />
        <div className="min-w-0">
          <p className="font-display text-h4 font-semibold text-text-primary truncate">
            {userName || "—"}
          </p>
          <p className="mt-0.5 text-caption text-text-secondary">
            {t(ICON_LABEL_KEYS[icon])}
          </p>
        </div>
      </div>

      <div>
        <p className="mb-2 text-caption font-semibold text-text-secondary uppercase tracking-wide">
          {t("avatar.styleLabel")}
        </p>
        <div className="grid grid-cols-4 gap-2">
          {AVATAR_ICONS.map((itemIcon) => {
            const active = icon === itemIcon;
            const itemPreset = buildAvatarPreset(itemIcon, color);
            return (
              <button
                key={itemIcon}
                type="button"
                onClick={() => setIcon(itemIcon)}
                aria-pressed={active}
                className={`flex flex-col items-center gap-1.5 rounded-input border p-2.5 text-center transition-colors ${
                  active
                    ? "border-accent-primary bg-accent-muted text-text-primary"
                    : "border-border bg-surface-2 text-text-secondary hover:border-border-strong hover:text-text-primary"
                }`}
              >
                <UserAvatar
                  name={userName}
                  seed={userId}
                  photoUrl={itemPreset}
                  size={36}
                />
                <span className="text-[11px] font-medium leading-tight">
                  {t(ICON_LABEL_KEYS[itemIcon])}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <p className="mb-2 text-caption font-semibold text-text-secondary uppercase tracking-wide">
          {t("avatar.colorLabel")}
        </p>
        <div className="flex flex-wrap gap-2.5">
          {AVATAR_COLORS.map((c) => {
            const active = color === c.id;
            return (
              <button
                key={c.id}
                type="button"
                aria-label={c.id}
                aria-pressed={active}
                onClick={() => setColor(c.id)}
                style={{ backgroundColor: c.swatch }}
                className={`h-8 w-8 rounded-full transition-transform ${
                  active
                    ? "scale-110 ring-2 ring-text-primary ring-offset-2 ring-offset-surface-1"
                    : "hover:scale-105 opacity-90 hover:opacity-100"
                }`}
              />
            );
          })}
        </div>
      </div>

      {error && (
        <p className="text-caption font-medium text-danger" role="alert">
          {error}
        </p>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        {onCancel && (
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
        )}
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={saving}
          onClick={handleSave}
        >
          {saving ? "…" : t("avatar.save")}
        </Button>
      </div>
    </div>
  );
}

export function AvatarPickerModal({
  open,
  onClose,
  currentPhotoUrl,
  userName,
  userId,
}: {
  open: boolean;
  onClose: () => void;
  currentPhotoUrl?: string | null;
  userName?: string | null;
  userId?: string | null;
}) {
  const { t } = useLanguage();
  return (
    <Modal open={open} onClose={onClose} title={t("avatar.modalTitle")}>
      <AvatarPickerPanel
        key={currentPhotoUrl ?? "default"}
        currentPhotoUrl={currentPhotoUrl}
        userName={userName}
        userId={userId}
        onSaved={() => onClose()}
        onCancel={onClose}
      />
    </Modal>
  );
}
