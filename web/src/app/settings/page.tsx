"use client";

import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { useTheme, type ThemeChoice } from "@/context/ThemeContext";
import type { I18nKey } from "@/lib/i18n";
import { useAuthedPage } from "@/lib/useAuthedPage";
import { useAuth } from "@/context/AuthContext";
import { apiFetch, ApiError } from "@/lib/api";
import { useApiResource } from "@/lib/useApiResource";
import { usePushSubscription } from "@/lib/usePushSubscription";
import { useToast } from "@/components/Toast";
import { AvatarPickerPanel, Button, Card, ErrorState, Input, LanguageToggle, LoadingSkeleton, PageShell, PrimaryTabs, Select } from "@/components";
import type { PushPreferences } from "@/lib/types";
import { WILAYAS } from "@/lib/wilayas";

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
      className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition disabled:opacity-50 ${
        checked ? "bg-accent-primary" : "bg-surface-3"
      }`}
    >
      <span
        className={`inline-block h-5 w-5 transform rounded-full bg-background transition ${
          checked ? "translate-x-5" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

const PREFERENCE_ROWS: { key: keyof PushPreferences; labelKey: I18nKey; descriptionKey: I18nKey }[] = [
  {
    key: "dailyGoalReminder",
    labelKey: "settings.prefDaily",
    descriptionKey: "settings.prefDailyDesc",
  },
  {
    key: "streakAtRisk",
    labelKey: "settings.prefStreak",
    descriptionKey: "settings.prefStreakDesc",
  },
  {
    key: "badgeEarned",
    labelKey: "settings.prefBadge",
    descriptionKey: "settings.prefBadgeDesc",
  },
];

interface FieldErrors {
  fullName?: string;
  phone?: string;
  facultyId?: string;
  yearId?: string;
  wilaya?: string;
}

export default function SettingsPage() {
  const { user, isHydrated, handleLogout } = useAuthedPage();
  // Reuses loginWithToken (the existing OAuth token-staging setter) to swap in
  // the fresh change-password token without logging out — reported per plan.
  const { loginWithToken, refreshProfile } = useAuth();
  const { t } = useLanguage();
  const { theme, setTheme } = useTheme();
  const toast = useToast();
  const push = usePushSubscription();
  const canFetch = isHydrated && !!user;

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

  /* ── Telegram relay ── */
  const [telegram, setTelegram] = useState<{ linked: boolean; pendingCode: boolean; deployed: boolean } | null>(null);
  const [telegramError, setTelegramError] = useState<string | null>(null);
  const [telegramBusy, setTelegramBusy] = useState(false);
  const [telegramCode, setTelegramCode] = useState<string | null>(null);
  const [telegramActionError, setTelegramActionError] = useState<string | null>(null);

  const loadTelegram = useCallback(async () => {
    setTelegramError(null);
    try {
      const data = await apiFetch<{ linked: boolean; pendingCode: boolean; deployed: boolean }>(
        "/users/me/telegram"
      );
      setTelegram(data);
    } catch (err) {
      setTelegramError(err instanceof ApiError ? err.message : t("tg.loadFailed"));
    }
  }, [t]);

  async function linkTelegram() {
    setTelegramActionError(null);
    setTelegramBusy(true);
    try {
      const data = await apiFetch<{ code: string; expiresAt: string; botCommand: string }>(
        "/users/me/telegram/link",
        { method: "POST" }
      );
      setTelegramCode(data.botCommand);
      await loadTelegram();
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
      await loadTelegram();
    } catch (err) {
      setTelegramActionError(err instanceof ApiError ? err.message : t("tg.unlinkFailed"));
    } finally {
      setTelegramBusy(false);
    }
  }

  /* ── Password change ── */
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordFieldErrors, setPasswordFieldErrors] = useState<{
    newPassword?: string;
    confirmPassword?: string;
  }>({});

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
      // The backend bumped the token version with the password: adopt the
      // returned token so this session keeps working past the next request.
      if (data.accessToken) {
        await loginWithToken(data.accessToken);
      }
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.success({ title: t("settings.passwordUpdated") });
    } catch {
      // Generic on purpose — the API rejects every failure mode with the same
      // PASSWORD_CHANGE_FAILED code so the UI must not reveal whether the current
      // password was wrong.
      setPasswordError(t("settings.passwordChangeError"));
    } finally {
      setChangingPassword(false);
    }
  }

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (canFetch && !preferencesLoaded) {
      loadPreferences();
    }
    if (canFetch) {
      void loadTelegram();
    }
  }, [canFetch, preferencesLoaded, loadPreferences, loadTelegram]);
  /* eslint-enable react-hooks/set-state-in-effect */

  async function updatePreference(key: keyof PushPreferences, value: boolean) {
    if (!preferences) return;
    const previous = preferences;
    setSavingKey(key);
    setPreferences({ ...preferences, [key]: value });
    setPreferencesError(null);
    try {
      const data = await apiFetch<{ preferences: PushPreferences }>("/push/preferences", {
        method: "PUT",
        body: JSON.stringify({ [key]: value }),
      });
      setPreferences(data.preferences);
    } catch (err) {
      setPreferences(previous);
      setPreferencesError(err instanceof ApiError ? err.message : t("settings.saveError"));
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
  const [facultyId, setFacultyId] = useState(user?.facultyId ?? "");

  const years = useApiResource<{ years: { id: string; label: string }[] }>(
    canFetch && facultyId ? `/faculties/${facultyId}/years` : null
  );
  const [yearId, setYearId] = useState(user?.yearId ?? "");

  // The fields above initialize from `user` once at mount, but `user` is null on
  // a hard reload until the localStorage hydration effect lands, and changes
  // again after refreshProfile() below. Adjust state in RENDER (React's
  // documented "adjusting state when a prop changes" pattern — a setState
  // effect here fails the react-hooks lint rule and cascades renders): before
  // this, forms initialized empty on reload and a save there sent "" → null,
  // silently wiping faculty/year/wilaya server-side.
  const identityNow = [
    user?.id ?? "",
    user?.fullName ?? "",
    user?.phone ?? "",
    user?.facultyId ?? "",
    user?.yearId ?? "",
    user?.wilaya ?? "",
  ].join("|");
  const [identityLast, setIdentityLast] = useState<string | null>(null);
  if (user && identityNow !== identityLast) {
    setIdentityLast(identityNow);
    setFullName(user.fullName ?? "");
    setPhone(user.phone ?? "");
    setFacultyId(user.facultyId ?? "");
    setYearId(user.yearId ?? "");
    setWilaya(user.wilaya ?? "");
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
      if (fullName.trim() !== user?.fullName) body.fullName = fullName.trim();
      if (phoneClean !== (user?.phone ?? "")) body.phone = phoneClean || null;
      if (facultyId !== user?.facultyId) body.facultyId = facultyId || null;
      if (yearId !== user?.yearId) body.yearId = yearId || null;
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
      // The PUT only mutates the DB row — the cached session identity in
      // localStorage that /profile, the header avatar, and even a reloaded
      // page display stayed stale until logout without this refresh.
      // refreshProfile exists precisely for post-save syncing.
      await refreshProfile();
      toast.success({ title: t("settings.profileUpdated") });
    } catch (err) {
      // Known profile-save failures get FR/EN copy; anything else (network,
      // unexpected server states) keeps the raw server message as before.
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

  const masterEnabled = preferences?.masterEnabled ?? true;

  return (
    <PageShell
      user={user}
      isHydrated={isHydrated}
      onLogout={handleLogout}
      width="content"
      title={t("nav.settings")}
      loadingLabel={t("common.loadingMore")}
    >
      {(authed) => (
      <>
        <div className="mt-section-gap grid gap-section-gap lg:grid-cols-2">
          {/* ── Avatar customization card ── */}
          <Card as="section" aria-label={t("avatar.modalTitle")} className="lg:col-span-2">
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

          {/* ── Personal info card ── */}
          <Card as="section" aria-label={t("settings.personalInfo")}>
            <h2 className="font-display text-h2 font-semibold text-text-primary">{t("settings.personalInfo")}</h2>

            <div className="mt-4 flex flex-col gap-4">
              {/* Full name */}
              <Input
                id="fullName"
                label={t("settings.fullName")}
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                error={profileErrors.fullName}
              />

              {/* Email (read-only) */}
              <Input
                id="email"
                label={t("settings.email")}
                type="email"
                value={authed.email ?? "—"}
                readOnly
                hint={t("settings.emailReadonly")}
                className="opacity-60 cursor-not-allowed"
              />

              {/* Phone (editable as of the profile-edit fix; server maps the
                  PHONE_IN_USE clash the field error toasts cover) */}
              <Input
                id="phone"
                label={t("settings.phone")}
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                error={profileErrors.phone}
                hint={t("settings.phoneHint")}
              />

              {/* Faculty */}
              <Select
                id="facultyId"
                label={t("settings.faculty")}
                value={facultyId}
                onChange={(e) => { setFacultyId(e.target.value); setYearId(""); }}
              >
                <option value="">{t("settings.none")}</option>
                {faculties.data?.faculties
                  .filter((f) => f.slug.startsWith("fac-"))
                  .map((f) => (
                    <option key={f.id} value={f.id}>{f.name}</option>
                  ))}
              </Select>

              {/* Year */}
              <Select
                id="yearId"
                label={t("settings.year")}
                value={yearId}
                onChange={(e) => setYearId(e.target.value)}
                disabled={!facultyId}
                hint={!facultyId ? t("settings.needFaculty") : undefined}
              >
                <option value="">{t("settings.none")}</option>
                {years.data?.years.map((y) => (
                  <option key={y.id} value={y.id}>{y.label}</option>
                ))}
              </Select>

              {/* Wilaya */}
              <Select
                id="wilaya"
                label={t("settings.wilaya")}
                value={wilaya}
                onChange={(e) => setWilaya(e.target.value)}
              >
                <option value="">{t("settings.none")}</option>
                {WILAYAS.map((w) => (
                  <option key={w} value={w}>{w}</option>
                ))}
              </Select>

              <Button width="full-mobile" onClick={saveProfile} disabled={savingProfile} className="mt-2">
                {savingProfile ? t("settings.saving") : t("settings.save")}
              </Button>
            </div>
          </Card>

          {/* ── Password change card ── */}
          <Card as="section" aria-label={t("settings.passwordTitle")}>
            <h2 className="font-display text-h2 font-semibold text-text-primary">{t("settings.passwordTitle")}</h2>

            <div className="mt-4 flex flex-col gap-3">
              <Input
                id="current-password"
                label={t("settings.currentPassword")}
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
              />
              <Input
                id="new-password"
                label={t("settings.newPassword")}
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  if (passwordFieldErrors.newPassword) {
                    setPasswordFieldErrors((prev) => ({ ...prev, newPassword: undefined }));
                  }
                }}
                error={passwordFieldErrors.newPassword}
                hint={passwordFieldErrors.newPassword ? undefined : t("settings.minLength")}
              />
              <Input
                id="confirm-password"
                label={t("settings.confirmPassword")}
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (passwordFieldErrors.confirmPassword) {
                    setPasswordFieldErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                  }
                }}
                error={passwordFieldErrors.confirmPassword}
              />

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

          {/* ── Language card ── */}
          <Card as="section" aria-label={t("language.label")}>
            <h2 className="font-display text-h2 font-semibold text-text-primary">{t("language.label")}</h2>
            <p className="mt-1 text-body text-text-secondary">{t("settings.languageDesc")}</p>
            <div className="mt-4">
              <LanguageToggle />
            </div>
          </Card>

          {/* ── Theme card ── */}
          <Card as="section" aria-label={t("theme.label")}>
            <h2 className="font-display text-h2 font-semibold text-text-primary">{t("theme.label")}</h2>
            <p className="mt-1 text-body text-text-secondary">{t("theme.desc")}</p>
            <div className="mt-4">
              <PrimaryTabs
                tabs={[
                  { id: "light", label: t("theme.light") },
                  { id: "dark", label: t("theme.dark") },
                  { id: "system", label: t("theme.system") },
                ]}
                activeId={theme}
                onChange={(id) => setTheme(id as ThemeChoice)}
                ariaLabel={t("theme.label")}
              />
            </div>
          </Card>
        </div>

        {/* ── Telegram relay (full width) ── */}
        <Card as="section" aria-label={t("tg.title")} className="mt-section-gap">
          <h2 className="font-display text-h2 font-semibold text-text-primary">{t("tg.title")}</h2>
          <p className="mt-1 text-body text-text-secondary">{t("tg.desc")}</p>

          {telegramError ? (
            <ErrorState message={telegramError} onRetry={loadTelegram} className="mt-4" />
          ) : !telegram ? (
            <div className="mt-4">
              <LoadingSkeleton className="h-8 w-48" ariaLabel={t("common.loadingMore")} />
            </div>
          ) : telegram.deployed ? (
            <div className="mt-4">
              <p className="text-body text-text-secondary">
                {telegram.linked ? t("tg.linked") : t("tg.notLinked")}
              </p>
              {telegramCode ? (
                <div className="mt-3 rounded-2xl border border-border bg-surface-2 p-4">
                  <p className="text-meta font-medium text-text-primary">{t("tg.codeIssued")}</p>
                  <p className="mt-1 text-body text-text-secondary">{t("tg.linkedCode")}</p>
                  <code className="mt-2 block break-all rounded-lg bg-surface-3 px-3 py-2 font-mono text-meta text-text-primary select-all">
                    {telegramCode}
                  </code>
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
          ) : (
            <p className="mt-4 text-body text-text-secondary">{t("tg.notDeployed")}</p>
          )}
        </Card>

        {/* ── Notification settings (full width) ── */}
        <Card as="section" aria-label={t("settings.notifications")} className="mt-section-gap">
          <h2 className="font-display text-h2 font-semibold text-text-primary">{t("settings.notifications")}</h2>

          <div className="mt-4">
            <p className="text-body text-text-secondary">
              {push.isSupported
                ? push.isSubscribed
                  ? t("settings.pushOn")
                  : t("settings.pushOff")
                : t("settings.pushUnsupported")}
            </p>

            {push.isSupported && (
              <Button
                variant={push.isSubscribed ? "outline" : "primary"}
                onClick={push.isSubscribed ? push.unsubscribe : push.subscribe}
                disabled={push.isLoading}
                className="mt-3"
              >
                {push.isLoading ? t("settings.pushLoading") : push.isSubscribed ? t("settings.pushDisable") : t("settings.pushEnable")}
              </Button>
            )}

            {push.error ? <ErrorState message={push.error} className="mt-2" /> : null}
          </div>

          {!preferencesLoaded ? (
            <div className="mt-4">
              <LoadingSkeleton className="h-8 w-48" ariaLabel={t("settings.prefsLoading")} />
            </div>
          ) : preferencesError ? (
            <ErrorState message={preferencesError} onRetry={loadPreferences} className="mt-4" />
          ) : preferences ? (
            <div className="mt-4">
              <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
                <div>
                  <p className="text-body font-medium text-text-primary">{t("settings.allNotifications")}</p>
                  <p className="mt-0.5 text-meta text-text-secondary">{t("settings.masterDesc")}</p>
                </div>
                <Switch
                  checked={masterEnabled}
                  disabled={savingKey === "masterEnabled"}
                  onChange={(next) => updatePreference("masterEnabled", next)}
                  label={t("settings.allNotifications")}
                />
              </div>

              <ul className="mt-4 flex flex-col gap-4">
                {PREFERENCE_ROWS.map((row) => (
                  <li key={row.key} className="flex items-center justify-between gap-4 border-t border-border pt-4">
                    <div className={!masterEnabled ? "opacity-50" : undefined}>
                      <p className="text-body font-medium text-text-primary">{t(row.labelKey)}</p>
                      <p className="mt-0.5 text-meta text-text-secondary">{t(row.descriptionKey)}</p>
                    </div>
                    <Switch
                      checked={preferences[row.key]}
                      disabled={!masterEnabled || savingKey === row.key}
                      onChange={(next) => updatePreference(row.key, next)}
                      label={t(row.labelKey)}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Card>
      </>
      )}
    </PageShell>
  );
}
