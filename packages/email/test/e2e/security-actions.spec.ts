import { expect, test } from "playwright/test";
import type { Page } from "playwright/test";

import { openDemoMail } from "./demo.ts";

/**
 * Safety actions that read the seeded messages' safety facts (newsletters,
 * suspicious senders) or scroll a phone's dialog. The menus, block dialogs,
 * workspace blocks and members' rights are Play tests
 * (test/play/security-actions.play.test.ts).
 */

async function openDemo(page: Page) {
  await openDemoMail(page);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
}

async function openConversation(page: Page, subject: string) {
  await page.getByRole("button", { name: `Open ${subject}` }).click();
  await expect(
    page
      .getByRole("region", { name: "Conversation" })
      .getByRole("heading", { name: subject })
  ).toBeVisible();
}

test("unsubscribes from a newsletter with RFC 8058 one-click", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Unsubscribe is covered once");
  await openDemo(page);
  await openConversation(page, "Issue 341 — tools for thought");
  const message = page.locator('[data-message-id="msg_demo_05"]');
  await message
    .getByRole("button", { name: "Unsubscribe", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: /^Unsubscribe from/u });
  await expect(
    dialog.getByText("Unsubscribe from Margin Notes?")
  ).toBeVisible();
  await expect(dialog).toContainText("weekly.margin-notes.example");
  await dialog.getByRole("button", { name: "Unsubscribe" }).click();
  await expect(
    page.getByText("Unsubscribed from Margin Notes", { exact: true })
  ).toBeVisible();
  await expect(message.getByTestId("unsubscribed-label")).toHaveText(
    /^Unsubscribed on /u
  );
  await expect(
    message.getByRole("button", { name: "Unsubscribe", exact: true })
  ).toHaveCount(0);
});

test("reports spam from a suspicious message", async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Spam reports are covered once"
  );
  await openDemo(page);
  await openConversation(page, "Updated bank details for invoice INV-2207");
  const message = page.locator('[data-message-id="msg_demo_19"]');
  await expect(message.getByTestId("sender-security-banner")).toContainText(
    "Replies go to northwind.accounts@quickmail.example"
  );

  await message.getByRole("button", { name: "Reply to this message" }).click();
  await expect(page.getByTestId("reply-to-warning")).toContainText(
    "northwind.accounts@quickmail.example"
  );
  await page.getByRole("button", { name: "Discard reply" }).click();

  await message.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem", { name: /phishing/iu })).toHaveCount(
    0
  );
  await page.getByRole("menuitem", { name: "Report spam" }).click();
  await expect(
    page.getByText("Reported as spam", { exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Open Updated bank details for invoice INV-2207",
    })
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await openConversation(page, "Updated bank details for invoice INV-2207");
  await expect(message).toBeVisible();
});

test("creates a filter with several conditions from a message on a phone", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "Checks scrolling inside the mobile dialog");
  await openDemo(page);
  await openConversation(page, "Your October receipt");
  await page
    .locator('[data-message-id="msg_demo_18"]')
    .getByRole("button", { name: "More actions" })
    .click();
  await page
    .getByRole("menuitem", { name: "Filter messages like this" })
    .click();

  const dialog = page.getByRole("dialog", {
    name: "Filter messages like this",
  });

  async function addSubjectCondition(value: string) {
    const values = dialog.getByRole("textbox", { name: "Value" });
    const nextIndex = await values.count();

    await dialog
      .getByRole("button", { name: "Condition", exact: true })
      .click();
    await values.nth(nextIndex).fill(value);
  }

  await addSubjectCondition("receipt");
  await addSubjectCondition("October");
  await addSubjectCondition("invoice");

  // What is missing is far above the button: the refusal goes there.
  const name = dialog.getByRole("textbox", { name: "Name" });
  await name.fill("");
  await dialog.getByRole("button", { name: "Create rule" }).click();
  await expect(name).toBeFocused();
  await expect(name).toBeInViewport();
  await name.fill("Receipts");
  await dialog.getByRole("button", { name: "Create rule" }).click();
  await expect(page.getByText("Rule created", { exact: true })).toBeVisible();
});
