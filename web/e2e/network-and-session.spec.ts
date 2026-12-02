import { test, expect } from "@playwright/test";

test("offline banner appears when offline and clears after coming back online", async ({ page, context }) => {
  await page.goto("/login", { waitUntil: "networkidle" });
  await expect(page.getByTestId("network-status-banner")).toHaveCount(0);

  await context.setOffline(true);
  const banner = page.getByTestId("network-status-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute("data-network-state", "offline");

  await context.setOffline(false);
  await expect(banner).toHaveAttribute("data-network-state", "restored");
  await expect(banner).toHaveCount(0, { timeout: 6000 });
});

for (const theme of ["light", "dark"] as const) {
  test(`/login?reason=expired renders session-expired notice in ${theme} mode`, async ({ page }) => {
    await page.addInitScript((t) => {
      window.localStorage.setItem("hamame_theme", t);
    }, theme);

    await page.goto("/login?reason=expired", { waitUntil: "networkidle" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

    const notice = page.getByTestId("session-expired-banner");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(/expir/i);
  });
}
