import { z } from "zod";

export const AVATAR_PRESET_REGEX = /^avatar:[a-z0-9-]+:[a-z0-9-]+$/;

export function isValidProfilePhotoUrl(value: string): boolean {
  if (AVATAR_PRESET_REGEX.test(value)) {
    return true;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export const profilePhotoUrlSchema = z
  .string()
  .max(512)
  .refine(
    isValidProfilePhotoUrl,
    "Invalid profilePhotoUrl: must be an https:// URL or avatar:<icon>:<color> preset",
  )
  .nullable()
  .optional();
