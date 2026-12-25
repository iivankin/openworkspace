import { expect, test } from "playwright/test";

test("a link opens a page at its top, also after a dialog closed; Back finds the place", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "A phone's list of sections");
  // Short, so that the list scrolls.
  await page.setViewportSize({ width: 390, height: 460 });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Open the demo as an administrator" })
    .click();
  await expect(page.getByRole("navigation", { name: "Apps" })).toBeVisible();
  await page.goto("/admin");

  const sheet = page.getByRole("main");

  const branding = page
    .getByRole("navigation", { name: "Administration" })
    .getByRole("link", { name: "Branding" });

  const scrolled = () => sheet.evaluate((element) => element.scrollTop);
  const title = page.getByRole("heading", { name: "Branding" });

  await expect(branding).toBeVisible();
  await sheet.evaluate((element) => element.scrollTo(0, 40));
  await expect.poll(scrolled).toBe(40);
  await branding.click();
  await expect(title).toBeVisible();
  expect(await scrolled()).toBe(0);

  // Closing the dialog goes Back, to the page it was over.
  await page.getByRole("button", { name: "Edit" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel" })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("link", { name: "Administration" }).click();
  await expect(branding).toBeVisible();
  expect(await scrolled()).toBe(0);

  await sheet.evaluate((element) => element.scrollTo(0, 40));
  await expect.poll(scrolled).toBe(40);
  await branding.click();
  await expect(title).toBeVisible();
  await page.goBack();
  await expect(branding).toBeVisible();
  await expect.poll(scrolled).toBe(40);
});
