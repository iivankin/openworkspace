import { expect, test } from "playwright/test";

// A deploy removes the hashed chunks an open tab's code refers to: the tab
// reloads once for the new version's, and if the code is still missing the
// screen offers a reload instead of leaving the page blank.
test("a screen whose code is gone reloads once, then offers to reload", async ({
  page,
}, testInfo) => {
  // The profile settings screen's chunk, as a deploy removed it. The app
  // loads its screens' code before it first shows, so the chunk is missed
  // right after sign-in.
  const profileChunk = /\/assets\/profile-section-[^/]+\.js$/u;

  await page.route(profileChunk, (route) =>
    route.fulfill({ status: 404, body: "Not found" })
  );
  await page.goto("/");
  let reloads = 0;

  page.on("load", () => {
    reloads += 1;
  });
  await page
    .getByRole("button", { name: "Open the demo as an administrator" })
    .click();
  await expect(
    page.getByRole("heading", { name: /^Good \w+, Sam$/u })
  ).toBeVisible();
  // The first miss reloaded the page once; the second keeps it.
  await expect.poll(() => reloads).toBe(1);

  await page
    .getByRole("main")
    .getByRole("link", { name: /Account and settings/u })
    .click();

  // A phone lists the sections first.
  if (testInfo.project.name === "mobile") {
    await page
      .getByRole("navigation", { name: "Settings" })
      .getByRole("link", { name: "Profile" })
      .click();
  }

  await expect(
    page.getByRole("heading", { name: "A new version is available" })
  ).toBeVisible();
  expect(reloads).toBe(1);

  // The reload gets the code the server has now.
  await page.unroute(profileChunk);
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(
    page.getByRole("heading", { name: "Profile", exact: true })
  ).toBeVisible();
});
