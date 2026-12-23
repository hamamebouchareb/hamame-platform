"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ApiError, apiFetch } from "@/lib/api";
import { getOrCreateDeviceId, REVOKED_DEVICE_SESSION_KEY } from "@/lib/device-id";
import { clearApiResourceCache } from "@/lib/useApiResource";

const STORAGE_KEY = "hamame_auth";
const VISIBILITY_CHECK_THROTTLE_MS = 20_000;

export interface AuthUser {
  id: string;
  email: string | null;
  phone: string | null;
  fullName: string;
  facultyId: string | null;
  yearId: string | null;
  university: string | null;
  wilaya: string | null;
  profilePhotoUrl: string | null;
  uiLanguage: string;
  theme: string;
  status: string;
  createdAt: string;
  // ISO timestamps from GET /api/users/me (null until verified). Backend added
  // these to the auth/profile payloads with the email-verification build; sessions
  // stored before that have neither key, so every reader must normalize with ?? null.
  emailVerifiedAt: string | null;
  phoneVerifiedAt: string | null;
  referralCode?: string | null;
  // Role names from GET /api/users/me. Login/register don't return roles, so after
  // auth we always follow up with /users/me to populate this (and on hydrate when
  // a stored session is missing it, e.g. sessions saved before roles existed).
  roles: string[];
}

interface AuthResponse {
  accessToken: string;
  user: Omit<AuthUser, "roles"> & { roles?: string[] };
}

interface StoredAuth {
  token: string;
  user: AuthUser;
}

export interface RegisterInput {
  email?: string;
  phone?: string;
  password: string;
  fullName: string;
  deviceId?: string;
}

export interface LoginInput {
  email?: string;
  phone?: string;
  password: string;
  forceTakeover?: boolean;
  deviceId?: string;
}

export interface GoogleTakeoverInput {
  takeoverToken: string;
  deviceId?: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  isHydrated: boolean;
  login: (input: LoginInput) => Promise<void>;
  register: (input: RegisterInput) => Promise<void>;
  confirmGoogleTakeover: (input: GoogleTakeoverInput) => Promise<void>;
  /** Adopt an externally-issued access token (Google OAuth callback handoff):
      validates it against GET /users/me before storing anything. */
  loginWithToken: (accessToken: string) => Promise<AuthUser>;
  logout: () => void;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

// NOTE: localStorage is a pragmatic MVP choice for persisting the session across
// page refreshes — it is NOT the most secure long-term option (httpOnly cookies would
// protect the token from XSS-based theft). This can be revisited later purely on the
// frontend, without any backend changes, since the backend only cares about the
// Authorization header.
function readStoredAuth(): StoredAuth | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredAuth;
    if (!parsed.token || !parsed.user) return null;
    // Older sessions may lack `roles` or the verification timestamps — normalize
    // so callers can always read an array / null respectively.
    return {
      token: parsed.token,
      user: {
        ...parsed.user,
        roles: Array.isArray(parsed.user.roles) ? parsed.user.roles : [],
        emailVerifiedAt: parsed.user.emailVerifiedAt ?? null,
        phoneVerifiedAt: parsed.user.phoneVerifiedAt ?? null,
        profilePhotoUrl: parsed.user.profilePhotoUrl ?? null,
      },
    };
  } catch {
    return null;
  }
}

function writeStoredAuth(auth: StoredAuth) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(auth));
}

function clearStoredAuth() {
  window.localStorage.removeItem(STORAGE_KEY);
}

/**
 * Login/register responses don't include roles. After we have a token in
 * localStorage (apiFetch reads it from there), fetch GET /users/me for the
 * roles-inclusive profile and merge it onto the auth user.
 */
async function fetchProfileWithRoles(fallbackUser: Omit<AuthUser, "roles"> & { roles?: string[] }): Promise<AuthUser> {
  try {
    const profile = await apiFetch<AuthUser>("/users/me");
    return {
      ...fallbackUser,
      ...profile,
      roles: Array.isArray(profile.roles) ? profile.roles : [],
    };
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      throw err;
    }
    // Profile fetch failed (network blip, etc.) — keep the auth session usable
    // without roles rather than failing login entirely. Role-gated UI will simply
    // hide until the next successful hydrate/login.
    return { ...fallbackUser, roles: Array.isArray(fallbackUser.roles) ? fallbackUser.roles : [] };
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isHydrated, setIsHydrated] = useState(false);
  const lastVisibilityCheckRef = useRef<number>(0);

  // Reading localStorage (an external system unavailable during SSR) and syncing it
  // into React state on mount is exactly what this effect is for, so the direct
  // setState calls below are intentional rather than something to lift into render.
  useEffect(() => {
    let cancelled = false;

    async function hydrate() {
      const stored = readStoredAuth();
      if (!stored) {
        if (!cancelled) setIsHydrated(true);
        return;
      }

      // Apply stored session and mark hydrated immediately so pages render and fire
      // their data requests in parallel instead of blocking behind GET /users/me.
      setUser(stored.user);
      setToken(stored.token);
      setIsHydrated(true);

      // Revalidate /users/me in the background so revoked/suspended sessions or
      // updated roles are reflected without introducing a page-load waterfall.
      try {
        const profile = await fetchProfileWithRoles(stored.user);
        if (!cancelled && readStoredAuth()?.token === stored.token) {
          setUser(profile);
          writeStoredAuth({ token: stored.token, user: profile });
        }
      } catch {
        if (readStoredAuth()?.token === stored.token) {
          clearStoredAuth();
          clearApiResourceCache();
          if (!cancelled) {
            setUser(null);
            setToken(null);
          }
        }
      }
    }

    void hydrate();
    return () => {
      cancelled = true;
    };
  }, []);

  // Multi-tab sync: logging out or being kicked out in one tab immediately logs
  // out all other open tabs in the same browser.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== STORAGE_KEY) return;
      const stored = readStoredAuth();
      if (!stored) {
        setUser(null);
        setToken(null);
        clearApiResourceCache();
      } else {
        setToken(stored.token);
        setUser(stored.user);
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  // Visibility-change heartbeat: when returning to a tab while logged in
  // (throttled to at most once every 20 seconds), verify the session against
  // /users/me so a takeover from another device is detected immediately.
  useEffect(() => {
    if (typeof document === "undefined" || !token) return;
    const handleVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastVisibilityCheckRef.current < VISIBILITY_CHECK_THROTTLE_MS) return;
      lastVisibilityCheckRef.current = now;

      const stored = readStoredAuth();
      if (!stored) {
        setUser(null);
        setToken(null);
        clearApiResourceCache();
        return;
      }

      void apiFetch<AuthUser>("/users/me")
        .then((profile) => {
          if (readStoredAuth()?.token === stored.token) {
            const merged: AuthUser = {
              ...stored.user,
              ...profile,
              roles: Array.isArray(profile.roles) ? profile.roles : [],
            };
            setUser(merged);
            writeStoredAuth({ token: stored.token, user: merged });
          }
        })
        .catch((err: unknown) => {
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            if (err.status === 401 && err.code === "TOKEN_REVOKED") {
              try {
                const replacedBy =
                  typeof err.details?.replacedByDevice === "string" && err.details.replacedByDevice.trim()
                    ? err.details.replacedByDevice.trim()
                    : null;
                if (replacedBy) {
                  window.sessionStorage.setItem(REVOKED_DEVICE_SESSION_KEY, replacedBy);
                }
              } catch {
                // Ignore sessionStorage failures.
              }
            }
            if (readStoredAuth()?.token === stored.token) {
              clearStoredAuth();
            }
            clearApiResourceCache();
            setUser(null);
            setToken(null);
          }
        });
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [token]);

  const applyAuthResponse = useCallback(async (data: AuthResponse) => {
    clearApiResourceCache();
    // Normalize in case the backend predates the verification fields.
    const normalizedUser = {
      ...data.user,
      emailVerifiedAt: data.user.emailVerifiedAt ?? null,
      phoneVerifiedAt: data.user.phoneVerifiedAt ?? null,
      profilePhotoUrl: data.user.profilePhotoUrl ?? null,
    };
    // Persist the token first so the follow-up GET /users/me can authenticate.
    writeStoredAuth({
      token: data.accessToken,
      user: { ...normalizedUser, roles: Array.isArray(normalizedUser.roles) ? normalizedUser.roles : [] },
    });
    setToken(data.accessToken);

    const profile = await fetchProfileWithRoles(normalizedUser);
    setUser(profile);
    writeStoredAuth({ token: data.accessToken, user: profile });
  }, []);

  const login = useCallback(
    async (input: LoginInput) => {
      const deviceId = input.deviceId ?? getOrCreateDeviceId();
      const data = await apiFetch<AuthResponse>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ ...input, ...(deviceId ? { deviceId } : {}) }),
      });
      await applyAuthResponse(data);
    },
    [applyAuthResponse]
  );

  const register = useCallback(
    async (input: RegisterInput) => {
      const deviceId = input.deviceId ?? getOrCreateDeviceId();
      const data = await apiFetch<AuthResponse>("/auth/register", {
        method: "POST",
        body: JSON.stringify({ ...input, ...(deviceId ? { deviceId } : {}) }),
      });
      await applyAuthResponse(data);
    },
    [applyAuthResponse]
  );

  const confirmGoogleTakeover = useCallback(
    async (input: GoogleTakeoverInput) => {
      const deviceId = input.deviceId ?? getOrCreateDeviceId();
      const data = await apiFetch<AuthResponse>("/auth/google/confirm-takeover", {
        method: "POST",
        body: JSON.stringify({
          takeoverToken: input.takeoverToken,
          ...(deviceId ? { deviceId } : {}),
        }),
      });
      await applyAuthResponse(data);
    },
    [applyAuthResponse]
  );

  const loginWithToken = useCallback(async (accessToken: string): Promise<AuthUser> => {
    try {
      const rawProfile = await apiFetch<AuthUser>("/users/me", {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const profile: AuthUser = {
        ...rawProfile,
        roles: Array.isArray(rawProfile.roles) ? rawProfile.roles : [],
        emailVerifiedAt: rawProfile.emailVerifiedAt ?? null,
        phoneVerifiedAt: rawProfile.phoneVerifiedAt ?? null,
        profilePhotoUrl: rawProfile.profilePhotoUrl ?? null,
      };
      clearApiResourceCache();
      setToken(accessToken);
      setUser(profile);
      writeStoredAuth({ token: accessToken, user: profile });
      return profile;
    } catch {
      clearStoredAuth();
      clearApiResourceCache();
      setToken(null);
      setUser(null);
      throw new Error("External token rejected by /users/me.");
    }
  }, []);

  const logout = useCallback(() => {
    const activeToken = readStoredAuth()?.token ?? token;
    if (activeToken) {
      // Best-effort server logout BEFORE clearing local auth so the backend
      // clears active device state and increments tokenVersion cleanly.
      void apiFetch("/auth/logout", {
        method: "POST",
        headers: { Authorization: `Bearer ${activeToken}` },
        keepalive: true,
      }).catch(() => undefined);
    }
    setUser(null);
    setToken(null);
    clearStoredAuth();
    clearApiResourceCache();
  }, [token]);

  /** Re-reads GET /users/me into state + storage (e.g. after onboarding or
      settings saves). Auth mechanics untouched — same merge as login. */
  const refreshProfile = useCallback(async () => {
    const stored = readStoredAuth();
    if (!stored) return;
    try {
      const profile = await fetchProfileWithRoles(stored.user);
      setUser(profile);
      writeStoredAuth({ token: stored.token, user: profile });
    } catch {
      clearStoredAuth();
      clearApiResourceCache();
      setUser(null);
      setToken(null);
    }
  }, []);

  const value = useMemo(
    () => ({
      user,
      token,
      isHydrated,
      login,
      register,
      confirmGoogleTakeover,
      loginWithToken,
      logout,
      refreshProfile,
    }),
    [user, token, isHydrated, login, register, confirmGoogleTakeover, loginWithToken, logout, refreshProfile]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
