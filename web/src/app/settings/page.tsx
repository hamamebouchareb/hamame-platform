"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { useTheme, type ThemeChoice } from "@/context/ThemeContext";
import { localeFor, type I18nKey } from "@/lib/i18n";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useAuth } from "@/context/AuthContext";
import { apiFetch, ApiError } from "@/lib/api";
import { useApiResource } from "@/lib/useApiResource";
import { usePushSubscription } from "@/lib/usePushSubscription";
import { useToast } from "@/components/Toast";
import { cx } from "@/lib/cx";
import {
  AvatarPickerPanel,
  Button,
  Card,
  ErrorState,
  Icon,
  Input,
  LanguageToggle,
  LoadingSkeleton,
  Modal,
  PageShell,
  Select,
  UserAvatar,
} from "@/components";
import type { IconName } from "@/components/Icon";
import type { PlayerTextSize } from "@/components/QuestionCard";
import type { PushPreferences } from "@/lib/types";
import { WILAYAS } from "@/lib/wilayas";

const PLAYER_TEXT_SIZE_KEY = "hamame_player_text_size";
const PLAYER_ZEN_DEFAULT_KEY = "hamame_qcm_zen_default";
const PLAYER_FOCUS_KEY = "hamame_player_focus";
const DAILY_GOAL_PRESETS = [10, 20, 30, 50, 100, 150, 200] as const;

function Switch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  const { t } = useLanguage();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={`${label} — ${checked ? t("builder.switchOn") : t("builder.switchOff")}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex min-h-[44px] min-w-[44px] flex-shrink-0 items-center justify-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span
        aria-hidden
        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
          checked ? "bg-accent-primary" : "bg-surface-3"
        }`}
      >
        <span
          className={`inline-block h-5 w-5 transform rounded-full bg-background shadow-sm transition-transform ${
            checked ? "translate-x-5" : "translate-x-0.5"
          }`}
        />
      </span>
    </button>
  );
}

function EyeIcon({ visible }: { visible: boolean }) {
  return visible ? (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
      <line x1="1" y1="1" x2="23" y2="23" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

const PREFERENCE_ROWS: {
  key: keyof PushPreferences;
  labelKey: I18nKey;
  descriptionKey: I18nKey;
  icon: IconName;
  iconTone: string;
}[] = [
  {
    key: "dailyGoalReminder",
    labelKey: "settings.prefDaily",
    descriptionKey: "settings.prefDailyDesc",
    icon: "target",
    iconTone: "bg-accent-primary/12 text-accent-soft",
  },
  {
    key: "streakAtRisk",
    labelKey: "settings.prefStreak",
    descriptionKey: "settings.prefStreakDesc",
    icon: "flame",
    iconTone: "bg-warning/12 text-warning",
  },
  {
    key: "badgeEarned",
    labelKey: "settings.prefBadge",
    descriptionKey: "settings.prefBadgeDesc",
    icon: "trophy",
    iconTone: "bg-success/12 text-success",
  },
];

const JUMP_SECTIONS: { id: string; labelKey: I18nKey }[] = [
  { id: "section-profile", labelKey: "settings.jumpProfile" },
  { id: "section-security", labelKey: "settings.jumpSecurity" },
  { id: "section-appearance", labelKey: "settings.jumpAppearance" },
  { id: "section-notifications", labelKey: "settings.jumpNotifications" },
  { id: "section-account", labelKey: "settings.jumpAccount" },
];

interface FieldErrors {
  fullName?: string;
  phone?: string;
  facultyId?: string;
  yearId?: string;
  wilaya?: string;
}

function passwordStrengthScore(pw: string): 0 | 1 | 2 | 3 | 4 {
  if (!pw) return 0;
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (pw.length >= 12) score += 1;
  if (/[0-9]/.test(pw) && /[a-zA-Z]/.test(pw)) score += 1;
  if (/[^a-zA-Z0-9]/.test(pw) || (/[a-z]/.test(pw) && /[A-Z]/.test(pw))) score += 1;
  return Math.min(4, Math.max(1, score)) as 1 | 2 | 3 | 4;
}

export default function SettingsPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  const { loginWithToken, refreshProfile } = useAuth();
  const { lang, t } = useLanguage();
  const { theme, setTheme } = useTheme();
  const toast = useToast();
  const push = usePushSubscription();
  const canFetch = isHydrated && !!user;

  /* ── Copy feedback states ── */
  const [referralCopied, setReferralCopied] = useState(false);
  const [telegramCopied, setTelegramCopied] = useState(false);

  /* ── Study comfort preferences (localStorage) ── */
  const [qcmTextSize, setQcmTextSize] = useState<PlayerTextSize>("md");
  const [zenDefault, setZenDefault] = useState(false);
  const [comfortSaved, setComfortSaved] = useState(false);

  /* ── Daily Study Goal (synced with GET/PUT /api/streaks/goal) ── */
  const dailyGoalResource = useApiResource<{ goal: { dailyGoalQuestions?: number; dailyGoalMinutes?: number } }>(
    canFetch ? "/streaks/goal" : null
  );
  const [dailyGoalQuestions, setDailyGoalQuestions] = useState<number>(20);
  const [customGoalInput, setCustomGoalInput] = useState<string>("20");
  const [showCustomGoal, setShowCustomGoal] = useState(false);
  const [customGoalError, setCustomGoalError] = useState<string | null>(null);
  const [savingDailyGoal, setSavingDailyGoal] = useState(false);
  const [syncedGoalQuestions, setSyncedGoalQuestions] = useState<number | null>(null);

  const fetchedGoal =
    dailyGoalResource.data?.goal.dailyGoalQuestions ??
    dailyGoalResource.data?.goal.dailyGoalMinutes ??
    null;
  if (fetchedGoal !== null && fetchedGoal !== syncedGoalQuestions) {
    setSyncedGoalQuestions(fetchedGoal);
    setDailyGoalQuestions(fetchedGoal);
    setCustomGoalInput(String(fetchedGoal));
    if (!(DAILY_GOAL_PRESETS as readonly number[]).includes(fetchedGoal)) {
      setShowCustomGoal(true);
    }
  }

  /* ── Browser notification permission status (hydration-safe) ── */
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | "unsupported">("default");

  useEffect(() => {
    queueMicrotask(() => {
      if (typeof window !== "undefined" && typeof Notification !== "undefined") {
        setNotificationPermission(Notification.permission);
      } else {
        setNotificationPermission("unsupported");
      }
      try {
        const savedSize = window.localStorage.getItem(PLAYER_TEXT_SIZE_KEY);
        if (savedSize === "sm" || savedSize === "md" || savedSize === "lg") {
          setQcmTextSize(savedSize);
        }
        const savedZen =
          window.localStorage.getItem(PLAYER_ZEN_DEFAULT_KEY) ??
          window.localStorage.getItem(PLAYER_FOCUS_KEY);
        if (savedZen === "1") {
          setZenDefault(true);
        }
      } catch {
        // Ignore storage errors in private browsing.
      }
    });
  }, []);

  useEffect(() => {
    if (!comfortSaved) return;
    const timer = window.setTimeout(() => setComfortSaved(false), 2000);
    return () => window.clearTimeout(timer);
  }, [comfortSaved]);

  function flashComfortSaved() {
    setComfortSaved(true);
    toast.success({ title: t("settings.comfortSaved") });
  }

  function updateQcmTextSize(next: PlayerTextSize) {
    setQcmTextSize(next);
    try {
      window.localStorage.setItem(PLAYER_TEXT_SIZE_KEY, next);
    } catch {
      // Ignore storage errors.
    }
    flashComfortSaved();
  }

  function updateZenDefault(next: boolean) {
    setZenDefault(next);
    try {
      const flag = next ? "1" : "0";
      window.localStorage.setItem(PLAYER_ZEN_DEFAULT_KEY, flag);
      window.localStorage.setItem(PLAYER_FOCUS_KEY, flag);
    } catch {
      // Ignore storage errors.
    }
    flashComfortSaved();
  }

  async function saveDailyGoal(questions: number) {
    if (savingDailyGoal) return;
    setSavingDailyGoal(true);
    setCustomGoalError(null);
    try {
      const res = await apiFetch<{ goal: { dailyGoalQuestions: number } }>("/streaks/goal", {
        method: "PUT",
        body: JSON.stringify({ dailyGoalQuestions: questions }),
      });
      const nextQuestions = res.goal.dailyGoalQuestions;
      setDailyGoalQuestions(nextQuestions);
      setSyncedGoalQuestions(nextQuestions);
      setCustomGoalInput(String(nextQuestions));
      if ((DAILY_GOAL_PRESETS as readonly number[]).includes(nextQuestions)) {
        setShowCustomGoal(false);
      }
      dailyGoalResource.refetch();
      toast.success({ title: t("dashboard.dailyGoalSaved", { count: nextQuestions }) });
    } catch (err) {
      toast.error({
        title: err instanceof ApiError ? err.message : t("dashboard.dailyGoalSaveError"),
      });
    } finally {
      setSavingDailyGoal(false);
    }
  }

  function handleCustomGoalSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = Number.parseInt(customGoalInput.trim(), 10);
    if (!Number.isInteger(parsed) || parsed < 5 || parsed > 500) {
      setCustomGoalError(t("dashboard.dailyGoalCustomInvalid"));
      return;
    }
    void saveDailyGoal(parsed);
  }

  async function handlePushToggle() {
    if (push.isSubscribed) {
      await push.unsubscribe();
    } else {
      await push.subscribe();
    }
    if (typeof window !== "undefined" && typeof Notification !== "undefined") {
      setNotificationPermission(Notification.permission);
    }
  }

  /* ── Push preferences ── */
  const [preferences, setPreferences] = useState<PushPreferences | null>(null);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const [preferencesError, setPreferencesError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const loadPreferences = useCallback(async () => {
    setPreferencesError(null);
    try {
      const data = await apiFetch<{ preferences: PushPreferences }>("/push/preferences");
      setPreferences(data.preferences);
    } catch (err) {
      setPreferencesError(err instanceof ApiError ? err.message : t("settings.prefsLoadError"));
    } finally {
      setPreferencesLoaded(true);
    }
  }, [t]);

  /* ── Telegram relay (hidden completely unless deployed === true) ── */
  const [telegram, setTelegram] = useState<{ linked: boolean; pendingCode: boolean; deployed: boolean } | null>(null);
  const [telegramBusy, setTelegramBusy] = useState(false);
  const [telegramCode, setTelegramCode] = useState<string | null>(null);
  const [telegramActionError, setTelegramActionError] = useState<string | null>(null);

  const refreshTelegram = useCallback(async () => {
    try {
      const data = await apiFetch<{ linked: boolean; pendingCode: boolean; deployed: boolean }>(
        "/users/me/telegram"
      );
      setTelegram(data);
    } catch {
      // Silently ignore when Telegram relay is unconfigured/unavailable.
      setTelegram(null);
    }
  }, []);

  useEffect(() => {
    if (!canFetch) return;
    let cancelled = false;
    void (async () => {
      try {
        const data = await apiFetch<{ preferences: PushPreferences }>("/push/preferences");
        if (!cancelled) {
          setPreferences(data.preferences);
          setPreferencesError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setPreferencesError(err instanceof ApiError ? err.message : t("settings.prefsLoadError"));
        }
      } finally {
        if (!cancelled) setPreferencesLoaded(true);
      }
      if (cancelled) return;
      try {
        const tg = await apiFetch<{ linked: boolean; pendingCode: boolean; deployed: boolean }>(
          "/users/me/telegram"
        );
        if (!cancelled) setTelegram(tg);
      } catch {
        if (!cancelled) setTelegram(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canFetch, t]);

  async function linkTelegram() {
    setTelegramActionError(null);
    setTelegramBusy(true);
    try {
      const data = await apiFetch<{ code: string; expiresAt: string; botCommand: string }>(
        "/users/me/telegram/link",
        { method: "POST" }
      );
      setTelegramCode(data.botCommand);
      await refreshTelegram();
    } catch (err) {
      setTelegramActionError(err instanceof ApiError ? err.message : t("tg.linkFailed"));
    } finally {
      setTelegramBusy(false);
    }
  }

  async function unlinkTelegram() {
    setTelegramActionError(null);
    setTelegramBusy(true);
    try {
      await apiFetch("/users/me/telegram/link", { method: "DELETE" });
      setTelegramCode(null);
      await refreshTelegram();
    } catch (err) {
      setTelegramActionError(err instanceof ApiError ? err.message : t("tg.unlinkFailed"));
    } finally {
      setTelegramBusy(false);
    }
  }

  async function copyText(value: string, onCopied: () => void) {
    try {
      await navigator.clipboard.writeText(value);
      onCopied();
      toast.success({ title: t("settings.copied") });
    } catch {
      toast.error({ title: t("settings.copyError") });
    }
  }

  /* ── Password change ── */
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordFieldErrors, setPasswordFieldErrors] = useState<{
    newPassword?: string;
    confirmPassword?: string;
  }>({});

  const pwStrength = useMemo(() => passwordStrengthScore(newPassword), [newPassword]);
  const pwHasLength = newPassword.length >= 8;
  const pwHasNumOrSymbol = /[0-9\W_]/.test(newPassword);
  const pwMatches = confirmPassword.length > 0 && newPassword === confirmPassword;

  async function changePassword() {
    setPasswordError(null);
    const fieldErrors: { newPassword?: string; confirmPassword?: string } = {};
    if (newPassword.length < 8) {
      fieldErrors.newPassword = t("settings.passwordTooShort");
    }
    if (newPassword !== confirmPassword) {
      fieldErrors.confirmPassword = t("settings.passwordMismatch");
    }
    setPasswordFieldErrors(fieldErrors);
    if (Object.keys(fieldErrors).length > 0) return;

    setChangingPassword(true);
    try {
      const data = await apiFetch<{ accessToken?: string }>("/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (data.accessToken) {
        await loginWithToken(data.accessToken);
      }
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.success({ title: t("settings.passwordUpdated") });
    } catch {
      setPasswordError(t("settings.passwordChangeError"));
    } finally {
      setChangingPassword(false);
    }
  }

  async function updatePreference(key: keyof PushPreferences, value: boolean) {
    if (!preferences || savingKey !== null) return;
    const previous = preferences;
    setSavingKey(key);
    setPreferences({ ...preferences, [key]: value });
    try {
      const data = await apiFetch<{ preferences: PushPreferences }>("/push/preferences", {
        method: "PUT",
        body: JSON.stringify({ [key]: value }),
      });
      setPreferences(data.preferences);
    } catch (err) {
      setPreferences(previous);
      toast.error({
        title: err instanceof ApiError ? err.message : t("settings.saveError"),
      });
    } finally {
      setSavingKey(null);
    }
  }

  /* ── Personal info form ── */
  const [fullName, setFullName] = useState(user?.fullName ?? "");
  const [phone, setPhone] = useState(user?.phone ?? "");
  const [wilaya, setWilaya] = useState(user?.wilaya ?? "");
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileErrors, setProfileErrors] = useState<FieldErrors>({});

  const faculties = useApiResource<{ faculties: { id: string; name: string; slug: string }[] }>(
    canFetch ? "/faculties?selectable=true" : null
  );
  const selectableFaculties = useMemo(
    () => (faculties.data?.faculties ?? []).filter((f) => f.slug.startsWith("fac-")),
    [faculties.data]
  );
  const resolvedSavedFaculty = useMemo(() => {
    if (!user || selectableFaculties.length === 0) return null;
    if (user.facultyId) {
      const byId = selectableFaculties.find((f) => f.id === user.facultyId);
      if (byId) return byId;
    }
    if (user.university?.trim()) {
      const normalize = (value: string) =>
        value
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase()
          .trim();
      const normUni = normalize(user.university);
      const exact = selectableFaculties.find((f) => normalize(f.name) === normUni);
      if (exact) return exact;
      const partial = selectableFaculties.find(
        (f) => normalize(f.name).includes(normUni) || normUni.includes(normalize(f.name))
      );
      if (partial) return partial;
    }
    return null;
  }, [user, selectableFaculties]);
  const effectiveSavedFacultyId = useMemo(() => {
    if (!user) return "";
    if (faculties.data) {
      return resolvedSavedFaculty?.id ?? "";
    }
    return user.facultyId ?? "";
  }, [user, faculties.data, resolvedSavedFaculty]);
  const [facultyId, setFacultyId] = useState(user?.facultyId ?? "");

  const years = useApiResource<{ years: { id: string; label: string }[] }>(
    canFetch && facultyId ? `/faculties/${facultyId}/years` : null
  );
  const [yearId, setYearId] = useState(user?.yearId ?? "");

  // Adjust state during render when hydrated `user` or resolved faculty baseline changes (React documented pattern).
  const identityNow = [
    user?.id ?? "",
    user?.fullName ?? "",
    user?.phone ?? "",
    effectiveSavedFacultyId,
    user?.yearId ?? "",
    user?.wilaya ?? "",
  ].join("|");
  const [identityLast, setIdentityLast] = useState<string | null>(null);
  if (user && identityNow !== identityLast) {
    setIdentityLast(identityNow);
    setFullName(user.fullName ?? "");
    setPhone(user.phone ?? "");
    setFacultyId(effectiveSavedFacultyId);
    setYearId(user.yearId ?? "");
    setWilaya(user.wilaya ?? "");
  }

  const isProfileDirty = useMemo(() => {
    if (!user) return false;
    return (
      fullName.trim() !== (user.fullName ?? "").trim() ||
      phone.trim() !== (user.phone ?? "").trim() ||
      facultyId !== effectiveSavedFacultyId ||
      yearId !== (user.yearId ?? "") ||
      wilaya !== (user.wilaya ?? "")
    );
  }, [user, fullName, phone, facultyId, effectiveSavedFacultyId, yearId, wilaya]);

  function resetProfileDraft() {
    if (!user) return;
    setFullName(user.fullName ?? "");
    setPhone(user.phone ?? "");
    setFacultyId(effectiveSavedFacultyId);
    setYearId(user.yearId ?? "");
    setWilaya(user.wilaya ?? "");
    setProfileErrors({});
  }

  async function saveProfile() {
    setProfileErrors({});
    const errors: FieldErrors = {};
    if (!fullName.trim()) errors.fullName = t("settings.nameRequired");
    const phoneClean = phone.trim();
    if (phoneClean && phoneClean.length < 6) errors.phone = t("settings.phoneTooShort");
    if (Object.keys(errors).length > 0) {
      setProfileErrors(errors);
      return;
    }

    setSavingProfile(true);
    try {
      const body: Record<string, unknown> = {};
      if (fullName.trim() !== (user?.fullName ?? "").trim()) body.fullName = fullName.trim();
      if (phoneClean !== (user?.phone ?? "").trim()) body.phone = phoneClean || null;
      if (facultyId !== effectiveSavedFacultyId) body.facultyId = facultyId || null;
      if (yearId !== (user?.yearId ?? "")) body.yearId = yearId || null;
      if (wilaya !== (user?.wilaya ?? "")) body.wilaya = wilaya || null;

      if (Object.keys(body).length === 0) {
        toast.info({ title: t("settings.noChanges") });
        setSavingProfile(false);
        return;
      }

      await apiFetch("/users/me", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      await refreshProfile();
      toast.success({ title: t("settings.profileUpdated") });
    } catch (err) {
      const known: Record<string, string> = {
        PHONE_IN_USE: t("settings.errPhoneInUse"),
        YEAR_FACULTY_MISMATCH: t("settings.errYearMismatch"),
      };
      const message =
        (err instanceof ApiError && known[err.code]) ||
        (err instanceof Error ? err.message : t("settings.saveError"));
      toast.error({ title: message });
    } finally {
      setSavingProfile(false);
    }
  }

  /* ── Privacy: Data Export & Account Deletion ── */
  const [exportingData, setExportingData] = useState(false);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState("");
  const [deletingAccount, setDeletingAccount] = useState(false);

  async function handleExportData() {
    if (exportingData) return;
    setExportingData(true);
    try {
      const snapshot = await apiFetch<unknown>("/users/me/export");
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "hamame-data-export.json";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      toast.success({ title: t("settings.exportSuccess") });
    } catch (err) {
      toast.error({
        title: err instanceof ApiError ? err.message : t("settings.exportError"),
      });
    } finally {
      setExportingData(false);
    }
  }

  async function handleDeleteAccount() {
    const expectedWord = t("settings.deleteConfirmWord");
    if (deletingAccount || deleteConfirmInput.trim().toUpperCase() !== expectedWord.toUpperCase()) {
      return;
    }
    setDeletingAccount(true);
    try {
      await apiFetch("/users/me", { method: "DELETE" });
      setDeleteModalOpen(false);
      toast.success({ title: t("settings.deleteSuccess") });
      handleLogout();
    } catch (err) {
      toast.error({
        title: err instanceof ApiError ? err.message : t("settings.deleteError"),
      });
    } finally {
      setDeletingAccount(false);
    }
  }

  const masterEnabled = preferences?.masterEnabled ?? true;

  const currentFacultyName = resolvedSavedFaculty?.name ?? null;

  const currentYearLabel = useMemo(() => {
    const targetId = user?.yearId;
    if (!targetId) return null;
    return years.data?.years.find((y) => y.id === targetId)?.label ?? null;
  }, [years.data, user?.yearId]);

  const strengthLabelKey: I18nKey =
    pwStrength <= 1
      ? "settings.pwWeak"
      : pwStrength === 2
        ? "settings.pwMedium"
        : pwStrength === 3
          ? "settings.pwStrong"
          : "settings.pwExcellent";

  const strengthBarClass =
    pwStrength <= 1
      ? "bg-danger"
      : pwStrength === 2
        ? "bg-warning"
        : pwStrength === 3
          ? "bg-accent-primary"
          : "bg-success";

  const previewTextClass =
    qcmTextSize === "sm"
      ? "text-[0.9375rem] leading-relaxed"
      : qcmTextSize === "lg"
        ? "text-[1.1875rem] leading-relaxed"
        : "text-[1.0625rem] leading-relaxed";

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="content"
      title={t("nav.settings")}
      loadingLabel={t("common.loadingMore")}
    >
      {(authed) => {
        const completionChecks = [
          Boolean(authed.profilePhotoUrl),
          Boolean(authed.fullName?.trim()),
          Boolean(authed.phone?.trim()),
          Boolean(authed.facultyId && authed.yearId),
          Boolean(authed.wilaya?.trim()),
        ];
        const completedCount = completionChecks.filter(Boolean).length;
        const completionPct = Math.round((completedCount / completionChecks.length) * 100);
        const memberSince = (() => {
          try {
            return new Date(authed.createdAt).toLocaleDateString(localeFor(lang), {
              month: "short",
              year: "numeric",
            });
          } catch {
            return "";
          }
        })();
        const deleteWord = t("settings.deleteConfirmWord");
        const deleteReady = deleteConfirmInput.trim().toUpperCase() === deleteWord.toUpperCase();

        return (
          <>
            {/* ── Student Identity & Profile Completion Hero Card ── */}
            <Card className="mt-section-gap flex flex-col gap-4 border-accent-primary/25 bg-gradient-to-br from-surface-1 to-surface-2/60">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex min-w-0 items-center gap-3.5">
                  <UserAvatar
                    name={authed.fullName}
                    seed={authed.id}
                    photoUrl={authed.profilePhotoUrl}
                    size={56}
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate font-display text-h3 font-bold text-text-primary">
                        {authed.fullName}
                      </h2>
                      <span
                        className={cx(
                          "inline-flex items-center gap-1 rounded-pill border px-2 py-0.5 text-[11px] font-semibold",
                          authed.emailVerifiedAt
                            ? "border-success/40 bg-success/12 text-success"
                            : "border-warning/45 bg-warning/12 text-warning"
                        )}
                      >
                        {authed.emailVerifiedAt ? t("settings.emailVerified") : t("settings.emailUnverified")}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-caption text-text-secondary">
                      {currentFacultyName ? (
                        <span className="rounded-pill bg-surface-2 px-2 py-0.5 font-medium text-text-primary">
                          {currentFacultyName}
                        </span>
                      ) : null}
                      {currentYearLabel ? (
                        <span className="rounded-pill bg-surface-2 px-2 py-0.5 font-medium text-text-primary">
                          {currentYearLabel}
                        </span>
                      ) : null}
                      {authed.wilaya ? (
                        <span className="rounded-pill bg-surface-2 px-2 py-0.5 font-medium text-text-primary">
                          {authed.wilaya}
                        </span>
                      ) : null}
                      {memberSince ? (
                        <span className="text-text-tertiary">
                          {t("settings.memberSince", { date: memberSince })}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>

                {authed.referralCode ? (
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(authed.referralCode!, () => {
                        setReferralCopied(true);
                        window.setTimeout(() => setReferralCopied(false), 2000);
                      })
                    }
                    className="inline-flex min-h-touch-target shrink-0 items-center gap-2 rounded-pill border border-accent-primary/40 bg-accent-primary/10 px-3.5 text-caption font-semibold text-accent-soft transition hover:bg-accent-primary/20"
                  >
                    <span>{t("settings.referralPill")}</span>
                    <code className="font-mono font-bold text-text-primary">{authed.referralCode}</code>
                    <span className="text-[11px]">
                      {referralCopied ? t("settings.copiedShort") : t("settings.copy")}
                    </span>
                  </button>
                ) : null}
              </div>

              <div className="flex flex-col gap-1.5 border-t border-border pt-3">
                <div className="flex items-center justify-between text-caption">
                  <span className="font-medium text-text-secondary">{t("settings.completionTitle")}</span>
                  <span className="font-semibold tabular-nums text-text-primary">
                    {t("settings.completionProgress", {
                      done: completedCount,
                      total: completionChecks.length,
                      pct: completionPct,
                    })}
                  </span>
                </div>
                <div
                  className="h-2 w-full overflow-hidden rounded-pill bg-surface-3"
                  role="progressbar"
                  aria-valuenow={completionPct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={t("settings.completionTitle")}
                >
                  <div
                    className="h-full rounded-pill bg-accent-primary transition-all duration-300"
                    style={{ width: `${completionPct}%` }}
                  />
                </div>
              </div>
            </Card>

            {/* ── Horizontal Scrollable Section Jump Pills ── */}
            <nav
              aria-label={t("settings.jumpNavAria")}
              className="mt-4 flex gap-2 overflow-x-auto pb-1"
            >
              {JUMP_SECTIONS.map((sec) => (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => {
                    document.getElementById(sec.id)?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                  className="min-h-touch-target shrink-0 rounded-pill border border-border bg-surface-1 px-4 text-meta font-semibold text-text-secondary transition hover:border-accent-primary/40 hover:bg-surface-2 hover:text-text-primary"
                >
                  {t(sec.labelKey)}
                </button>
              ))}
            </nav>

            <div className="mt-section-gap grid gap-section-gap lg:grid-cols-2">
              {/* ── Avatar customization card ── */}
              <div id="section-profile" className="scroll-mt-24 lg:col-span-2">
                <Card as="section" aria-label={t("avatar.modalTitle")}>
                  <h2 className="font-display text-h2 font-semibold text-text-primary">{t("avatar.modalTitle")}</h2>
                  <div className="mt-4">
                    <AvatarPickerPanel
                      currentPhotoUrl={authed.profilePhotoUrl}
                      userName={authed.fullName}
                      userId={authed.id}
                      compact
                    />
                  </div>
                </Card>
              </div>

              {/* ── Personal info card ── */}
              <Card as="section" aria-label={t("settings.personalInfo")}>
                <h2 className="font-display text-h2 font-semibold text-text-primary">{t("settings.personalInfo")}</h2>

                <div className="mt-4 flex flex-col gap-4">
                  <Input
                    id="fullName"
                    label={t("settings.fullName")}
                    type="text"
                    maxLength={80}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    error={profileErrors.fullName}
                    className="text-[16px] sm:text-body"
                  />

                  <Input
                    id="email"
                    label={t("settings.email")}
                    type="email"
                    value={authed.email ?? "—"}
                    readOnly
                    hint={t("settings.emailReadonly")}
                    className="cursor-not-allowed text-[16px] opacity-60 sm:text-body"
                  />

                  <Input
                    id="phone"
                    name="phone"
                    label={t("settings.phone")}
                    type="tel"
                    autoComplete="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    error={profileErrors.phone}
                    hint={t("settings.phoneHint")}
                    className="text-[16px] sm:text-body"
                  />

                  <Select
                    id="facultyId"
                    label={t("settings.faculty")}
                    value={facultyId}
                    onChange={(e) => {
                      setFacultyId(e.target.value);
                      setYearId("");
                    }}
                    className="text-[16px] sm:text-body"
                  >
                    <option value="">{t("settings.none")}</option>
                    {selectableFaculties.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </Select>

                  <Select
                    id="yearId"
                    label={t("settings.year")}
                    value={yearId}
                    onChange={(e) => setYearId(e.target.value)}
                    disabled={!facultyId}
                    hint={!facultyId ? t("settings.needFaculty") : undefined}
                    className="text-[16px] sm:text-body"
                  >
                    <option value="">{t("settings.none")}</option>
                    {years.data?.years.map((y) => (
                      <option key={y.id} value={y.id}>
                        {y.label}
                      </option>
                    ))}
                  </Select>

                  <Select
                    id="wilaya"
                    label={t("settings.wilaya")}
                    value={wilaya}
                    onChange={(e) => setWilaya(e.target.value)}
                    className="text-[16px] sm:text-body"
                  >
                    <option value="">{t("settings.none")}</option>
                    {WILAYAS.map((w) => (
                      <option key={w} value={w}>
                        {w}
                      </option>
                    ))}
                  </Select>

                  <Button width="full-mobile" onClick={saveProfile} disabled={savingProfile} className="mt-2">
                    {savingProfile ? t("settings.saving") : t("settings.save")}
                  </Button>
                </div>
              </Card>

              {/* ── Password change card ── */}
              <div id="section-security" className="scroll-mt-24">
                <Card as="section" aria-label={t("settings.passwordTitle")} className="h-full">
                <h2 className="font-display text-h2 font-semibold text-text-primary">
                  {t("settings.passwordTitle")}
                </h2>

                <div className="mt-4 flex flex-col gap-3">
                  <div className="relative">
                    <Input
                      id="current-password"
                      label={t("settings.currentPassword")}
                      type={showCurrentPw ? "text" : "password"}
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      className="pr-11 text-[16px] sm:text-body"
                    />
                    <button
                      type="button"
                      onClick={() => setShowCurrentPw((v) => !v)}
                      aria-label={showCurrentPw ? t("settings.hidePassword") : t("settings.showPassword")}
                      className="absolute right-2 top-[2.35rem] inline-flex h-8 w-8 items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-3 hover:text-text-primary"
                    >
                      <EyeIcon visible={showCurrentPw} />
                    </button>
                  </div>

                  <div className="relative">
                    <Input
                      id="new-password"
                      label={t("settings.newPassword")}
                      type={showNewPw ? "text" : "password"}
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value);
                        if (passwordFieldErrors.newPassword) {
                          setPasswordFieldErrors((prev) => ({ ...prev, newPassword: undefined }));
                        }
                      }}
                      error={passwordFieldErrors.newPassword}
                      className="pr-11 text-[16px] sm:text-body"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPw((v) => !v)}
                      aria-label={showNewPw ? t("settings.hidePassword") : t("settings.showPassword")}
                      className="absolute right-2 top-[2.35rem] inline-flex h-8 w-8 items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-3 hover:text-text-primary"
                    >
                      <EyeIcon visible={showNewPw} />
                    </button>
                  </div>

                  {/* 4-bar strength meter + inline checklist */}
                  {newPassword.length > 0 ? (
                    <div className="flex flex-col gap-2 rounded-control border border-border bg-surface-2/60 p-3">
                      <div className="flex items-center justify-between text-caption">
                        <span className="text-text-secondary">{t("settings.pwStrengthLabel")}</span>
                        <span className="font-semibold text-text-primary">{t(strengthLabelKey)}</span>
                      </div>
                      <div className="grid grid-cols-4 gap-1.5" aria-hidden>
                        {[1, 2, 3, 4].map((bar) => (
                          <span
                            key={bar}
                            className={cx(
                              "h-1.5 rounded-pill transition-colors",
                              pwStrength >= bar ? strengthBarClass : "bg-surface-3"
                            )}
                          />
                        ))}
                      </div>
                      <ul className="flex flex-col gap-1 text-caption">
                        <li className={cx("flex items-center gap-1.5", pwHasLength ? "text-success" : "text-text-tertiary")}>
                          <span>{pwHasLength ? "✓" : "•"}</span>
                          <span>{t("settings.pwRuleLength")}</span>
                        </li>
                        <li className={cx("flex items-center gap-1.5", pwHasNumOrSymbol ? "text-success" : "text-text-tertiary")}>
                          <span>{pwHasNumOrSymbol ? "✓" : "•"}</span>
                          <span>{t("settings.pwRuleNumberSymbol")}</span>
                        </li>
                        <li className={cx("flex items-center gap-1.5", pwMatches ? "text-success" : "text-text-tertiary")}>
                          <span>{pwMatches ? "✓" : "•"}</span>
                          <span>{t("settings.pwRuleMatch")}</span>
                        </li>
                      </ul>
                    </div>
                  ) : null}

                  <div className="relative">
                    <Input
                      id="confirm-password"
                      label={t("settings.confirmPassword")}
                      type={showConfirmPw ? "text" : "password"}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        if (passwordFieldErrors.confirmPassword) {
                          setPasswordFieldErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                        }
                      }}
                      error={passwordFieldErrors.confirmPassword}
                      className="pr-11 text-[16px] sm:text-body"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPw((v) => !v)}
                      aria-label={showConfirmPw ? t("settings.hidePassword") : t("settings.showPassword")}
                      className="absolute right-2 top-[2.35rem] inline-flex h-8 w-8 items-center justify-center rounded-pill text-text-secondary transition hover:bg-surface-3 hover:text-text-primary"
                    >
                      <EyeIcon visible={showConfirmPw} />
                    </button>
                  </div>

                  {passwordError ? <ErrorState message={passwordError} /> : null}

                  <Button
                    width="full-mobile"
                    onClick={changePassword}
                    disabled={changingPassword || !currentPassword || !newPassword || !confirmPassword}
                    className="mt-2"
                  >
                    {changingPassword ? t("settings.updating") : t("settings.changePassword")}
                  </Button>
                </div>
              </Card>
              </div>

              {/* ── Language card ── */}
              <div id="section-appearance" className="scroll-mt-24">
                <Card as="section" aria-label={t("language.label")} className="h-full">
                  <h2 className="font-display text-h2 font-semibold text-text-primary">{t("language.label")}</h2>
                  <p className="mt-1 text-body text-text-secondary">{t("settings.languageDesc")}</p>
                  <div className="mt-4">
                    <LanguageToggle />
                  </div>
                </Card>
              </div>

              {/* ── Visual Theme Preview Cards ── */}
              <Card as="section" aria-label={t("theme.label")}>
                <h2 className="font-display text-h2 font-semibold text-text-primary">{t("theme.label")}</h2>
                <p className="mt-1 text-body text-text-secondary">{t("theme.desc")}</p>
                <div
                  role="radiogroup"
                  aria-label={t("theme.label")}
                  className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3"
                >
                  {(
                    [
                      { id: "light" as ThemeChoice, labelKey: "theme.light" as I18nKey },
                      { id: "dark" as ThemeChoice, labelKey: "theme.dark" as I18nKey },
                      { id: "system" as ThemeChoice, labelKey: "theme.system" as I18nKey },
                    ]
                  ).map((option) => {
                    const selected = theme === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setTheme(option.id)}
                        className={cx(
                          "group relative flex flex-col gap-2.5 rounded-card border p-2.5 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                          selected
                            ? "border-accent-primary bg-accent-primary/8 ring-2 ring-accent-primary/25"
                            : "border-border bg-surface-2/50 hover:border-border-strong hover:bg-surface-2"
                        )}
                      >
                        {/* Miniature visual preview */}
                        {option.id === "light" ? (
                          <div
                            data-theme="light"
                            className="flex h-16 w-full flex-col justify-between rounded-control border border-border bg-background p-2"
                            aria-hidden
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="h-2 w-2 rounded-full bg-accent-primary" />
                              <span className="h-1.5 w-10 rounded bg-border-strong" />
                            </div>
                            <div className="space-y-1">
                              <span className="block h-1.5 w-full rounded bg-surface-3" />
                              <span className="block h-1.5 w-2/3 rounded bg-accent-primary/70" />
                            </div>
                          </div>
                        ) : option.id === "dark" ? (
                          <div
                            data-theme="dark"
                            className="flex h-16 w-full flex-col justify-between rounded-control border border-border bg-background p-2"
                            aria-hidden
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="h-2 w-2 rounded-full bg-accent-secondary" />
                              <span className="h-1.5 w-10 rounded bg-border-strong" />
                            </div>
                            <div className="space-y-1">
                              <span className="block h-1.5 w-full rounded bg-surface-2" />
                              <span className="block h-1.5 w-2/3 rounded bg-accent-primary/80" />
                            </div>
                          </div>
                        ) : (
                          <div className="grid h-16 w-full grid-cols-2 overflow-hidden rounded-control border border-border" aria-hidden>
                            <div data-theme="light" className="flex flex-col justify-between bg-background p-2">
                              <span className="h-2 w-2 rounded-full bg-accent-primary" />
                              <span className="h-1.5 w-full rounded bg-border-strong" />
                            </div>
                            <div data-theme="dark" className="flex flex-col justify-between bg-background p-2">
                              <span className="h-2 w-2 rounded-full bg-accent-secondary" />
                              <span className="h-1.5 w-full rounded bg-border-strong" />
                            </div>
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-1">
                          <span className="text-meta font-semibold text-text-primary">
                            {t(option.labelKey)}
                          </span>
                          {selected ? (
                            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-accent-primary text-on-accent">
                              <Icon name="check" size={12} />
                            </span>
                          ) : null}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </Card>

              {/* ── Study Comfort Card (full width) ── */}
              <Card
                as="section"
                aria-label={t("settings.comfortTitle")}
                className="lg:col-span-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-h2 font-semibold text-text-primary">
                      {t("settings.comfortTitle")}
                    </h2>
                    <p className="mt-1 text-body text-text-secondary">{t("settings.comfortDesc")}</p>
                  </div>
                  {comfortSaved ? (
                    <span
                      role="status"
                      className="inline-flex items-center gap-1 rounded-pill border border-success/40 bg-success/12 px-3 py-1 text-caption font-semibold text-success"
                    >
                      <Icon name="check" size={13} />
                      <span>{t("settings.comfortSavedShort")}</span>
                    </span>
                  ) : null}
                </div>

                <div className="mt-5 flex flex-col gap-5">
                  <div className="flex flex-col gap-3">
                    <span className="text-meta font-medium text-text-primary">
                      {t("settings.qcmTextSizeLabel")}
                    </span>
                    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("settings.qcmTextSizeLabel")}>
                      {(
                        [
                          { id: "sm" as PlayerTextSize, labelKey: "settings.textSizeNormal" as I18nKey },
                          { id: "md" as PlayerTextSize, labelKey: "settings.textSizeLarge" as I18nKey },
                          { id: "lg" as PlayerTextSize, labelKey: "settings.textSizeXLarge" as I18nKey },
                        ]
                      ).map((opt) => {
                        const active = qcmTextSize === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => updateQcmTextSize(opt.id)}
                            className={cx(
                              "min-h-touch-target rounded-pill border px-4 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
                              active
                                ? "border-accent-primary bg-accent-primary text-on-accent"
                                : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                            )}
                          >
                            {t(opt.labelKey)}
                          </button>
                        );
                      })}
                    </div>

                    {/* Realistic Mini QCM Card Preview reflecting both qcmTextSize and zenDefault */}
                    <div
                      className={cx(
                        "rounded-card border p-4 transition-all",
                        zenDefault
                          ? "border-accent-primary/35 bg-surface-2/40"
                          : "border-border bg-surface-2/70 shadow-card"
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-caption font-semibold uppercase tracking-wide text-text-tertiary">
                          {t("settings.qcmPreviewLabel")}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {zenDefault ? (
                            <span className="inline-flex items-center gap-1 rounded-pill border border-accent-primary/35 bg-accent-primary/12 px-2 py-0.5 text-[11px] font-semibold text-accent-primary">
                              ✦ {t("settings.qcmPreviewZenBadge")}
                            </span>
                          ) : (
                            <>
                              <span className="rounded-pill border border-border bg-surface-1 px-2 py-0.5 text-[11px] font-medium tabular-nums text-text-tertiary">
                                Q1 / 20
                              </span>
                              <span className="rounded-pill border border-border bg-surface-1 px-2 py-0.5 text-[11px] font-medium tabular-nums text-text-tertiary">
                                14:30
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <p className={cx("mt-2.5 font-medium text-text-primary transition-all", previewTextClass)}>
                        {t("settings.qcmPreviewSample")}
                      </p>

                      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="flex items-center gap-2.5 rounded-control border border-accent-primary/45 bg-accent-primary/10 px-3 py-2">
                          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-primary text-caption font-bold text-on-accent">
                            A
                          </span>
                          <span className={cx("text-text-primary transition-all", previewTextClass)}>
                            {t("settings.qcmPreviewOptionA")}
                          </span>
                        </div>
                        <div className="flex items-center gap-2.5 rounded-control border border-border bg-surface-1 px-3 py-2">
                          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-surface-2 text-caption font-bold text-text-secondary">
                            B
                          </span>
                          <span className={cx("text-text-secondary transition-all", previewTextClass)}>
                            {t("settings.qcmPreviewOptionB")}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
                    <div className="min-w-0 flex-1">
                      <p className="text-body font-medium text-text-primary">
                        {t("settings.zenDefaultTitle")}
                      </p>
                      <p className="mt-0.5 text-meta text-text-secondary">
                        {t("settings.zenDefaultDesc")}
                      </p>
                    </div>
                    <Switch
                      checked={zenDefault}
                      onChange={updateZenDefault}
                      label={t("settings.zenDefaultTitle")}
                    />
                  </div>

                  {/* Daily Study Goal block synced with GET/PUT /api/streaks/goal */}
                  <div className="border-t border-border pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-control bg-accent-primary/12 text-accent-primary">
                          <Icon name="target" size={16} />
                        </span>
                        <div>
                          <p className="text-body font-medium text-text-primary">
                            {t("dashboard.dailyGoalLabel")}
                          </p>
                          <p className="text-caption text-text-secondary">
                            {t("settings.dailyGoalDesc")}
                          </p>
                        </div>
                      </div>
                      <span className="rounded-pill border border-accent-primary/35 bg-accent-primary/10 px-2.5 py-0.5 text-caption font-bold tabular-nums text-accent-primary">
                        {dailyGoalQuestions} {t("dashboard.dailyGoalUnit")} / {t("settings.dailyGoalPerDay")}
                      </span>
                    </div>

                    {dailyGoalResource.isLoading && syncedGoalQuestions === null ? (
                      <LoadingSkeleton className="mt-3 h-10 w-64 rounded-control" ariaLabel={t("common.loading")} />
                    ) : (
                      <div className="mt-3 flex flex-col gap-3">
                        <div className="flex flex-wrap gap-2" role="group" aria-label={t("dashboard.dailyGoalEdit")}>
                          {DAILY_GOAL_PRESETS.map((qCount) => {
                            const active = !showCustomGoal && dailyGoalQuestions === qCount;
                            return (
                              <button
                                key={qCount}
                                type="button"
                                disabled={savingDailyGoal}
                                onClick={() => void saveDailyGoal(qCount)}
                                className={cx(
                                  "min-h-[40px] rounded-pill border px-3.5 text-meta font-semibold tabular-nums transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60",
                                  active
                                    ? "border-accent-primary bg-accent-primary text-on-accent"
                                    : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                                )}
                              >
                                {qCount} {t("dashboard.dailyGoalUnit")}
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            disabled={savingDailyGoal}
                            onClick={() => {
                              setShowCustomGoal((prev) => !prev);
                              setCustomGoalError(null);
                            }}
                            className={cx(
                              "min-h-[40px] rounded-pill border px-3.5 text-meta font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60",
                              showCustomGoal || !(DAILY_GOAL_PRESETS as readonly number[]).includes(dailyGoalQuestions)
                                ? "border-accent-primary bg-accent-primary text-on-accent"
                                : "border-border bg-surface-2 text-text-primary hover:bg-surface-3"
                            )}
                          >
                            {t("dashboard.dailyGoalCustomBtn")}
                          </button>
                        </div>

                        {showCustomGoal ? (
                          <form onSubmit={handleCustomGoalSubmit} className="flex flex-wrap items-center gap-2">
                            <input
                              type="number"
                              inputMode="numeric"
                              min={5}
                              max={500}
                              step={1}
                              value={customGoalInput}
                              onChange={(e) => {
                                setCustomGoalInput(e.target.value);
                                if (customGoalError) setCustomGoalError(null);
                              }}
                              placeholder={t("dashboard.dailyGoalCustomPlaceholder")}
                              aria-label={t("dashboard.dailyGoalCustomAria")}
                              disabled={savingDailyGoal}
                              className="min-h-touch-target w-36 rounded-control border border-border bg-surface-2 px-3 text-[16px] tabular-nums text-text-primary placeholder:text-text-tertiary focus:border-accent-primary focus:outline-none disabled:opacity-60"
                            />
                            <Button
                              type="submit"
                              size="sm"
                              disabled={savingDailyGoal}
                              className="min-h-touch-target"
                            >
                              {savingDailyGoal ? t("settings.saving") : t("settings.save")}
                            </Button>
                            <span className="text-caption text-text-tertiary">
                              {t("settings.dailyGoalRangeHint")}
                            </span>
                          </form>
                        ) : null}
                        {customGoalError ? (
                          <p role="alert" className="text-caption text-danger">
                            {customGoalError}
                          </p>
                        ) : null}
                      </div>
                    )}
                  </div>
                </div>
              </Card>
            </div>

            {/* ── Telegram relay (hidden completely unless deployed === true) ── */}
            {telegram?.deployed === true ? (
              <Card as="section" aria-label={t("tg.title")} className="mt-section-gap">
                <h2 className="font-display text-h2 font-semibold text-text-primary">{t("tg.title")}</h2>
                <p className="mt-1 text-body text-text-secondary">{t("tg.desc")}</p>

                <div className="mt-4">
                  <p className="text-body text-text-secondary">
                    {telegram.linked ? t("tg.linked") : t("tg.notLinked")}
                  </p>
                  {telegramCode ? (
                    <div className="mt-3 rounded-2xl border border-border bg-surface-2 p-4">
                      <p className="text-meta font-medium text-text-primary">{t("tg.codeIssued")}</p>
                      <p className="mt-1 text-body text-text-secondary">{t("tg.linkedCode")}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <code className="min-w-0 flex-1 break-all rounded-lg bg-surface-3 px-3 py-2 font-mono text-meta text-text-primary select-all">
                          {telegramCode}
                        </code>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            void copyText(telegramCode, () => {
                              setTelegramCopied(true);
                              window.setTimeout(() => setTelegramCopied(false), 2000);
                            })
                          }
                        >
                          {telegramCopied ? t("settings.copiedShort") : t("settings.copy")}
                        </Button>
                      </div>
                      {telegram.pendingCode ? (
                        <p className="mt-2 text-meta text-text-secondary">{t("tg.codePending")}</p>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="mt-3 flex gap-3">
                    {!telegram.linked ? (
                      <Button variant="primary" onClick={linkTelegram} disabled={telegramBusy}>
                        {t("tg.linkButton")}
                      </Button>
                    ) : (
                      <Button variant="outline" onClick={unlinkTelegram} disabled={telegramBusy}>
                        {t("tg.unlinkButton")}
                      </Button>
                    )}
                  </div>
                  {telegramActionError ? <ErrorState message={telegramActionError} className="mt-2" /> : null}
                </div>
              </Card>
            ) : null}

            {/* ── Notification settings (full width) ── */}
            <div id="section-notifications" className="mt-section-gap scroll-mt-24">
              <Card as="section" aria-label={t("settings.notifications")}>
                {/* Push Status Header */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control bg-accent-primary/12 text-accent-primary">
                      <Icon name="bell" size={18} />
                    </span>
                    <h2 className="font-display text-h2 font-semibold text-text-primary">
                      {t("settings.notifications")}
                    </h2>
                  </div>

                    <span
                      className={cx(
                        "inline-flex items-center gap-1.5 rounded-pill border px-3 py-1 text-caption font-semibold",
                        !push.isSupported
                          ? "border-border bg-surface-2 text-text-tertiary"
                          : notificationPermission === "denied"
                            ? "border-warning/40 bg-warning/12 text-warning"
                            : push.isSubscribed
                              ? "border-success/40 bg-success/12 text-success"
                              : "border-border bg-surface-2 text-text-secondary"
                      )}
                    >
                      <span
                        className={cx(
                          "h-2 w-2 rounded-full",
                          !push.isSupported
                            ? "bg-text-tertiary"
                            : notificationPermission === "denied"
                              ? "bg-warning"
                              : push.isSubscribed
                                ? "bg-success"
                                : "bg-text-tertiary"
                        )}
                        aria-hidden
                      />
                    <span>
                      {!push.isSupported
                        ? t("settings.pushBadgeUnsupported")
                        : notificationPermission === "denied"
                          ? t("settings.pushBadgeBlocked")
                          : push.isSubscribed
                            ? t("settings.pushBadgeEnabled")
                            : t("settings.pushBadgeDisabled")}
                    </span>
                  </span>
                </div>

                <div className="mt-4">
                  <p className="text-body text-text-secondary">
                    {!push.isSupported
                      ? t("settings.pushUnsupported")
                      : notificationPermission === "denied"
                        ? t("settings.pushBlockedHint")
                        : push.isSubscribed
                          ? t("settings.pushOn")
                          : t("settings.pushOff")}
                  </p>

                  {push.isSupported && notificationPermission !== "denied" ? (
                    <Button
                      variant={push.isSubscribed ? "outline" : "primary"}
                      onClick={() => void handlePushToggle()}
                      disabled={push.isLoading}
                      className="mt-3"
                    >
                      {push.isLoading
                        ? t("settings.pushLoading")
                        : push.isSubscribed
                          ? t("settings.pushDisable")
                          : t("settings.pushEnable")}
                    </Button>
                  ) : null}

                  {push.error ? <ErrorState message={push.error} className="mt-2" /> : null}
                </div>

                {!preferencesLoaded ? (
                  <div className="mt-4">
                    <LoadingSkeleton className="h-8 w-48" ariaLabel={t("settings.prefsLoading")} />
                  </div>
                ) : preferencesError ? (
                  <ErrorState message={preferencesError} onRetry={loadPreferences} className="mt-4" />
                ) : preferences ? (
                  <div className="mt-5 flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-4 rounded-card border border-border bg-surface-2/60 px-4 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-body font-semibold text-text-primary">{t("settings.allNotifications")}</p>
                        <p className="mt-0.5 text-meta text-text-secondary">{t("settings.masterDesc")}</p>
                      </div>
                      <Switch
                        checked={masterEnabled}
                        disabled={savingKey !== null}
                        onChange={(next) => void updatePreference("masterEnabled", next)}
                        label={t("settings.allNotifications")}
                      />
                    </div>

                    <ul
                      className={cx(
                        "divide-y divide-border overflow-hidden rounded-card border border-border bg-surface-1 transition-opacity duration-200",
                        !masterEnabled && "opacity-55"
                      )}
                    >
                      {PREFERENCE_ROWS.map((row) => (
                        <li key={row.key} className="flex items-center justify-between gap-3 px-4 py-3">
                          <div className="flex min-w-0 flex-1 items-center gap-3">
                            <span
                              className={cx(
                                "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control",
                                row.iconTone
                              )}
                            >
                              <Icon name={row.icon} size={17} />
                            </span>
                            <div className="min-w-0">
                              <p className="text-body font-medium text-text-primary">{t(row.labelKey)}</p>
                              <p className="mt-0.5 text-meta text-text-secondary">{t(row.descriptionKey)}</p>
                            </div>
                          </div>
                          <Switch
                            checked={preferences[row.key]}
                            disabled={!masterEnabled || savingKey !== null}
                            onChange={(next) => void updatePreference(row.key, next)}
                            label={t(row.labelKey)}
                          />
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </Card>
            </div>

            {/* ── Privacy, Data Export & Account Deletion Card ── */}
            <div id="section-account" className="mt-section-gap scroll-mt-24">
              <Card as="section" aria-label={t("settings.privacyTitle")}>
              <h2 className="font-display text-h2 font-semibold text-text-primary">
                {t("settings.privacyTitle")}
              </h2>
              <p className="mt-1 text-body text-text-secondary">{t("settings.privacyDesc")}</p>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
                <div className="min-w-0 flex-1">
                  <p className="text-body font-medium text-text-primary">{t("settings.exportTitle")}</p>
                  <p className="mt-0.5 text-meta text-text-secondary">{t("settings.exportDesc")}</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={exportingData}
                  onClick={() => void handleExportData()}
                >
                  {exportingData ? t("settings.exporting") : t("settings.exportBtn")}
                </Button>
              </div>

              <div className="mt-4 rounded-card border border-danger/40 bg-danger/5 p-4">
                <p className="text-meta font-bold uppercase tracking-wide text-danger">
                  {t("settings.dangerZone")}
                </p>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <p className="text-body font-medium text-text-primary">{t("settings.deleteTitle")}</p>
                    <p className="mt-0.5 text-meta text-text-secondary">{t("settings.deleteDesc")}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setDeleteConfirmInput("");
                      setDeleteModalOpen(true);
                    }}
                    className="border-danger/60 text-danger hover:bg-danger/10"
                  >
                    {t("settings.deleteBtn")}
                  </Button>
                </div>
              </div>
              </Card>
            </div>

            {/* ── Sticky Unsaved Profile Changes Bar ── */}
            {isProfileDirty ? (
              <div
                data-settings-dirty-bar=""
                className="sticky bottom-4 z-30 mt-section-gap flex flex-wrap items-center justify-between gap-3 rounded-card border border-accent-primary/40 bg-surface-1/95 px-4 py-3 shadow-lg backdrop-blur"
              >
                <span className="text-meta font-semibold text-text-primary">
                  {t("settings.unsavedProfile")}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={savingProfile}
                    onClick={resetProfileDraft}
                  >
                    {t("settings.discardChanges")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={savingProfile}
                    onClick={() => void saveProfile()}
                  >
                    {savingProfile ? t("settings.saving") : t("settings.save")}
                  </Button>
                </div>
              </div>
            ) : null}

            {/* ── Delete Account Confirmation Modal ── */}
            <Modal
              open={deleteModalOpen}
              onClose={() => {
                if (!deletingAccount) setDeleteModalOpen(false);
              }}
              title={t("settings.deleteModalTitle")}
              footer={
                <>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={deletingAccount}
                    onClick={() => setDeleteModalOpen(false)}
                  >
                    {t("common.cancel")}
                  </Button>
                  <Button
                    type="button"
                    disabled={!deleteReady || deletingAccount}
                    onClick={() => void handleDeleteAccount()}
                    className="bg-danger text-white hover:bg-danger/90"
                  >
                    {deletingAccount ? t("settings.deleting") : t("settings.deleteConfirmBtn")}
                  </Button>
                </>
              }
            >
              <div className="flex flex-col gap-3">
                <p className="text-body text-text-secondary">{t("settings.deleteModalDesc")}</p>
                <Input
                  id="delete-account-confirm"
                  label={t("settings.deleteTypePrompt", { word: deleteWord })}
                  value={deleteConfirmInput}
                  onChange={(e) => setDeleteConfirmInput(e.target.value)}
                  placeholder={deleteWord}
                  autoComplete="off"
                  className="text-[16px] sm:text-body"
                />
              </div>
            </Modal>
          </>
        );
      }}
    </PageShell>
  );
}
