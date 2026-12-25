import { expect, test } from "playwright/test";

import { openDemoMail } from "./demo.ts";

/** What scrolls where: only a real browser lays it out. */

test.beforeEach(async ({ page }) => {
  await openDemoMail(page);
});

test("a reply opened from the top of a conversation comes into view", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "a phone keeps the reply above its keyboard itself");
  await page.setViewportSize({ width: 1280, height: 480 });
  await page
    .getByRole("button", { name: /^Open Intro: design systems meetup/u })
    .click();

  const conversation = page.getByRole("region", {
    name: "Conversation",
    exact: true,
  });

  await conversation
    .getByRole("article")
    .first()
    .getByRole("button", { name: /^Reply/u })
    .first()
    .click();

  const reply = page.getByRole("region", { name: "Reply", exact: true });
  const send = reply.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeInViewport({ ratio: 1 });

  // Scrolled away, typing brings the text back.
  const body = reply.getByRole("textbox", { name: "Reply", exact: true });
  await body.focus();
  await page.setViewportSize({ width: 1280, height: 300 });
  await conversation.hover();
  await page.mouse.wheel(0, -5000);
  await expect(body).not.toBeInViewport();
  await page.keyboard.type("See you there");
  await expect(body).toBeInViewport();

  await reply.getByRole("button", { name: "Discard reply" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Discard reply" })
    .click();
});

test("another list starts at its top, and the wheel scrolls the folder strip", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "a phone has no wheel, and its page scrolls the list");
  await page.setViewportSize({ width: 1280, height: 360 });
  const list = page.getByRole("region", { name: "Conversation list" });
  const rows = list.getByRole("button", { name: /^Open /u });
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows.first()).not.toBeInViewport();
  await list.getByRole("button", { name: "Unread", exact: true }).click();
  await expect(rows.first()).toBeInViewport({ ratio: 1 });

  const last = page
    .getByRole("navigation", { name: "Folders" })
    .getByRole("link", { name: /^Pitch Decks/u });

  await expect(last).not.toBeInViewport();
  await page.getByRole("navigation", { name: "Folders" }).hover();
  await page.mouse.wheel(0, 600);
  await expect(last).toBeInViewport();
});

test("many recipients leave the message room, and a paste its last address in sight", async ({
  page,
}) => {
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  // A phone with its keyboard up.
  await page.setViewportSize({ width: 390, height: 430 });
  const to = composer.getByRole("combobox", { name: "To recipients" });

  const addresses = Array.from(
    { length: 12 },
    (_, i) => `a.rather.long.address.${i}@partner.example`
  );

  await to.evaluate((input, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    input.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      })
    );
  }, addresses.join(", "));
  await expect(
    composer.getByRole("button", { name: `Remove ${addresses[11]}` })
  ).toBeInViewport();
  await expect(to).toBeInViewport();

  await composer.getByRole("button", { name: "Cc", exact: true }).click();
  await expect(
    composer.getByRole("combobox", { name: "Cc recipients" })
  ).toBeFocused();

  const body = composer.getByRole("textbox", { name: "Message body" });
  await body.click();
  await page.keyboard.type("One\nTwo\nThree");
  await expect(body.getByText("Three")).toBeInViewport();
  await expect(
    composer.getByRole("button", { name: "Send", exact: true })
  ).toBeInViewport({ ratio: 1 });
});
