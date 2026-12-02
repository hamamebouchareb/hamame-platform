import { test, expect } from "@playwright/test";

const MOCK_USER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "student@hamame.dz",
  phone: null,
  fullName: "Amine Benali",
  facultyId: "fac-1",
  yearId: "year-1",
  university: null,
  wilaya: "Alger",
  profilePhotoUrl: "avatar:stethoscope:indigo",
  uiLanguage: "fr",
  theme: "dark",
  status: "active",
  emailVerifiedAt: "2026-10-01T00:00:00.000Z",
  phoneVerifiedAt: null,
  roles: ["student_free"],
  createdAt: "2026-10-01T00:00:00.000Z",
};

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
] as const;

const THEMES = ["light", "dark"] as const;

for (const vp of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`/dashboard ${vp.name} (${vp.width}x${vp.height}) ${theme} mode — bell, friends, study grid, resume dismiss, per-widget retry`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error" && !msg.text().includes("500 (Internal Server Error)")) {
          console.log("CONSOLE ERROR:", msg.text());
          consoleErrors.push(msg.text());
        }
      });
      page.on("pageerror", (err) => pageErrors.push(err.message));

      let readinessAttempts = 0;

      await page.route("**/api/**", async (route) => {
        const url = new URL(route.request().url());
        const path = url.pathname.replace(/^\/api/, "");

        if (path === "/users/me") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ user: { ...MOCK_USER, theme } }),
          });
        }
        if (path === "/progress/me") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              streak: { currentStreakDays: 4, longestStreakDays: 7, lastActivityDate: "2026-12-02" },
              totalCompletedSessions: 3,
              accuracy: 78,
              averageScore: 76,
              recentActivity: [],
            }),
          });
        }
        if (path === "/progress/readiness") {
          readinessAttempts += 1;
          if (readinessAttempts === 1) {
            return route.fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({ error: { code: "TEMP_FAIL", message: "Temporary readiness error" } }),
            });
          }
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ insufficientData: false, score: 82, label: "On track", minAttemptsRequired: 3 }),
          });
        }
        if (path === "/ai/credits") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              remainingToday: 5,
              dailyAllowance: 5,
              purchasedCredits: 2,
              lowBalance: false,
              resetAt: "2026-12-03T00:00:00.000Z",
            }),
          });
        }
        if (path === "/reviews/due") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ items: [{ id: "rev-1", dueAt: "2026-12-02T12:00:00.000Z" }] }),
          });
        }
        if (path === "/subscriptions/me") {
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ subscription: null }) });
        }
        if (path === "/notifications/unread-count") {
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ unreadCount: 1 }) });
        }
        if (path === "/notifications") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              notifications: [
                {
                  id: "n-1",
                  category: "social",
                  title: "Demande d'ami",
                  body: "Sara veut vous ajouter.",
                  isRead: false,
                  readAt: null,
                  createdAt: "2026-12-02T12:00:00.000Z",
                },
              ],
              unreadCount: 1,
            }),
          });
        }
        if (path === "/friends") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              friends: [
                {
                  id: "22222222-2222-4222-8222-222222222222",
                  fullName: "Yacine Khelifi",
                  profilePhotoUrl: "avatar:dna:teal",
                  online: true,
                },
              ],
            }),
          });
        }
        if (path === "/friends/requests") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              requests: [
                {
                  userId: "33333333-3333-4333-8333-333333333333",
                  fullName: "Sara Mansouri",
                  profilePhotoUrl: "avatar:heart:rose",
                },
              ],
            }),
          });
        }
        if (path === "/friends/outgoing") {
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ requests: [] }) });
        }
        if (path === "/dms/conversations") {
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ conversations: [] }) });
        }
        if (path === "/notes" && route.request().method() === "GET") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              notes: [
                {
                  id: "note-1",
                  bodyText: "Revoir critères de Framingham",
                  tags: ["important"],
                  isFavorite: false,
                  questionId: null,
                  lessonId: null,
                  question: null,
                  lesson: null,
                  createdAt: "2026-12-02T10:00:00.000Z",
                  updatedAt: "2026-12-02T10:00:00.000Z",
                },
              ],
            }),
          });
        }
        if (path === "/notes/note-1" && route.request().method() === "PATCH") {
          const body = JSON.parse(route.request().postData() ?? "{}") as { bodyText?: string; isFavorite?: boolean; tags?: string[] };
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              note: {
                id: "note-1",
                bodyText: body.bodyText ?? "Revoir critères de Framingham",
                tags: body.tags ?? ["important"],
                isFavorite: body.isFavorite ?? false,
                questionId: null,
                lessonId: null,
                question: null,
                lesson: null,
                createdAt: "2026-12-02T10:00:00.000Z",
                updatedAt: "2026-12-02T10:05:00.000Z",
              },
            }),
          });
        }
        if (path === "/users/search") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              users: [
                {
                  id: "44444444-4444-4444-8444-444444444444",
                  fullName: "Karim Ziani",
                  profilePhotoUrl: "avatar:brain:violet",
                  relationship: "none",
                },
              ],
            }),
          });
        }
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) });
      });

      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.addInitScript(
        ({ t, user }) => {
          window.localStorage.setItem("hamame_theme", t);
          window.localStorage.setItem("hamame_auth", JSON.stringify({ token: "test-jwt-token", user: { ...user, theme: t } }));
          window.localStorage.setItem(
            "hamame_active_session",
            JSON.stringify({ id: "99999999-9999-4999-8999-999999999999", name: "Cardiologie QCM" })
          );
        },
        { t: theme, user: MOCK_USER }
      );

      await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme, { timeout: 15000 });
      await expect(page.getByTestId("study-space-grid")).toBeVisible({ timeout: 15000 });

      // 1. No horizontal overflow
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      expect(overflow).toBe(false);

      // 2. Study Space quick-action grid has all 6 links
      const grid = page.getByTestId("study-space-grid");
      await expect(grid).toBeVisible();
      for (const href of ["/qcm", "/faculties", "/revision", "/simulations", "/suivi", "/notes"]) {
        await expect(grid.locator(`a[href="${href}"]`)).toBeVisible();
      }

      // 3. Dismiss local active session on ResumeBar
      const dismissBtn = page.getByTestId("resume-dismiss");
      await expect(dismissBtn).toBeVisible();
      await dismissBtn.click();
      await expect(dismissBtn).toHaveCount(0);
      const storedSession = await page.evaluate(() => window.localStorage.getItem("hamame_active_session"));
      expect(storedSession).toBeNull();

      // 4. Per-widget retry on readiness without full page reload
      await page.evaluate(() => {
        (window as unknown as { __noReloadMarker?: boolean }).__noReloadMarker = true;
      });
      await page.getByRole("button", { name: /Réessayer|Retry/i }).first().click();
      await expect(page.getByText("82").first()).toBeVisible();
      const markerPreserved = await page.evaluate(
        () => (window as unknown as { __noReloadMarker?: boolean }).__noReloadMarker === true
      );
      expect(markerPreserved).toBe(true);

      // 5. NotificationsBell opens inside viewport without clipping, and Escape closes it
      const bellBtn = page.locator('button[aria-haspopup="menu"]').first();
      await bellBtn.click();
      const panel = page.getByTestId("notifications-panel");
      await expect(panel).toBeVisible();
      const box = await panel.boundingBox();
      expect(box).not.toBeNull();
      if (box) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
      }
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);

      // 6. FriendsPanel search works and shows avatar/result
      const searchInput = page.locator("#friend-search");
      await searchInput.fill("Karim");
      await expect(page.getByText("Karim Ziani")).toBeVisible();

      // 7. NotesDrawer opens full viewport height (not clipped by header backdrop-blur), edits, and closes cleanly
      await page.getByTestId("notes-drawer-button").click();
      const drawer = page.getByTestId("notes-drawer");
      await expect(drawer).toBeVisible();
      const drawerBox = await drawer.boundingBox();
      expect(drawerBox).not.toBeNull();
      if (drawerBox) {
        expect(drawerBox.height).toBeGreaterThanOrEqual(vp.width >= 1024 ? 800 : 700);
      }
      await expect(drawer.getByText("Revoir critères de Framingham")).toBeVisible();
      await drawer.getByRole("button", { name: /Modifier|Edit/i }).click();
      const textarea = drawer.locator("textarea");
      await textarea.fill("Note mise à jour");
      await drawer.getByRole("button", { name: /Enregistrer|Save/i }).click();
      await expect(drawer.getByText("Note mise à jour")).toBeVisible();

      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);

      // Reopen and close via backdrop click (desktop) or close button (mobile)
      await page.getByTestId("notes-drawer-button").click();
      await expect(drawer).toBeVisible();
      if (vp.width >= 1024) {
        await page.getByTestId("notes-drawer-backdrop").click({ position: { x: 5, y: 100 } });
      } else {
        await drawer.getByRole("button", { name: /Fermer|Close/i }).click();
      }
      await expect(drawer).toHaveCount(0);

      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    });
  }
}
