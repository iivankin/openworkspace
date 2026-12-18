import { expect, test } from "playwright/test";
import type { Page } from "playwright/test";

/** Records, from now on, whether a skeleton was ever on screen (laid out unseen does not count). */
async function watchSkeletons(page: Page) {
  await page.evaluate(() => {
    document.body.dataset.sawSkeleton = "no";

    const look = () => {
      const seen = [...document.querySelectorAll('[aria-busy="true"]')].some(
        (element) => element.checkVisibility({ visibilityProperty: true })
      );

      if (seen) document.body.dataset.sawSkeleton = "yes";
      requestAnimationFrame(look);
    };

    requestAnimationFrame(look);
  });
}

/** The sessions themselves: a Revoke button, or the empty state. */
const sessionsShown = (page: Page) =>
  page
    .getByRole("button", { name: /Revoke/u })
    .or(page.getByText("No active sessions"))
    .first();

async function openSessions(page: Page, mobile: boolean) {
  // A phone shows a section alone: its back link leads to the list.
  if (mobile) {
    await page.getByRole("link", { name: "Settings", exact: true }).click();
  }

  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("link", { name: "Sessions" })
    .click();
}

test("a section that loads quickly shows no skeleton, a slow one shows it", async ({
  page,
}, testInfo) => {
  const mobile = testInfo.project.name === "mobile";
  let delay = 60;

  await page.route("**/api/auth/sessions", async (route) => {
    await new Promise((resolve) => {
      setTimeout(resolve, delay);
    });
    await route.continue();
  });

  await page.goto("/");
  await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/auth/mock/login") && response.ok()
    ),
    page
      .getByRole("button", { name: "Open the demo as an administrator" })
      .click(),
  ]);
  await page.goto("/settings/profile");
  await expect(page.getByRole("heading", { name: "Profile" })).toBeVisible();

  // Within the placeholder delay: the sessions appear, with no skeleton first.
  await watchSkeletons(page);
  await openSessions(page, mobile);
  await expect(page.getByText("Where you're signed in")).toBeVisible();
  await expect(sessionsShown(page)).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-saw-skeleton", "no");

  // Past it, a fresh load shows the skeleton until the sessions come.
  delay = 1500;
  await page.goto("/settings/profile");
  await expect(page.getByRole("heading", { name: "Profile" })).toBeVisible();
  await watchSkeletons(page);
  await openSessions(page, mobile);
  await expect(page.locator("body")).toHaveAttribute(
    "data-saw-skeleton",
    "yes"
  );
  await expect(sessionsShown(page)).toBeVisible();
});
