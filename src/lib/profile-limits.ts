import { z } from "zod";
import { normalizePhone } from "./normalize-phone";

export const FULL_NAME_MAX_LENGTH = 80;

export const fullNameSchema = z.string().trim().min(1).max(FULL_NAME_MAX_LENGTH);

export const phoneSchema = z
  .string()
  .max(40)
  .transform((value) => normalizePhone(value))
  .pipe(z.string().min(6).max(30));
