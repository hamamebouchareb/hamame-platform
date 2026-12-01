"use client";

import { useState } from "react";

export type AvatarColorId =
  | "indigo"
  | "teal"
  | "violet"
  | "rose"
  | "amber"
  | "blue"
  | "emerald"
  | "slate";

export type AvatarIconId =
  | "initials"
  | "stethoscope"
  | "dna"
  | "heart"
  | "book"
  | "microscope"
  | "brain"
  | "graduation";

export interface AvatarColorDef {
  id: AvatarColorId;
  bg: string;
  banner: string;
  swatch: string;
}

export const AVATAR_COLORS: readonly AvatarColorDef[] = [
  {
    id: "indigo",
    bg: "linear-gradient(135deg, #4338CA 0%, #6366F1 100%)",
    banner: "linear-gradient(135deg, #3730A3 0%, #4F46E5 55%, #6366F1 100%)",
    swatch: "#4F46E5",
  },
  {
    id: "teal",
    bg: "linear-gradient(135deg, #0F766E 0%, #0D9488 100%)",
    banner: "linear-gradient(135deg, #115E59 0%, #0F766E 55%, #14B8A6 100%)",
    swatch: "#0D9488",
  },
  {
    id: "violet",
    bg: "linear-gradient(135deg, #6D28D9 0%, #7C3AED 100%)",
    banner: "linear-gradient(135deg, #5B21B6 0%, #6D28D9 55%, #8B5CF6 100%)",
    swatch: "#7C3AED",
  },
  {
    id: "rose",
    bg: "linear-gradient(135deg, #BE123C 0%, #E11D48 100%)",
    banner: "linear-gradient(135deg, #9F1239 0%, #BE123C 55%, #F43F5E 100%)",
    swatch: "#E11D48",
  },
  {
    id: "amber",
    bg: "linear-gradient(135deg, #B45309 0%, #D97706 100%)",
    banner: "linear-gradient(135deg, #92400E 0%, #B45309 55%, #F59E0B 100%)",
    swatch: "#D97706",
  },
  {
    id: "blue",
    bg: "linear-gradient(135deg, #1D4ED8 0%, #2563EB 100%)",
    banner: "linear-gradient(135deg, #1E40AF 0%, #2563EB 55%, #5B54E8 100%)",
    swatch: "#2563EB",
  },
  {
    id: "emerald",
    bg: "linear-gradient(135deg, #047857 0%, #059669 100%)",
    banner: "linear-gradient(135deg, #065F46 0%, #047857 55%, #10B981 100%)",
    swatch: "#059669",
  },
  {
    id: "slate",
    bg: "linear-gradient(135deg, #334155 0%, #475569 100%)",
    banner: "linear-gradient(135deg, #1E293B 0%, #334155 55%, #64748B 100%)",
    swatch: "#475569",
  },
];

export const AVATAR_ICONS: readonly AvatarIconId[] = [
  "initials",
  "stethoscope",
  "dna",
  "heart",
  "book",
  "microscope",
  "brain",
  "graduation",
];

const COLOR_MAP = new Map<string, AvatarColorDef>(
  AVATAR_COLORS.map((c) => [c.id, c]),
);

const ICON_SET = new Set<string>(AVATAR_ICONS);

export function parseAvatarPreset(
  photoUrl?: string | null,
): { icon: AvatarIconId; color: AvatarColorId } | null {
  if (!photoUrl) return null;
  const match = /^avatar:([a-z0-9-]+):([a-z0-9-]+)$/.exec(photoUrl);
  if (!match) return null;
  const [, rawIcon, rawColor] = match;
  const icon: AvatarIconId = ICON_SET.has(rawIcon)
    ? (rawIcon as AvatarIconId)
    : "initials";
  const color: AvatarColorId = COLOR_MAP.has(rawColor)
    ? (rawColor as AvatarColorId)
    : "indigo";
  return { icon, color };
}

export function buildAvatarPreset(icon: AvatarIconId, color: AvatarColorId): string {
  return `avatar:${icon}:${color}`;
}

export function avatarBannerGradient(photoUrl?: string | null): string {
  const preset = parseAvatarPreset(photoUrl);
  if (preset) {
    const def = COLOR_MAP.get(preset.color);
    if (def) return def.banner;
  }
  return "linear-gradient(135deg, #2563EB 0%, #5B54E8 55%, #7C3AED 100%)";
}

function initialsOf(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function colorForSeed(seed: string): AvatarColorDef {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

export function AvatarGlyph({
  icon,
  size,
}: {
  icon: Exclude<AvatarIconId, "initials">;
  size: number;
}) {
  const iconSize = Math.max(12, Math.round(size * 0.54));
  const common = {
    width: iconSize,
    height: iconSize,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "#FFFFFF",
    strokeWidth: 1.9,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };

  switch (icon) {
    case "stethoscope":
      return (
        <svg {...common}>
          <path d="M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3" />
          <path d="M8 15v1a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6v-4" />
          <circle cx="20" cy="10" r="2" />
        </svg>
      );
    case "dna":
      return (
        <svg {...common}>
          <path d="M2 15c6.667-6 13.333 0 20-6" />
          <path d="M9 22c1.798-1.998 2.518-3.995 2.807-5.993" />
          <path d="M15 2c-1.798 1.998-2.518 3.995-2.807 5.993" />
          <path d="m17 6-2.5-2.5" />
          <path d="m14 8-1-1" />
          <path d="m7 18 2.5 2.5" />
          <path d="m3.5 14.5.5.5" />
          <path d="m20 9 .5.5" />
          <path d="m6.5 12.5 1 1" />
          <path d="m16.5 10.5 1 1" />
          <path d="m10 16 1.5 1.5" />
        </svg>
      );
    case "heart":
      return (
        <svg {...common}>
          <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
          <path d="M3.22 12H9.5l1.5-2 2 4.5 1.5-2.5h5.27" />
        </svg>
      );
    case "book":
      return (
        <svg {...common}>
          <path d="M12 7v14" />
          <path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
        </svg>
      );
    case "microscope":
      return (
        <svg {...common}>
          <path d="M6 18h8" />
          <path d="M3 22h18" />
          <path d="M14 22a7 7 0 1 0 0-14h-1" />
          <path d="M9 14h2" />
          <path d="M9 12a2 2 0 0 1-2-2V6h6v4a2 2 0 0 1-2 2Z" />
          <path d="M12 6V3a1 1 0 0 0-1-1H9a1 1 0 0 0-1 1v3" />
        </svg>
      );
    case "brain":
      return (
        <svg {...common}>
          <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" />
          <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" />
          <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" />
        </svg>
      );
    case "graduation":
      return (
        <svg {...common}>
          <path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z" />
          <path d="M22 10v6" />
          <path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5" />
        </svg>
      );
  }
}

export function UserAvatar({
  name,
  seed,
  photoUrl,
  size = 40,
  className = "",
}: {
  name?: string | null;
  seed?: string | null;
  photoUrl?: string | null;
  size?: number;
  className?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const imgFailed = Boolean(photoUrl && failedUrl === photoUrl);

  const preset = parseAvatarPreset(photoUrl);
  const isExternalUrl =
    Boolean(photoUrl) &&
    !preset &&
    /^https:\/\//i.test(photoUrl as string) &&
    !imgFailed;

  const fallbackColor = colorForSeed(seed || name || "hamame");
  const colorDef = preset ? (COLOR_MAP.get(preset.color) ?? fallbackColor) : fallbackColor;
  const fontSize = Math.max(11, Math.round(size * 0.36));

  if (isExternalUrl && photoUrl) {
    return (
      <span
        aria-hidden
        style={{
          width: size,
          height: size,
          background: colorDef.bg,
        }}
        className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full select-none ${className}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={photoUrl}
          alt=""
          onError={() => setFailedUrl(photoUrl)}
          className="h-full w-full object-cover"
        />
      </span>
    );
  }

  return (
    <span
      aria-hidden
      style={{
        width: size,
        height: size,
        background: colorDef.bg,
        fontSize,
        color: "#FFFFFF",
      }}
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-display font-bold tracking-tight select-none ${className}`}
    >
      {preset && preset.icon !== "initials" ? (
        <AvatarGlyph icon={preset.icon} size={size} />
      ) : (
        initialsOf(name)
      )}
    </span>
  );
}
