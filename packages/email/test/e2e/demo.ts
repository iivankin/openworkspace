import { expect } from "playwright/test";
import type { Locator, Page } from "playwright/test";
import { z } from "zod";

/**
 * Signs in to the seeded demo as its administrator, which lands in Mail (with
 * mail alone Home has too little to show), and opens Mail from the rail: the personal mailbox's Inbox.
 */
export async function openDemoMail(page: Page) {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Open the demo as an administrator" })
    .click();
  await page
    .getByRole("navigation", { name: "Apps" })
    .getByRole("link", { name: "Mail", exact: true })
    .click();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal$/u);
}

/**
 * Searches mail as a person does: the rail's Search (a phone's search
 * circle) opens the finder, its Mail scope leads with "Show all mail
 * results", and Enter opens the open folder's list filtered by `words`.
 */
export async function searchMail(page: Page, words: string) {
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const finder = page.getByRole("combobox", { name: "Search" });
  await finder.fill(words);
  await page
    .getByRole("group", { name: "Search in" })
    .getByRole("button", { name: "Mail" })
    .click();
  await expect(
    page.getByRole("option", { name: /^Show all mail results/u })
  ).toHaveAttribute("data-highlighted", "");
  await finder.press("Enter");
  await expect(finder).toBeHidden();
  await expect(
    page.getByText(`Results for “${words}”`, { exact: true })
  ).toBeVisible();
}

const conversationPlace = z.object({
  mailboxState: z.string(),
  folderId: z.string().nullable(),
});

/**
 * The personal mailbox's demo conversations that start in the Inbox and
 * that a demo sign-in doesn't put back (it resets only those the security
 * actions move).
 */
const INBOX_CONVERSATIONS = [
  "conv_demo_launch",
  "conv_demo_offsite",
  "conv_demo_edgeworks",
  "conv_demo_favour",
  "conv_demo_meetup",
];

/**
 * Puts the demo's Inbox conversations a test moved back in the Inbox, so a
 * failure doesn't take them from the tests after it (the run shares one
 * stack). For `test.afterEach`; does nothing before a sign-in.
 */
export async function restoreDemoInbox(page: Page) {
  const mailboxId = "mbx_demo_personal";

  for (const id of INBOX_CONVERSATIONS) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one conversation after another keeps each move's version check simple
    const response = await page.request.get(
      `/api/mail/conversations/${id}?mailboxId=${mailboxId}`
    );

    if (!response.ok()) continue;

    // oxlint-disable-next-line eslint/no-await-in-loop -- see above
    const place = conversationPlace.parse(await response.json());

    if (place.mailboxState === "active" && place.folderId === null) continue;

    // oxlint-disable-next-line eslint/no-await-in-loop -- see above
    const moved = await page.request.patch(
      `/api/mail/conversations/bulk?mailboxId=${mailboxId}`,
      {
        data: {
          type: "update",
          sourceFolderId:
            place.mailboxState === "active"
              ? (place.folderId ?? "inbox")
              : place.mailboxState,
          conversationIds: [id],
          update: { mailboxState: "active", folderId: null },
        },
      }
    );

    expect(moved.ok(), `${id} goes back to the Inbox`).toBe(true);
  }
}

/** A file to pick, as Playwright's `setFiles` takes one. */
type PickedFile = { name: string; mimeType: string; buffer: Buffer };

/**
 * Attaches files from a composer (`scope`, the window or the reply) as the
 * person does: Add attachments → This device, then the system file picker.
 */
export async function attachFiles(
  scope: Locator,
  files: PickedFile | PickedFile[]
) {
  const page = scope.page();
  const chooser = page.waitForEvent("filechooser");
  await scope.getByRole("button", { name: "Add attachments" }).click();
  await page.getByRole("menuitem", { name: "This device" }).click();
  await (await chooser).setFiles(files);
}

/** Puts images in the text from the toolbar's Insert inline image. */
export async function insertImages(
  scope: Locator,
  files: PickedFile | PickedFile[]
) {
  const chooser = scope.page().waitForEvent("filechooser");
  await scope.getByRole("button", { name: "Insert inline image" }).click();
  await (await chooser).setFiles(files);
}
