import { required } from "@open-workspace/core/shared";
import { expect, test } from "playwright/test";
import type { Locator, Page, Route } from "playwright/test";
import { z } from "zod";

import {
  attachFiles,
  insertImages,
  openDemoMail,
  restoreDemoInbox,
  searchMail,
} from "./demo.ts";

/** Where the browser PUTs attachments locally: the mail bucket's presigned URLs on Alchemy's local S3 endpoint. */
const LOCAL_S3_PATH = "/cdn-cgi/local/r2/s3/";

// One stack serves the run: what a test moved goes back, even when it fails.
test.afterEach(({ page }) => restoreDemoInbox(page));

/** The mailboxes and the open mailbox's folders, above the list. */
function mailNavigation(page: Page) {
  return page.getByRole("navigation", { name: /^(Mailboxes|Folders)$/u });
}

/** Selects these conversations in the list, one click after another. */
async function selectConversations(page: Page, subjects: string[]) {
  for (const subject of subjects) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- clicks on one page are steps, taken in order
    await page.getByRole("button", { name: `Select ${subject}` }).click();
  }
}

/** A conversation as the API returns it: the fields these tests rewrite, every other field kept. */
const conversationBodySchema = z.looseObject({
  messages: z.array(z.looseObject({ id: z.string() })),
});

/** A read-state change the app posts. */
const readChangeSchema = z.object({ isRead: z.boolean() });

function folderButton(page: Page, name: string) {
  return mailNavigation(page).getByRole("link", {
    name: new RegExp(`^${name}`, "u"),
  });
}

/** Older, already-read messages start collapsed to a one-line summary. */
async function expandMessage(message: Locator) {
  await expect(message).toBeVisible();
  const toggle = message.getByRole("button", { name: /^Show message from/u });

  if (await toggle.isVisible()) await toggle.click();
}

test("opens the seeded inbox and reads a message", async ({ page }) => {
  await openDemoMail(page);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  await expect(
    page.getByText("The craft behind fast software", { exact: true })
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Open The craft behind fast software" })
    .click();
  await expect(
    page
      .getByRole("region", { name: "Conversation" })
      .getByRole("heading", { name: "The craft behind fast software" })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Delivery status: Delivered" })
  ).toBeVisible();

  // Older read messages start collapsed to a one-line summary.
  const olderMessage = page.locator('[data-message-id="msg_demo_01"]');
  await expandMessage(olderMessage);
  await expect(
    olderMessage.getByText("Here are the notes from our design review", {
      exact: false,
    })
  ).toBeVisible();
  await olderMessage
    .getByRole("button", { name: "Reply to this message" })
    .click();
  await expect(
    page.getByText("Replying to Kai Lindqvist", { exact: false })
  ).toBeVisible();
});

test("replying to another message asks before it replaces the reply", async ({
  page,
}) => {
  await openDemoMail(page);
  await page
    .getByRole("button", { name: "Open The craft behind fast software" })
    .click();

  const older = page.locator('[data-message-id="msg_demo_01"]');
  const newer = page.locator('[data-message-id="msg_demo_07"]');
  const body = page.getByRole("textbox", { name: "Reply" });

  const replyTo = async (message: Locator) => {
    await expandMessage(message);
    await message.getByRole("button", { name: /to this message$/u }).click();
  };

  const saved = (text: string) =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().includes("/api/mail/drafts/") &&
        (response.request().postData() ?? "").includes(text)
    );

  // An empty reply makes way without asking.
  await replyTo(newer);
  await expect(body).toBeVisible();
  await replyTo(older);
  await expect(page.getByText("Replying to Kai Lindqvist")).toBeVisible();

  await replyTo(newer);
  await expect(page.getByText("Replying to Kai Lindqvist")).toBeHidden();
  const first = saved("first reply text");
  await body.fill("first reply text");
  expect((await first).status()).toBe(200);

  const ask = page.getByRole("alertdialog", {
    name: "Discard your draft reply?",
  });

  await replyTo(older);
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toBeHidden();
  await expect(body).toHaveText("first reply text");

  await replyTo(older);
  await ask.getByRole("button", { name: "Discard draft" }).click();
  await expect(page.getByText("Replying to Kai Lindqvist")).toBeVisible();
  await expect(body).toHaveText("");

  // The conversation's one reply draft is this one now: it saves.
  const second = saved("second reply text");
  await body.fill("second reply text");
  const kept = await second;
  expect(kept.status()).toBe(200);
  await expect(page.getByText(/changed in another window/u)).toHaveCount(0);
  // Other tests reply in this conversation too.
  await page.request.delete(kept.url());
});

test("another reply action from the menu switches the open reply, keeping its text", async ({
  page,
}) => {
  await openDemoMail(page);
  await page
    .getByRole("button", { name: "Open Your Workers architecture review" })
    .click();

  const message = page.locator('[data-message-id="msg_demo_02"]');
  const body = page.getByRole("textbox", { name: "Reply" });

  const saved = (text: string) =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().includes("/api/mail/drafts/") &&
        (response.request().postData() ?? "").includes(text)
    );

  await message.getByRole("button", { name: "Reply to this message" }).click();
  const first = saved("menu reply text");
  await body.fill("menu reply text");
  expect((await first).status()).toBe(200);

  // The same draft takes the action: no second reply draft is made.
  await message.getByRole("button", { name: "More actions" }).click();
  await page
    .getByRole("menuitem", { name: "Reply all to this message" })
    .click();
  await expect(body).toHaveText("menu reply text");

  const next = saved("menu reply text, again");
  await body.fill("menu reply text, again");
  const kept = await next;
  expect(kept.status()).toBe(200);
  await expect(page.getByText(/changed in another window/u)).toHaveCount(0);
  await page.request.delete(kept.url());
});

test("a reply action asked again switches back after the reply's own picker", async ({
  page,
}) => {
  await openDemoMail(page);
  await page
    .getByRole("button", { name: "Open Your Workers architecture review" })
    .click();

  const message = page.locator('[data-message-id="msg_demo_02"]');
  const form = page.getByRole("region", { name: "Reply", exact: true });
  const mode = form.getByRole("button", { name: "Reply mode" });

  await message.getByRole("button", { name: "Reply to this message" }).click();
  await expect(mode).toHaveText(/^Reply$/u);
  await mode.click();
  await page.getByRole("menuitem", { name: /^Reply all/u }).click();
  await expect(mode).toHaveText(/Reply all/u);

  // The message's Reply asks again: the reply takes it, though it asked so before.
  await message.getByRole("button", { name: "Reply to this message" }).click();
  await expect(mode).toHaveText(/^Reply$/u);

  await form.getByRole("button", { name: "Discard reply" }).click();
});

test("a reply emptied after its first save is still blank to discard", async ({
  page,
}) => {
  await openDemoMail(page);
  await page
    .getByRole("button", { name: "Open Your Workers architecture review" })
    .click();

  const message = page.locator('[data-message-id="msg_demo_02"]');
  const form = page.getByRole("region", { name: "Reply", exact: true });
  const body = form.getByRole("textbox", { name: "Reply" });

  // Reply, not the message's default (Reply all).
  await message.getByRole("button", { name: "Reply to this message" }).click();

  let savedOnce = false;

  const saved = page.waitForResponse((r) => {
    const done =
      r.request().method() === "PUT" &&
      new URL(r.url()).pathname.startsWith("/api/mail/drafts/");

    savedOnce ||= done;

    return done;
  });

  // The conversation's page, read again after the save, holds the draft.
  const reread = page.waitForResponse(
    (r) =>
      savedOnce &&
      new URL(r.url()).pathname ===
        "/api/mail/conversations/conv_demo_edgeworks"
  );

  await body.fill("For a moment");
  expect((await saved).status()).toBe(200);
  await reread;
  await body.fill("");
  await form.getByRole("button", { name: "Discard reply" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(form).toHaveCount(0);
});

test("a conversation opens with its header where it stays", async ({
  page,
}) => {
  await openDemoMail(page);

  const row = page.getByRole("button", {
    name: "Open Friday launch checklist",
  });

  await expect(row).toBeVisible();

  // The conversation's response waits until the loading state is measured.
  let release = () => {};

  const held = new Promise<void>((resolve) => {
    release = resolve;
  });

  await page.route(
    "**/api/mail/conversations/conv_demo_kate?*",
    async (route) => {
      await held;
      await route.continue();
    }
  );

  const draftLists: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/mail/drafts") {
      draftLists.push(request.url());
    }
  });

  const loading = page.getByRole("region", { name: "Loading conversation" });

  const conversation = page.getByRole("region", {
    name: "Conversation",
    exact: true,
  });

  const heading = (scope: Locator) =>
    scope.getByRole("heading", { name: "Friday launch checklist" });

  const sender = (scope: Locator) =>
    scope.getByText("Kate Morgan", { exact: true });

  await row.click();
  await expect(sender(loading)).toBeVisible();
  // The list's text preview is not shown in place of the body.
  await expect(loading.getByText("I grouped the remaining work")).toHaveCount(
    0
  );

  // On a phone the reader slides in: measured once it's in place.
  await loading.evaluate((element) =>
    Promise.all(
      element
        .getAnimations({ subtree: false })
        .concat(element.parentElement?.getAnimations() ?? [])
        .map((animation) => animation.finished)
    )
  );

  const loadingBoxes = [
    await heading(loading).boundingBox(),
    await sender(loading).boundingBox(),
  ];

  release();
  await expect(
    conversation.getByText("I grouped the remaining work", { exact: false })
  ).toBeVisible();
  await expect(loading).toHaveCount(0);
  expect([
    await heading(conversation).boundingBox(),
    await sender(conversation).boundingBox(),
  ]).toEqual(loadingBoxes);
  expect(draftLists).toEqual([]);
});

test("renders only meaningful sanitized HTML without loading remote images", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "HTML isolation is covered once"
  );
  let trackingRequested = false;
  let separateHtmlRequested = false;
  let messageBodyText = "Plain fallback must not flash";

  let messageHtml = [
    '<table width="600" style="width:600px"><tbody><tr><td style="padding:32px">',
    "<p>Your one-time code is <strong>482901</strong></p>",
    '<img src="https://tracking.example.test/open.gif" alt="Tracking image">',
    "<script>parent.document.body.dataset.emailScriptRan = 'yes'</script>",
    "</td></tr></tbody></table>",
  ].join("");

  await page.route("https://tracking.example.test/**", async (route) => {
    trackingRequested = true;
    await route.abort();
  });
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/html")) {
      separateHtmlRequested = true;
    }
  });
  // Before the demo opens: the list may load a conversation right away.
  await page.route("**/api/mail/conversations/*", async (route) => {
    const response = await route.fetch();

    const body = conversationBodySchema.parse(await response.json());

    const message = body.messages.find((item) => item.id === "msg_demo_01");

    if (message) {
      message.bodyText = messageBodyText;
      message.bodyHtml = messageHtml;
      message.quotedText = null;
      message.remoteTokens = {
        "https://tracking.example.test/open.gif": "e2e-token",
      };
    }

    await route.fulfill({ response, json: body });
  });
  await openDemoMail(page);
  await page.evaluate(() => {
    document.body.dataset.plainFallbackSeen = "no";

    const observer = new MutationObserver(() => {
      if (
        document.body.textContent?.includes("Plain fallback must not flash")
      ) {
        document.body.dataset.plainFallbackSeen = "yes";
        observer.disconnect();
      }
    });

    observer.observe(document.body, {
      characterData: true,
      childList: true,
      subtree: true,
    });
  });

  await page
    .getByRole("button", { name: "Open The craft behind fast software" })
    .click();
  await expandMessage(page.locator('[data-message-id="msg_demo_01"]'));
  const frame = page.frameLocator('iframe[title^="HTML body of"]');
  await expect(frame.getByText("482901", { exact: false })).toBeVisible();
  // Remote images go through the proxy, with the conversation's token.
  await expect(
    frame.getByRole("img", { name: "Tracking image" })
  ).toHaveAttribute(
    "src",
    /^\/api\/mail\/remote\?mailboxId=[^&]+&token=e2e-token&url=https%3A%2F%2Ftracking\.example\.test%2Fopen\.gif$/u
  );
  expect(
    await page.locator("body").getAttribute("data-email-script-ran")
  ).toBeNull();
  expect(trackingRequested).toBe(false);
  expect(separateHtmlRequested).toBe(false);
  expect(
    await page.locator("body").getAttribute("data-plain-fallback-seen")
  ).toBe("no");

  const iframe = page.locator('iframe[title^="HTML body of"]');
  await expect
    .poll(() => iframe.evaluate((element) => element.clientWidth))
    .toBeGreaterThan(300);

  const initialHeight = await iframe.evaluate(
    (element) => element.clientHeight
  );

  await frame.locator("body").evaluate((body) => {
    const lateContent = document.createElement("div");
    lateContent.style.height = "240px";
    lateContent.textContent = "Late content";
    body.append(lateContent);
  });
  await expect
    .poll(() => iframe.evaluate((element) => element.clientHeight))
    .toBeGreaterThan(initialHeight + 150);

  const documentWidth = await frame.locator("html").evaluate((element) => ({
    client: element.clientWidth,
    scroll: element.scrollWidth,
  }));

  expect(documentWidth.scroll).toBeLessThanOrEqual(documentWidth.client);

  messageBodyText = "hello";
  messageHtml = '<div dir="ltr">hello</div>';
  await page.reload();

  const plainMessage = page.locator('[data-message-id="msg_demo_01"]');
  await expandMessage(plainMessage);
  await expect(plainMessage.getByText("hello", { exact: true })).toBeVisible();
  await expect(plainMessage.locator("iframe")).toHaveCount(0);
});

test("opens outbound delivery details without crashing", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Delivery menu behavior is covered once"
  );
  await openDemoMail(page);
  await page
    .getByRole("button", { name: "Open The craft behind fast software" })
    .click();

  const outgoing = page.locator('[data-message-id="msg_demo_07"]');
  await outgoing
    .getByRole("button", { name: "Delivery status: Delivered" })
    .click();
  const menu = page.getByRole("menu");
  await expect(
    menu.getByText("Delivery status", { exact: true })
  ).toBeVisible();
  await expect(
    menu.getByText("kai@lumen.example", { exact: true })
  ).toBeVisible();
});

test("searches message bodies across the selected folder", async ({ page }) => {
  await openDemoMail(page);
  await page.waitForURL(/\/mail\//u);

  // An older, already read message would normally open collapsed.
  const marked = await page.request.patch(
    "/api/mail/messages/msg_demo_01/read?mailboxId=mbx_demo_personal",
    { data: { isRead: true } }
  );

  expect(marked.ok()).toBe(true);
  await page.reload();
  // The shell remounts for the resolved mailbox; type only once its list is up.
  await expect(
    page.getByRole("button", { name: /^Open Friday launch checklist/u })
  ).toBeVisible();
  await searchMail(page, "three decisions");

  await expect(
    page.getByText("The craft behind fast software", { exact: true })
  ).toBeVisible();
  await expect(
    page.getByText("Friday launch checklist", { exact: true })
  ).toHaveCount(0);
  await expect(
    page.getByRole("listitem").filter({ hasText: "three decisions" })
  ).toBeVisible();
  await page
    .getByRole("button", { name: /^Open The craft behind fast software/u })
    .click();
  await expect(
    page.getByRole("article").getByText(/the three decisions we should make/u)
  ).toBeVisible();
});

test("Back and Forward restore each folder's search", async ({ page }) => {
  const results = (words: string) =>
    page.getByText(`Results for “${words}”`, { exact: true });

  await openDemoMail(page);
  await expect(
    page.getByRole("button", { name: /^Open Friday launch checklist/u })
  ).toBeVisible();
  await searchMail(page, "three decisions");
  await expect(page).toHaveURL(/\/mbx_demo_personal\?q=three\+decisions$/u);

  // The search goes along to Sent, which is searched for something else.
  await page
    .getByRole("navigation", { name: "Folders" })
    .getByRole("link", { name: /^Sent\b/u })
    .click();
  await expect(page).toHaveURL(/\/sent\?q=three\+decisions$/u);
  await searchMail(page, "invoice");
  await expect(page).toHaveURL(/\/sent\?q=invoice$/u);

  // Back first reopens the finder with what was typed, over the last search.
  const finder = page.getByRole("combobox", { name: "Search" });
  await page.goBack();
  await expect(finder).toHaveValue("invoice");
  await page.goBack();
  await expect(finder).toBeHidden();
  await expect(page).toHaveURL(/\/sent\?q=three\+decisions$/u);
  await expect(results("three decisions")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/mbx_demo_personal\?q=three\+decisions$/u);
  await expect(results("three decisions")).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: "three decisions" })
  ).toBeVisible();

  await page.goForward();
  await page.goForward();
  await page.goForward();
  await expect(page).toHaveURL(/\/sent\?q=invoice$/u);
  await expect(results("invoice")).toBeVisible();
  await page.reload();
  await expect(results("invoice")).toBeVisible();
});

test("the list's width follows its handle and is remembered", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Phones have no handle");
  await openDemoMail(page);

  const handle = page.getByRole("separator", {
    name: "Resize conversation list",
  });

  const list = page.locator(".mx-list-pane");
  const width = async () => (await list.boundingBox())?.width ?? 0;
  const start = await width();

  await handle.focus();
  await handle.press("ArrowRight");
  await expect.poll(width).toBe(start + 32);
  await expect(handle).toHaveAttribute("aria-valuenow", String(start + 32));

  const box = await handle.boundingBox();

  if (!box) throw new Error("The handle has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2, {
    steps: 5,
  });
  await page.mouse.up();
  await expect.poll(width).toBe(start + 132);

  await page.reload();
  await expect.poll(width).toBe(start + 132);

  await handle.dblclick();
  await expect.poll(width).toBe(start);
});

test("opens a responsive composer", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "Mobile layout assertion");
  await openDemoMail(page);
  await expect(page).toHaveURL(/\/mail\//u);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await expect(composer).toBeVisible();
  await expect(
    composer.getByRole("textbox", { name: "Message body" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Cc", exact: true }).click();
  await page.getByRole("button", { name: "Bcc", exact: true }).click();
  // Each field is labelled where it starts.
  await expect(
    composer.locator("label").filter({ hasText: /^Cc$/u })
  ).toBeVisible();
  await expect(
    composer.locator("label").filter({ hasText: /^Bcc$/u })
  ).toBeVisible();
});

test("phones switch mailboxes from the strip and its sheet", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "Mobile layout assertion");
  await openDemoMail(page);
  // The list is titled with the folder; the strip above it marks the mailbox.
  const list = page.getByRole("region", { name: "Conversation list" });
  const title = list.getByRole("heading", { level: 1 });
  await expect(title).toHaveText("Inbox");
  const strip = list.getByRole("navigation", { name: "Mailboxes" });

  const current = (name: RegExp) =>
    strip
      .getByRole("link", { name })
      .and(page.locator('[aria-current="page"]'));

  await expect(current(/^Sam Brooks/u)).toBeVisible();
  await expect(page.getByText("From · Subject")).toBeHidden();

  // The switcher sits at the end of the strip, in reach.
  const switcher = strip.getByRole("button", { name: "Switch mailbox" });
  await expect(switcher).toBeInViewport({ ratio: 1 });

  // Back closes the sheet without leaving the folder.
  await switcher.click();
  const sheet = page.getByRole("dialog", { name: "Mailboxes" });
  await expect(sheet).toBeVisible();
  await expect(
    sheet.getByRole("button", { name: /^Sam Brooks/u })
  ).toHaveAttribute("aria-current", "true");
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\?sheet=mailboxes$/u);
  await page.goBack();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal$/u);

  // A folder the other mailbox lacks lands on its Inbox.
  const folders = list.getByRole("navigation", { name: "Folders" });
  await folders.getByRole("link", { name: /^Pitch Decks/u }).click();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\/Pitch%20Decks$/u);
  await switcher.click();
  await sheet.getByRole("button", { name: /^Customer care/u }).click();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_support$/u);
  await expect(title).toHaveText("Inbox");
  await expect(current(/^Customer care/u)).toBeVisible();

  // A folder both have stays open.
  await folders.getByRole("link", { name: "Sent", exact: true }).click();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_support\/sent$/u);
  await switcher.click();
  await sheet.getByRole("button", { name: /^Sam Brooks/u }).click();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\/sent$/u);
  await expect(title).toHaveText("Sent");

  // The pick replaced the sheet's entry, so Back returns to the mailbox before.
  await page.goBack();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_support\/sent$/u);
  await expect(sheet).toBeHidden();

  // The close button and Escape close it too.
  await switcher.click();
  await sheet.getByRole("button", { name: "Close mailboxes" }).click();
  await expect(sheet).toBeHidden();
  await switcher.click();
  await expect(sheet).toBeVisible();
  await expect(page).toHaveURL(
    /\/mail\/mbx_demo_support\/sent\?sheet=mailboxes$/u
  );
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_support\/sent$/u);

  // Closed, it left nothing for Back to open again.
  await page.goBack();
  await expect(page).not.toHaveURL(/sheet=mailboxes/u);
  await expect(sheet).toBeHidden();
});

test("phones reach every folder from the pills", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "Mobile layout assertion");
  await openDemoMail(page);
  const list = page.getByRole("region", { name: "Conversation list" });
  const pills = list.getByRole("navigation", { name: "Folders" });
  // System folders in the sidebar's order, then custom folders.
  await expect(pills.getByRole("link")).toHaveText([
    /^Inbox/u,
    "Sent",
    /^Drafts/u,
    "Archive",
    "Spam",
    "Trash",
    /^Product/u,
    /^Pitch Decks/u,
  ]);
  await expect(pills.getByRole("link", { name: /^Inbox/u })).toHaveAttribute(
    "aria-current",
    "page"
  );

  // A folder past the edge scrolls into reach and stays in view once open.
  const pitchDecks = pills.getByRole("link", { name: /^Pitch Decks/u });
  await expect(pitchDecks).not.toBeInViewport();
  await pitchDecks.click();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\/Pitch%20Decks$/u);
  await expect(pitchDecks).toHaveAttribute("aria-current", "page");
  await expect(pitchDecks).toBeInViewport();
  await expect(list.getByRole("heading", { level: 1 })).toHaveText(
    "Pitch Decks"
  );

  // Manage folders opens the folders on top of everything.
  await list.getByRole("button", { name: "Manage folders" }).click();
  const settings = page.getByRole("dialog", { name: "Folders" });
  await expect(settings).toBeVisible();
  await expect
    .poll(() =>
      settings.evaluate((dialog) => {
        const box = dialog.getBoundingClientRect();

        return dialog.contains(
          document.elementFromPoint(box.left + box.width / 2, box.bottom - 8)
        );
      })
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\/Pitch%20Decks$/u);
});

test("a minimized composer keeps what was typed", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "Desktop composer assertion");
  await openDemoMail(page);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  const body = composer.getByRole("textbox", { name: "Message body" });
  await body.click();
  await page.keyboard.type("Typed before minimizing.");

  await composer.getByRole("button", { name: "Minimize composer" }).click();
  await expect(composer).toBeHidden();
  // Focus moves to the minimized window, and back as it is restored.

  const minimized = page.getByRole("region", {
    name: "Minimized message composer",
  });

  await expect(minimized.getByRole("button").first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    composer.getByRole("button", { name: "Minimize composer" })
  ).toBeFocused();

  // The same editor, with its undo history: not one rebuilt from the draft.
  await expect(body).toContainText("Typed before minimizing.");
  await body.click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(body).not.toContainText("Typed before minimizing.");
});

test("the desktop composer is a corner window the page stays usable beside", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Desktop layout assertion");
  await openDemoMail(page);

  const opener = page.getByRole("button", {
    name: "New message",
  });

  await opener.click();
  const composer = page.getByRole("dialog", { name: "New message" });
  const to = composer.getByRole("combobox", { name: "To recipients" });
  await expect(to).toBeFocused();

  // Focus isn't trapped: Shift+Tab from its first control leaves it.
  await composer.getByRole("button").first().focus();
  await page.keyboard.press("Shift+Tab");
  await expect(composer).toBeVisible();
  expect(
    await composer.evaluate(
      (dialog) =>
        document.activeElement !== document.body &&
        !dialog.contains(document.activeElement)
    )
  ).toBe(true);

  // Escape out on the page, or a click there, leaves it open.
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Open Your Workers architecture review" })
    .click();
  await expect(page).toHaveURL(/\/inbox\/conv_demo_edgeworks\?compose=/u);
  await expect(composer).toBeVisible();

  // Escape in it closes it, and focus goes back to New message.
  await to.focus();
  await page.keyboard.press("Escape");
  await expect(composer).toBeHidden();
  await expect(opener).toBeFocused();
});

test("the phone composer is a full-screen modal that Escape closes", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "Mobile layout assertion");
  await openDemoMail(page);
  const opener = page.getByRole("button", { name: "New message" });
  await opener.click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await expect(
    composer.getByRole("combobox", { name: "To recipients" })
  ).toBeFocused();

  // Tab goes round its controls, never out to the page behind.
  for (let step = 0; step < 25; step += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- key presses are steps, taken in order
    await page.keyboard.press("Tab");

    // oxlint-disable-next-line eslint/no-await-in-loop -- checked after each step
    await expect
      .poll(() =>
        composer.evaluate((dialog) => dialog.contains(document.activeElement))
      )
      .toBe(true);
  }

  await page.keyboard.press("Escape");
  await expect(composer).toBeHidden();
  await expect(opener).toBeFocused();
});

test("Back closes the original message, not the conversation", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Covered once");
  await openDemoMail(page);
  await page
    .getByRole("button", { name: "Open Your Workers architecture review" })
    .click();
  await expect(page).toHaveURL(/\/inbox\/conv_demo_edgeworks$/u);

  const message = page.locator('[data-message-id="msg_demo_02"]');
  await message.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Show original" }).click();
  const sheet = page.getByRole("dialog", { name: "Original message" });
  await expect(sheet).toBeVisible();
  await expect(page).toHaveURL(
    /\/inbox\/conv_demo_edgeworks\?original=msg_demo_02$/u
  );

  await page.goBack();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/inbox\/conv_demo_edgeworks$/u);

  // Escape closes it too, to the conversation.
  await message.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Show original" }).click();
  await expect(sheet).toBeVisible();
  await expect(page).toHaveURL(
    /\/inbox\/conv_demo_edgeworks\?original=msg_demo_02$/u
  );
  // The sheet takes focus as it opens. Until then focus is still on the
  // closing menu's item, another layer, whose Escape the sheet leaves alone.
  await expect
    .poll(() =>
      sheet.evaluate((dialog) => dialog.contains(document.activeElement))
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/inbox\/conv_demo_edgeworks$/u);

  // Closed, it left nothing for Back to open again.
  await page.goBack();
  await expect(page).not.toHaveURL(/original=/u);
  await expect(sheet).toBeHidden();

  // A direct link has no conversation entry underneath the sheet.
  await page.goto(
    "/mail/mbx_demo_personal/inbox/conv_demo_edgeworks?original=msg_demo_02"
  );
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/inbox\/conv_demo_edgeworks$/u);
});

test("desktop mail uses navbar navigation and a corner composer", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Desktop layout assertion");
  await openDemoMail(page);
  await expect(mailNavigation(page).first()).toBeVisible();
  await expect(folderButton(page, "Product")).toBeVisible();
  await expect(folderButton(page, "Pitch Decks")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Reading pane" })
  ).toBeVisible();
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await expect(composer).toBeVisible({ timeout: 10_000 });
  // Measured once it has risen into place.
  await composer.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished))
  );
  const box = await composer.boundingBox();
  const { x, y, width, height } = required(box, "the composer's bounds");
  expect(width).toBeLessThanOrEqual(620);
  expect(height).toBeLessThanOrEqual(620);
  expect(x + width).toBeGreaterThan(1000);
  expect(y + height).toBeGreaterThan(650);
});

test("empty composer stops before the send request and sends with just a file", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Client validation is covered once"
  );
  await openDemoMail(page);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await composer
    .getByRole("combobox", { name: "To recipients" })
    .fill("recipient@example.test");
  await composer
    .getByRole("combobox", { name: "To recipients" })
    .press("Enter");

  let sendRequests = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/mail/messages"
    ) {
      sendRequests += 1;
    }
  });
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    page.getByText("Add text or a file to the message before sending")
  ).toBeVisible();
  expect(sendRequests).toBe(0);
  await attachFiles(composer, {
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Notes"),
  });
  await expect(composer.getByText("Attached", { exact: true })).toBeVisible();

  const sent = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/api/mail/messages"
  );

  await composer.getByRole("button", { name: "Send", exact: true }).click();
  const response = await sent;
  expect(response.status()).toBe(201);
  expect(await response.json()).toMatchObject({ transportState: "submitted" });
  await expect(composer).toHaveCount(0);
});

test("saves a multibyte draft on pagehide when it exceeds the keepalive byte limit", async ({
  page,
}) => {
  // The clock stands still, so the autosave delay never runs out: only the
  // page being hidden can save the draft.
  await page.clock.install();
  await openDemoMail(page);
  await page.getByRole("button", { name: "New message" }).click();

  const body = page
    .getByRole("dialog", { name: "New message" })
    .getByRole("textbox", { name: "Message body" });

  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 200));
  await body.fill("я".repeat(16_000));

  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" &&
      new URL(r.url()).pathname.startsWith("/api/mail/drafts/")
  );

  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  const response = await saved;
  const payload = response.request().postData() ?? "";
  expect(payload.length).toBeLessThan(60_000);
  expect(Buffer.byteLength(payload)).toBeGreaterThan(65_536);
  expect(response.ok()).toBe(true);
});

test("saves a draft only once something is written, as it is when closed", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Desktop composer interactions"
  );
  await openDemoMail(page);
  await expect(page).toHaveURL(/\/mail\//u);

  const signature = await page.request.put("/api/mail/signature", {
    data: { html: "<p>Best, Sam</p>", text: "Best, Sam" },
  });

  expect(signature.ok()).toBe(true);
  await page.reload();

  const draftSaves: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      new URL(request.url()).pathname.startsWith("/api/mail/drafts/")
    ) {
      draftSaves.push(request.postData() ?? "");
    }
  });

  try {
    // Opening with just the signature and closing writes no draft.
    await page.getByRole("button", { name: "New message" }).click();
    const composer = page.getByRole("dialog", { name: "New message" });
    const body = composer.getByRole("textbox", { name: "Message body" });
    await expect(body).toContainText("Best, Sam");
    await composer.getByRole("button", { name: "Close composer" }).click();
    await expect(composer).toHaveCount(0);

    // Typing and closing at once saves what was typed, not what the editor
    // last reported.
    await page.getByRole("button", { name: "New message" }).click();
    await body.click();
    await page.keyboard.type("Quick note");

    const saved = page.waitForRequest(
      (request) =>
        request.method() === "PUT" &&
        new URL(request.url()).pathname.startsWith("/api/mail/drafts/")
    );

    await composer.getByRole("button", { name: "Close composer" }).click();
    expect((await saved).postData()).toContain("Quick note");
    expect(draftSaves).toHaveLength(1);
  } finally {
    await page.request.put("/api/mail/signature", {
      data: { html: "", text: "" },
    });
  }
});

test("keeps what was typed when the page is left at once", async ({
  page,
}, testInfo) => {
  const subject = `Typed just before leaving ${testInfo.project.name} ${testInfo.repeatEachIndex}`;
  // The clock stands still, so the autosave delay never runs out: only the
  // page closing can save the draft.
  await page.clock.install();
  await openDemoMail(page);
  await page.getByRole("button", { name: "New message" }).click();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 200));
  await page
    .getByRole("dialog", { name: "New message" })
    .getByRole("textbox", { name: "Subject" })
    .fill(subject);

  await page.goto("/");
  await page.clock.resume();
  await page
    .getByRole("navigation", { name: "Apps" })
    .getByRole("link", { name: "Mail", exact: true })
    .click();
  await folderButton(page, "Drafts").click();
  await expect(
    page.getByRole("button", { name: new RegExp(`^Open ${subject}`, "u") })
  ).toBeVisible();
});

test("sending before autosave saves the draft once and reuses the request after a lost response", async ({
  page,
}) => {
  await openDemoMail(page);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  const recipient = composer.getByRole("combobox", { name: "To recipients" });
  const sends: string[] = [];
  // What the server answered: created, then the same send replayed.
  const statuses: number[] = [];
  let saves = 0;
  page.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      new URL(request.url()).pathname.startsWith("/api/mail/drafts/")
    ) {
      saves += 1;
    }
  });
  await page.route("**/api/mail/messages", async (route) => {
    const payload = z
      .object({ requestId: z.string(), draftVersion: z.number() })
      .parse(route.request().postDataJSON());

    // The send names the draft it goes from, so the server deletes it.
    expect(payload.draftVersion).toBe(1);
    sends.push(payload.requestId);
    const response = await route.fetch();
    statuses.push(response.status());

    if (sends.length <= 2) {
      // The server accepted the send, but both the response and the automatic retry were lost.
      await route.fulfill({
        status: 503,
        json: {
          ok: false,
          error: { code: "UNAVAILABLE", message: "Response lost" },
        },
      });
    } else {
      await route.fulfill({ response });
    }
  });
  await recipient.fill("grace@example.net");
  await recipient.press("Enter");
  await composer.getByRole("textbox", { name: "Subject" }).fill("Quick send");
  await composer
    .getByRole("textbox", { name: "Message body" })
    .fill("Sent before saving.");
  const send = composer.getByRole("button", { name: "Send", exact: true });
  await send.click();
  // Said in the composer, where typing goes on at once.
  await expect(composer.getByRole("alert")).toHaveText("Response lost");
  await expect(
    composer.getByRole("textbox", { name: "Message body" })
  ).toBeFocused();
  // Hiding the page also flushes the autosave, without waiting for its timer.
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await send.click();
  await expect(composer).toHaveCount(0);
  expect(sends).toHaveLength(3);
  expect(statuses).toEqual([201, 200, 200]);
  expect(new Set(sends).size).toBe(1);
  expect(saves).toBe(1);
});

test("files dropped on the text are added once", async ({ page }) => {
  await openDemoMail(page);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  const body = composer.getByRole("textbox", { name: "Message body" });
  await body.fill("Two files");

  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();

    const png = atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    );

    transfer.items.add(
      new File(
        [Uint8Array.from(png, (character) => character.charCodeAt(0))],
        "dropped.png",
        { type: "image/png" }
      )
    );
    transfer.items.add(
      new File(["Notes"], "notes.txt", { type: "text/plain" })
    );

    return transfer;
  });

  await body.dispatchEvent("dragenter", { dataTransfer });
  await body.dispatchEvent("drop", { dataTransfer });
  await expect(
    composer.getByRole("button", { name: "Remove notes.txt" })
  ).toBeVisible();
  await expect(composer.locator('img[alt="dropped.png"]')).toBeVisible();
  await expect(composer.getByRole("button", { name: /^Remove /u })).toHaveCount(
    2
  );
  await expect(composer.locator('img[alt="dropped.png"]')).toHaveCount(1);
});

test("autosave keeps later edits after losing a committed save response", async ({
  page,
}) => {
  await openDemoMail(page);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  const body = composer.getByRole("textbox", { name: "Message body" });
  await page.route(
    "**/api/mail/drafts/**",
    async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await route.abort();
    },
    { times: 1 }
  );
  await body.fill("Early draft");
  await expect(composer.getByRole("alert")).toHaveText(
    "Could not save the draft"
  );

  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      new URL(response.url()).pathname.startsWith("/api/mail/drafts/") &&
      (response.request().postData() ?? "").includes("Later edits")
  );

  await body.fill("Later edits");

  const { draft } = z
    .object({ draft: z.object({ version: z.number(), bodyText: z.string() }) })
    .parse(await (await saved).json());

  expect(draft.version).toBe(2);
  expect(draft.bodyText.trim()).toBe("Later edits");
});

test("a rejected send after switching mailboxes saves the original draft", async ({
  page,
}, info) => {
  test.skip(
    info.project.name !== "desktop",
    "Switches mailbox through the desktop sidebar"
  );
  await openDemoMail(page);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  const to = composer.getByRole("combobox", { name: "To recipients" });
  await attachFiles(composer, {
    name: "keep.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Keep this attachment"),
  });
  await expect(composer.getByText("Attached", { exact: true })).toBeVisible();
  await to.fill("grace@example.net");
  await to.press("Enter");
  await composer
    .getByRole("textbox", { name: "Message body" })
    .fill("Keep this after switching");
  let release = () => {};

  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });

  await page.route("**/api/mail/messages", async (route) => {
    await hold;
    await route.fulfill({
      status: 400,
      json: {
        ok: false,
        error: { code: "BAD_REQUEST", message: "Delivery refused" },
      },
    });
  });

  const pending = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/mail/messages"
  );

  await composer.getByRole("button", { name: "Send", exact: true }).click();
  const sent = (await pending).postDataJSON();
  expect(sent).toMatchObject({ to: ["grace@example.net"], draftVersion: 1 });
  await folderButton(page, "Customer care").click();
  await expect(composer).toHaveCount(0);
  release();
  await expect(
    page.getByText("Delivery refused", { exact: true })
  ).toBeVisible();
  await expect(page.getByText("Message saved in Drafts.")).toBeVisible();

  const response = await page.request.get(
    "/api/mail/drafts?mailboxId=mbx_demo_personal"
  );

  const { drafts } = z
    .object({
      drafts: z.array(
        z.object({
          to: z.array(z.string()),
          bodyText: z.string(),
          attachments: z.array(z.object({ filename: z.string() })),
        })
      ),
    })
    .parse(await response.json());

  expect(drafts).toContainEqual({
    to: ["grace@example.net"],
    bodyText: expect.stringContaining("Keep this after switching"),
    attachments: [{ filename: "keep.txt" }],
  });
});

test("two reply boxes keep the first saved reply", async ({
  page,
  context,
}) => {
  await openDemoMail(page);
  await page
    .getByRole("button", { name: /^Open Intro: design systems meetup/u })
    .click();
  await expect(page).toHaveURL(/\/inbox\/conv_demo_meetup$/u);
  const other = await context.newPage();
  await other.goto(page.url());

  const openReply = (tab: Page) =>
    tab
      .getByRole("button", { name: /^Reply/u })
      .last()
      .click();

  await openReply(page);
  await openReply(other);

  const save = async (tab: Page, body: string) => {
    const response = tab.waitForResponse(
      (r) =>
        r.request().method() === "PUT" &&
        new URL(r.url()).pathname.startsWith("/api/mail/drafts/")
    );

    await tab.getByRole("textbox", { name: "Reply" }).fill(body);

    return (await response).status();
  };

  expect(await save(page, "First window's reply")).toBe(200);
  expect(await save(other, "Second window's reply")).toBe(409);
  await expect(other.getByRole("textbox", { name: "Reply" })).toHaveText(
    "Second window's reply"
  );
  await other
    .getByRole("button", { name: "Discard reply", exact: true })
    .click();
  await other
    .getByRole("alertdialog")
    .getByRole("button", { name: "Discard reply" })
    .click();
  await expect(other.getByRole("textbox", { name: "Reply" })).toHaveText(
    "First window's reply"
  );
  await other
    .getByRole("button", { name: "Discard reply", exact: true })
    .click();
  await other
    .getByRole("alertdialog")
    .getByRole("button", { name: "Discard reply" })
    .click();
  await expect(other.getByRole("textbox", { name: "Reply" })).toHaveCount(0);
});

test("a reply discarded in another window leaves this one", async ({
  page,
  context,
}) => {
  await openDemoMail(page);
  await page
    .getByRole("button", { name: /^Open Intro: design systems meetup/u })
    .click();
  await expect(page).toHaveURL(/\/inbox\/conv_demo_meetup$/u);
  await page
    .getByRole("button", { name: /^Reply/u })
    .last()
    .click();

  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" &&
      new URL(r.url()).pathname.startsWith("/api/mail/drafts/")
  );

  await page
    .getByRole("textbox", { name: "Reply" })
    .fill("Written, then thrown away elsewhere");
  expect((await saved).status()).toBe(200);

  const other = await context.newPage();
  await other.goto(page.url());
  await expect(other.getByRole("textbox", { name: "Reply" })).toHaveText(
    "Written, then thrown away elsewhere"
  );
  await other
    .getByRole("button", { name: "Discard reply", exact: true })
    .click();
  await other
    .getByRole("alertdialog")
    .getByRole("button", { name: "Discard reply" })
    .click();
  await expect(other.getByRole("textbox", { name: "Reply" })).toHaveCount(0);

  await page.bringToFront();
  await expect(page.getByRole("textbox", { name: "Reply" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Reply to/u })).toBeVisible();
});

test("reopens a cached conversation while its saved reply refreshes", async ({
  page,
  context,
  isMobile,
}) => {
  test.skip(isMobile, "Desktop reader and list are shown together");
  await openDemoMail(page);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  const draftUrl = `/api/mail/drafts/drf_${crypto.randomUUID()}?mailboxId=mbx_demo_personal`;

  const saved = await page.request.put(draftUrl, {
    data: {
      kind: "reply",
      sourceEmailId: "msg_demo_03",
      conversationId: "conv_demo_kate",
      expectedVersion: 0,
      replyMode: "reply",
      bodyText: "My first reply",
      editorHtml: "<p>My first reply</p>",
    },
  });

  expect(saved.ok()).toBe(true);
  const draftLists: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/mail/drafts") {
      draftLists.push(request.url());
    }
  });
  const path = "/mail/mbx_demo_personal/inbox/conv_demo_kate";

  const reply = (tab: Page) =>
    tab.getByRole("textbox", { name: "Reply", exact: true });

  await page.goto(path);
  await expect(reply(page)).toHaveText("My first reply");
  await page.getByRole("button", { name: "Close reading pane" }).click();
  const other = await context.newPage();
  await other.goto(path);
  await expect(reply(other)).toHaveText("My first reply");

  const autosave = other.waitForResponse(
    (r) =>
      r.request().method() === "PUT" &&
      new URL(r.url()).pathname === draftUrl.split("?")[0]
  );

  await reply(other).fill("Revised in the other window");
  expect((await autosave).ok()).toBe(true);

  // Hold the refresh. The cached message and reply box already occupy their places.
  let release = () => {};

  const held = new Promise<void>((resolve) => {
    release = resolve;
  });

  await page.route(
    "**/api/mail/conversations/conv_demo_kate?*",
    async (route) => {
      await held;
      await route.continue();
    }
  );
  await page
    .getByRole("button", { name: "Open Friday launch checklist" })
    .click();
  const article = page.getByRole("region", { name: "Conversation" });

  const heading = article.getByRole("heading", {
    name: "Friday launch checklist",
  });

  await expect(heading).toBeVisible();
  await expect(
    article.getByText("My first reply", { exact: true })
  ).toBeVisible();
  const titleBox = await heading.boundingBox();
  release();
  await expect(reply(page)).toHaveText("Revised in the other window");
  expect(await heading.boundingBox()).toEqual(titleBox);
  expect(draftLists).toEqual([]);
  await other.close();
  await page.request.delete(draftUrl);
});

test("sending waits for the first draft save in flight", async ({ page }) => {
  await openDemoMail(page);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  let releaseSave = () => {};

  const hold = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });

  const firstSave = page.waitForRequest(
    (request) =>
      request.method() === "PUT" &&
      new URL(request.url()).pathname.startsWith("/api/mail/drafts/")
  );

  await page.route(
    "**/api/mail/drafts/**",
    async (route) => {
      await hold;
      await route.continue();
    },
    { times: 1 }
  );
  const recipient = composer.getByRole("combobox", { name: "To recipients" });
  await recipient.fill("grace@example.net");
  await recipient.press("Enter");
  await composer
    .getByRole("textbox", { name: "Subject" })
    .fill("Draft in flight");
  await composer
    .getByRole("textbox", { name: "Message body" })
    .fill("Ready to send.");
  const draftId = new URL((await firstSave).url()).pathname.split("/").at(-1);

  const outgoing = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/mail/messages"
  );

  await composer.getByRole("button", { name: "Send", exact: true }).click();
  releaseSave();
  expect((await outgoing).postDataJSON()).toMatchObject({
    draftId,
    draftVersion: 1,
  });
  await expect(composer).toHaveCount(0);

  const response = await page.request.get(
    "/api/mail/drafts?mailboxId=mbx_demo_personal"
  );

  expect(response.ok()).toBe(true);

  const { drafts } = z
    .object({ drafts: z.array(z.object({ id: z.string() })) })
    .parse(await response.json());

  expect(drafts).not.toContainEqual({ id: draftId });
});

test("bulk discard keeps the newer revision and discards the unchanged draft", async ({
  page,
}) => {
  await openDemoMail(page);
  await expect(page).toHaveURL(/mbx_demo_personal$/u);

  const path = () =>
    `/api/mail/drafts/drf_${crypto.randomUUID()}?mailboxId=mbx_demo_personal`;

  const first = path();
  const second = path();

  const save = (
    url: string,
    subject: string,
    bodyText: string,
    expectedVersion: number
  ) =>
    page.request.put(url, {
      data: { kind: "compose", subject, bodyText, expectedVersion },
    });

  expect((await save(first, "Changed note", "First revision", 0)).ok()).toBe(
    true
  );
  expect((await save(second, "Disposable note", "Other draft", 0)).ok()).toBe(
    true
  );
  await page.goto("/mail/mbx_demo_personal/drafts");
  await selectConversations(page, ["Changed note", "Disposable note"]);
  expect((await save(first, "Updated note", "Newer revision", 1)).ok()).toBe(
    true
  );

  // Creating a draft announces a list refresh to the other session.
  const third = path();
  expect((await save(third, "Another draft", "New note", 0)).ok()).toBe(true);
  await expect(
    page.getByRole("button", { name: "Select Updated note", pressed: true })
  ).toBeVisible();

  const discard = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/mail/drafts/discard"
  );

  await page.getByRole("button", { name: "Discard selected drafts" }).click();
  expect((await discard).postDataJSON().drafts).toHaveLength(2);
  await expect(page.getByText(/1 of 2 drafts discarded/u)).toBeVisible();
  expect(await (await page.request.get(first)).json()).toMatchObject({
    draft: { version: 2, bodyText: "Newer revision" },
  });
  expect((await page.request.get(second)).status()).toBe(404);
  await page.request.delete(first);
  await page.request.delete(third);
});

test("opens a saved reply whose parent is on an earlier page", async ({
  page,
}) => {
  await openDemoMail(page);
  await expect(page).toHaveURL(/mbx_demo_personal$/u);

  const path = `/api/mail/drafts/drf_${crypto.randomUUID()}?mailboxId=mbx_demo_personal`;

  const saved = await page.request.put(path, {
    data: {
      expectedVersion: 0,
      kind: "reply",
      subject: "Continue review",
      bodyText: "Still editing",
      editorHtml: "<p>Still editing</p>",
      conversationId: "conv_demo_launch",
      sourceEmailId: "msg_demo_01",
      replyMode: "reply",
      to: ["kai@lumen.example"],
    },
  });

  expect(saved.ok()).toBe(true);
  // Keep the two-message seed and use the real server's pagination.
  await page.route("**/api/mail/conversations/conv_demo_launch?*", (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set("limit", "1");

    return route.continue({ url: url.href });
  });
  await page.goto("/mail/mbx_demo_personal/drafts");
  await page.getByRole("button", { name: /^Open Continue review/u }).click();
  const editor = page.getByRole("textbox", { name: "Reply", exact: true });
  await expect(editor).toHaveText("Still editing");
  await expect(editor).toBeEditable();
  await expect(
    page.getByRole("button", { name: "Load earlier messages" })
  ).toBeVisible();
  await expect(page.locator('[data-message-id="msg_demo_01"]')).toHaveCount(0);
  await page.request.delete(path);
});

test("earlier messages that failed to load can be asked for again", async ({
  page,
}) => {
  await openDemoMail(page);
  // One message a page, and the first ask for the earlier page fails.
  let failed = false;

  await page.route("**/api/mail/conversations/conv_demo_launch?*", (route) => {
    const url = new URL(route.request().url());

    if (url.searchParams.has("cursor") && !failed) {
      failed = true;

      return route.fulfill({ status: 503 });
    }

    url.searchParams.set("limit", "1");

    return route.continue({ url: url.href });
  });
  await page
    .getByRole("button", { name: "Open The craft behind fast software" })
    .click();
  await page.getByRole("button", { name: "Load earlier messages" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Couldn't load earlier messages."
  );
  await page.getByRole("button", { name: "Retry earlier messages" }).click();
  await expect(page.locator('[data-message-id="msg_demo_01"]')).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry earlier messages" })
  ).toHaveCount(0);
});

test("reopens a draft from Drafts with what was last saved", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Desktop composer interactions"
  );
  await openDemoMail(page);
  await expect(page).toHaveURL(/\/mail\//u);

  const subject = `Reopened ${Date.now()}`;
  const composer = page.getByRole("dialog", { name: "New message" });
  const body = composer.getByRole("textbox", { name: "Message body" });

  const closeAndSave = async () => {
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname.startsWith("/api/mail/drafts/")
    );

    await composer.getByRole("button", { name: "Close composer" }).click();
    expect((await saved).ok()).toBe(true);
    await expect(composer).toHaveCount(0);
  };

  await page.getByRole("button", { name: "New message" }).click();
  await composer.getByPlaceholder("Subject").fill(subject);
  await body.click();
  await page.keyboard.type("First version");
  await closeAndSave();

  // Closed, not sent: it opens again from Drafts.
  const unread = page.getByRole("button", { name: "Unread", exact: true });
  await unread.click();
  await folderButton(page, "Drafts").click();
  await expect(unread).toHaveCount(0);

  const row = page.getByRole("button", {
    name: new RegExp(`^Open ${subject}`, "u"),
  });

  await row.click();
  await expect(body).toContainText("First version");
  await body.click();
  await page.keyboard.press("End");
  await page.keyboard.type(", then more");
  await closeAndSave();

  // And again, with the later text, and still saving.
  await row.click();
  await expect(body).toContainText("First version, then more");
  await body.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and the end");
  await closeAndSave();

  await row.click();
  await composer.getByRole("button", { name: "Discard draft" }).click();
  await page
    .getByRole("alertdialog", { name: "Discard this draft?" })
    .getByRole("button", { name: "Discard draft" })
    .click();
  await expect(composer).toHaveCount(0);
  await folderButton(page, "Inbox").click();
  await expect(unread).toHaveAttribute("aria-pressed", "true");
});

test("acts on an open conversation where it is now, after a teammate moved it", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "The reader bar is covered once"
  );
  await openDemoMail(page);
  await page
    .getByRole("button", { name: /^Open Your Workers architecture review/u })
    .click();
  await expect(
    page.getByRole("heading", { name: "Your Workers architecture review" })
  ).toBeVisible();

  // Someone else moves it to Trash while it is open here.
  const moved = await page.request.patch(
    "/api/mail/conversations/bulk?mailboxId=mbx_demo_personal",
    {
      data: {
        type: "update",
        conversationIds: ["conv_demo_edgeworks"],
        sourceFolderId: "inbox",
        update: { mailboxState: "trash" },
      },
    }
  );

  expect(moved.ok()).toBe(true);

  // The bar follows it to Trash, and Restore acts there.
  const restore = page.getByRole("button", {
    name: "Move conversation to Inbox",
  });

  await expect(restore).toBeVisible();
  await restore.click();
  await expect
    .poll(async () => {
      const response = await page.request.get(
        "/api/mail/conversations/conv_demo_edgeworks?mailboxId=mbx_demo_personal"
      );

      return z.object({ mailboxState: z.string() }).parse(await response.json())
        .mailboxState;
    })
    .toBe("active");
  await expect(
    page.getByText("Conversation was not changed because its folder changed.")
  ).toHaveCount(0);
});

test("shared mailbox reads only visible messages and shows every viewer", async ({
  page,
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Desktop visibility behavior");
  await openDemoMail(page);

  const supportMailbox = mailNavigation(page).getByRole("link", {
    name: /^Customer care/u,
  });

  await expect(supportMailbox).toBeVisible();
  await expect(supportMailbox).toHaveAccessibleName("Customer care, 3 unread");
  await supportMailbox.click();

  await page.route(
    "**/api/mail/conversations/conv_demo_customer3?*",
    async (route) => {
      const response = await route.fetch();

      const body = conversationBodySchema.parse(await response.json());

      const first = body.messages.find(
        (message) => message.id === "msg_demo_10"
      );

      if (first) {
        first.bodyText = Array.from(
          { length: 80 },
          (_, index) => `Visible message line ${index + 1}`
        ).join("\n");
      }

      await route.fulfill({ response, json: body });
    }
  );

  let firstMessageReadAttempts = 0;
  await page.route("**/api/mail/messages/msg_demo_10/read?*", async (route) => {
    firstMessageReadAttempts += 1;

    if (firstMessageReadAttempts === 1) {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: { code: "UNAVAILABLE", message: "Temporary read failure" },
        }),
      });

      return;
    }

    await route.continue();
  });

  const readMessageIds = new Set<string>();
  page.on("request", (request) => {
    if (request.method() !== "PATCH") return;

    const match = new URL(request.url()).pathname.match(
      /\/api\/mail\/messages\/([^/]+)\/read$/u
    );

    const messageId = match?.[1];

    if (
      messageId &&
      readChangeSchema.safeParse(request.postDataJSON()).data?.isRead === true
    ) {
      readMessageIds.add(messageId);
    }
  });

  await page
    .getByRole("button", { name: "Open Shared inbox notifications" })
    .click();

  const archiveButton = page.getByRole("button", {
    name: "Archive conversation",
  });

  await archiveButton.hover();
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveText(
    "Archive conversation"
  );
  await expect
    .poll(() => firstMessageReadAttempts, { timeout: 5000 })
    .toBeGreaterThanOrEqual(2);
  await expect.poll(() => readMessageIds.has("msg_demo_10")).toBe(true);
  // oxlint-disable-next-line landmines/no-fixed-sleep -- a read that never comes has no event to wait for
  await page.waitForTimeout(700);
  expect(readMessageIds.has("msg_demo_11")).toBe(false);
  const firstMessage = page.locator('[data-message-id="msg_demo_10"]');
  const viewedBy = firstMessage.getByText("Viewed by Sam Brooks");
  await expect(viewedBy).toBeVisible();
  await expect(
    firstMessage.getByRole("button", { name: "Reply to this message" })
  ).toBeVisible();

  const kateContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });

  const katePage = await kateContext.newPage();
  await katePage.goto("/");

  const loginStatus = await katePage.evaluate(async () => {
    const response = await fetch("/api/auth/mock/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId: "usr_demo_member" }),
    });

    return response.status;
  });

  expect(loginStatus).toBe(200);
  await katePage.goto("/mail/mbx_demo_support");
  await katePage
    .getByRole("button", { name: "Open Shared inbox notifications" })
    .click();
  await expect(
    katePage
      .locator('[data-message-id="msg_demo_10"]')
      .getByText(/Kate Morgan/u)
  ).toBeVisible();
  await kateContext.close();

  await expect(
    firstMessage.getByText("Viewed by Sam Brooks and Kate Morgan")
  ).toBeVisible({ timeout: 10_000 });

  await page
    .locator('[data-message-id="msg_demo_11"]')
    .scrollIntoViewIfNeeded();
  await expect.poll(() => readMessageIds.has("msg_demo_11")).toBe(true);
  await page
    .getByRole("button", { name: "Mark conversation as unread" })
    .click();

  const unreadConversation = page.getByRole("button", {
    name: "Open Shared inbox notifications",
  });

  await expect(unreadConversation).toBeVisible();
  await expect(
    unreadConversation.locator("..").getByLabel("1 unread message")
  ).toBeVisible();
});

test("closes the mailbox composer when switching mailboxes", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Composer routing is covered once"
  );
  await openDemoMail(page);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await composer
    .getByRole("textbox", { name: "Message body" })
    .fill("Pinned draft");

  await mailNavigation(page)
    .getByRole("link", { name: /^Customer care/u })
    .click();

  await expect(page).toHaveURL(/\/mail\/mbx_demo_support$/u);
  await expect(composer).toHaveCount(0);
  await page.getByRole("button", { name: "New message" }).click();
  const supportComposer = page.getByRole("dialog", { name: "New message" });
  await expect(
    supportComposer.getByText("From support@demo.example")
  ).toBeVisible();
  await expect(
    supportComposer.getByRole("textbox", { name: "Message body" })
  ).toHaveText("");
});

test("composer formats, autocompletes recipients, and uploads files immediately", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Desktop composer interactions"
  );
  await openDemoMail(page);
  await expect(page).toHaveURL(/\/mail\//u);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });

  const recipient = composer.getByRole("combobox", { name: "To recipients" });
  await recipient.fill("kai");
  // The suggestion list is a popup outside the composer's DOM.
  const suggestion = page.getByRole("option", { name: /Kai Lindqvist/u });
  await expect(suggestion).toBeVisible();
  await suggestion.click();
  await expect(
    composer.getByText("Kai Lindqvist", { exact: true })
  ).toBeVisible();

  const body = composer.getByRole("textbox", { name: "Message body" });
  await body.pressSequentially("# Heading");
  await expect(body.locator("h1")).toHaveCount(0);
  await expect(body).toContainText("# Heading");
  await body.fill("Formatted message");
  await body.press("ControlOrMeta+a");
  await composer.getByRole("button", { name: "Bold" }).click();
  await expect(body.locator("strong")).toHaveText("Formatted message");

  const uploadCreated = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().includes("/api/mail/uploads?") &&
      response.status() === 201
  );

  await attachFiles(composer, {
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("composer upload"),
  });
  await uploadCreated;
  await expect(composer.getByText("Attached", { exact: true })).toBeVisible();

  const inlineUploadCreated = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().includes("/api/mail/uploads?") &&
      response.status() === 201
  );

  await insertImages(composer, {
    name: "pixel.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB", "base64"),
  });
  await inlineUploadCreated;
  await expect(composer.locator('img[alt="pixel.png"]')).toBeVisible();
  await expect(composer.getByText("Inline", { exact: true })).toBeVisible();

  const droppedUploadCreated = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().includes("/api/mail/uploads?") &&
      response.status() === 201
  );

  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();

    const png = atob(
      "iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAYAAABw4pVUAAAACXBIWXMAAAPoAAAD6AG1e1JrAAABpUlEQVR4nO2RUQnAQBSAXpzFuf6sy/Z9FhAeChbQeZ/zbXC2YIdsCLBDNgTYIRsC7JANAXbIhgA7ZEOAHbIhwA7ZEGCHbAiwQzYE2CEbAuyQDQF2yIYAO2RDgB2yIcAO2RBgh2wIsEM2BNghGwLskA0BdsiGADtkQ4AdsiHADtkQYIdsCLBDNgTYIRsC7JANAXbIhgA7ZEOAHbIhwA7ZEGCHbAiwQzYE2CEbAuyQDQF2yIYAO2RDgB2yIcAO2RBgh2wIsEM2BNghGwLskA0BdsiGADtkQ4AdsiHADtkQYIdsCLBDNgTYIRsC7JANAXbIhgA7ZEOAHbIhwA7ZEGCHbAiwQzYE2CEbAuyQDQF2yIYAO2RDgB2yIcAO2RBgh2wIsEM2BNghGwLskA0BdsiGADtkQ4AdsiHADtkQYIdsCLBDNgTYIRsC7JANAXbIhgA7ZEOAHbIhwA7ZEGCHbAiwQzYE2CEbAuyQDQF2yIYAO2RDgB2yIcAO2RBgh2wIsEM2BNghGwLskA0BdsiGADtkQ4AdsiHADtkQYIdsCLBDNgTYIRsyFz+rwWe8YrA/egAAAABJRU5ErkJggg=="
    );

    transfer.items.add(
      new File(
        [Uint8Array.from(png, (character) => character.charCodeAt(0))],
        "dropped.png",
        { type: "image/png" }
      )
    );

    return transfer;
  });

  const dropOverlay = composer.getByText(
    "Drop images into the message · other files attach below",
    { exact: true }
  );

  const editorDropSurface = composer.locator("[data-composer-editor-surface]");
  await editorDropSurface.dispatchEvent("dragenter", { dataTransfer });
  await expect(dropOverlay).toBeVisible();
  await editorDropSurface.dispatchEvent("drop", { dataTransfer });
  await droppedUploadCreated;
  await expect(dropOverlay).toHaveCount(0);
  const droppedImage = composer.locator('img[alt="dropped.png"]');
  await expect(droppedImage).toBeVisible();
  await expect(droppedImage).not.toHaveClass(/ProseMirror-selectednode/u);
  await expect
    .poll(() => droppedImage.evaluate((image) => image.closest("p")?.tagName))
    .toBe("P");
  await expect(body).toBeFocused();
  await expect
    .poll(() =>
      droppedImage.evaluate((image) => {
        const selection = window.getSelection();
        const parent = image.closest("p");
        let wrapper: Node | null = image;

        while (wrapper?.parentNode && wrapper.parentNode !== parent) {
          wrapper = wrapper.parentNode;
        }

        if (!parent || !selection?.isCollapsed) return false;

        const imageIndex = Array.prototype.indexOf.call(
          parent.childNodes,
          wrapper
        );

        // Right after the image: between the paragraph's children, or at the
        // start of the text that follows it.
        if (selection.anchorNode === parent) {
          return selection.anchorOffset === imageIndex + 1;
        }

        let next = wrapper?.nextSibling ?? null;

        while (next && next.nodeType !== Node.TEXT_NODE) next = next.firstChild;

        return selection.anchorNode === next && selection.anchorOffset === 0;
      })
    )
    .toBe(true);

  const pastedUploadCreated = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().includes("/api/mail/uploads?") &&
      response.status() === 201
  );

  await body.evaluate((editor) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", "Pasted caption");
    transfer.items.add(
      new File([new Uint8Array([137, 80, 78, 71])], "pasted.png", {
        type: "image/png",
      })
    );
    editor.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer,
      })
    );
  });
  await pastedUploadCreated;
  await expect(body).toContainText("Pasted caption");
  await expect(composer.locator('img[alt="pasted.png"]')).toBeVisible();
  await expect(page).toHaveURL(/\/mail\//u);
});

test("retries upload finalization without uploading the file again", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Desktop composer lifecycle");
  await openDemoMail(page);
  await expect(page).toHaveURL(/\/mail\//u);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  let contentUploads = 0;
  let completions = 0;
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());

    if (request.method() === "PUT" && pathname.startsWith(LOCAL_S3_PATH)) {
      contentUploads += 1;
    }
  });
  await page.route("**/api/mail/uploads/*/complete?**", async (route) => {
    completions += 1;

    if (completions === 1) {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: { code: "UNAVAILABLE", message: "Response was lost" },
        }),
      });

      return;
    }

    await route.continue();
  });

  await attachFiles(composer, {
    name: "finalize-retry.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("upload once"),
  });

  await expect(composer.getByText("Attached", { exact: true })).toBeVisible();
  expect(contentUploads).toBe(1);
  expect(completions).toBe(2);
  await composer.getByRole("button", { name: "Close composer" }).click();
});

test("places a large linked attachment in the message and lets it move with the text", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Desktop composer interactions"
  );
  await openDemoMail(page);
  await expect(page).toHaveURL(/\/mail\//u);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  const body = composer.getByRole("textbox", { name: "Message body" });
  await body.pressSequentially("Before");
  await body.press("Enter");
  await body.pressSequentially("After");

  let releaseUpload = () => {};

  const uploadGate = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });

  await page.route(`**${LOCAL_S3_PATH}**`, async (route) => {
    await uploadGate;
    await route.continue();
  });

  const filename = "quarterly-video.mp4";
  await attachFiles(composer, {
    name: filename,
    mimeType: "video/mp4",
    buffer: Buffer.alloc(4_000_000, 1),
  });
  const linkedAttachment = composer.locator("[data-linked-attachment-node]");
  await expect(linkedAttachment).toBeVisible();
  await expect(linkedAttachment).toContainText(filename);
  await expect(linkedAttachment).toContainText("Uploading");
  await expect
    .poll(() =>
      linkedAttachment.evaluate((attachment) =>
        attachment.parentElement?.classList.contains("ProseMirror-selectednode")
      )
    )
    .toBe(false);
  await expect
    .poll(() =>
      linkedAttachment.evaluate((attachment) => {
        const selection = window.getSelection();
        const parent = attachment.closest("p");
        let wrapper: Node | null = attachment;

        while (wrapper?.parentNode && wrapper.parentNode !== parent) {
          wrapper = wrapper.parentNode;
        }

        if (
          !parent ||
          !selection?.isCollapsed ||
          selection.anchorNode !== parent
        ) {
          return false;
        }

        const attachmentIndex = Array.prototype.indexOf.call(
          parent.childNodes,
          wrapper
        );

        return selection.anchorOffset === attachmentIndex + 1;
      })
    )
    .toBe(true);

  releaseUpload();
  await expect(linkedAttachment).toContainText("30-day link");
  await expect(composer.getByText(filename, { exact: true })).toHaveCount(1);

  await composer.getByRole("button", { name: "Undo" }).click();
  await expect(linkedAttachment).toHaveCount(0);
  await composer.getByRole("button", { name: "Redo" }).click();
  await expect(linkedAttachment).toContainText(filename);

  const attachmentIndex = () =>
    body.evaluate((editor) =>
      Array.from(editor.children).findIndex((child) =>
        child.querySelector("[data-linked-attachment-node]")
      )
    );

  const indexBeforeDrag = await attachmentIndex();
  const firstParagraph = body.locator("p").first();
  await linkedAttachment.dragTo(firstParagraph);
  await expect.poll(attachmentIndex).not.toBe(indexBeforeDrag);

  await linkedAttachment
    .getByRole("button", { name: `Remove ${filename}` })
    .click();
  await expect(linkedAttachment).toHaveCount(0);

  await composer.getByRole("button", { name: "Undo" }).click();
  await expect(linkedAttachment).toBeVisible();
  await expect(linkedAttachment).toContainText(filename);

  await linkedAttachment
    .getByRole("button", { name: `Remove ${filename}` })
    .click();
  await expect(linkedAttachment).toHaveCount(0);

  const cleanup = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      response.url().includes("/api/mail/uploads/") &&
      response.status() === 200
  );

  await composer.getByRole("button", { name: "Close composer" }).click();
  await cleanup;
});

test("keeps an attachment position when preflight changes it into a link", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Desktop composer interactions"
  );
  await openDemoMail(page);
  await expect(page).toHaveURL(/\/mail\//u);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  const body = composer.getByRole("textbox", { name: "Message body" });
  await body.pressSequentially("Before");
  await body.press("Enter");
  await body.pressSequentially("After");

  let preflightCount = 0;
  await page.route("**/api/mail/attachment-preflight", async (route) => {
    const request = z
      .object({ attachments: z.array(z.object({ uploadId: z.string() })) })
      .parse(route.request().postDataJSON());

    preflightCount += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        externalizedAttachments: preflightCount > 1 ? 1 : 0,
        linkedForwardedIds: [],
        linkedUploadIds:
          preflightCount > 1
            ? request.attachments.map((attachment) => attachment.uploadId)
            : [],
      }),
    });
  });

  const filename = "positioned.txt";
  await attachFiles(composer, {
    name: filename,
    mimeType: "text/plain",
    buffer: Buffer.from("positioned attachment"),
  });
  await expect(composer.getByText("Attached", { exact: true })).toBeVisible();
  await expect(composer.locator("[data-linked-attachment-node]")).toHaveCount(
    0
  );
  await expect.poll(() => preflightCount).toBe(1);

  await body.press("ControlOrMeta+Home");
  await body.pressSequentially("Changed ");
  const linkedAttachment = composer.locator("[data-linked-attachment-node]");
  await expect(linkedAttachment).toContainText(filename);
  await expect
    .poll(() =>
      linkedAttachment.evaluate(
        (attachment) => attachment.closest("p")?.textContent ?? ""
      )
    )
    .toContain("After");

  await composer.getByRole("button", { name: "Close composer" }).click();
});

test("previews a large inline image as the link that will be sent", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Desktop composer interactions"
  );
  await openDemoMail(page);
  await expect(page).toHaveURL(/\/mail\//u);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await composer
    .getByRole("combobox", { name: "To recipients" })
    .fill("karri@example.com");
  await composer
    .getByRole("combobox", { name: "To recipients" })
    .press("Enter");
  await composer
    .getByRole("textbox", { name: "Subject" })
    .fill("Large inline preview");
  await composer
    .getByRole("textbox", { name: "Message body" })
    .fill("See image.");

  const filename = "large-inline.png";
  await insertImages(composer, {
    name: filename,
    mimeType: "image/png",
    buffer: Buffer.alloc(4_000_000, 1),
  });

  const linkedImage = composer
    .locator("[data-linked-attachment-node]")
    .filter({ hasText: filename });

  await expect(linkedImage).toContainText("30-day link");
  await expect(composer.locator(`img[alt="${filename}"]`)).toHaveCount(0);
  await expect(composer.getByText(filename, { exact: true })).toHaveCount(1);

  const requestPromise = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/mail/messages"
  );

  await composer.getByRole("button", { name: "Send", exact: true }).click();
  const request = await requestPromise;

  const payload = z
    .object({
      attachments: z.array(
        z.object({ disposition: z.string(), contentId: z.string().optional() })
      ),
    })
    .parse(request.postDataJSON());

  expect(payload.attachments).toEqual([
    expect.objectContaining({ disposition: "attachment" }),
  ]);
  expect(payload.attachments[0]).not.toHaveProperty("contentId");
  await expect(composer).toHaveCount(0);
});

test("counts only the files the message holds against its limits", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Desktop composer interactions"
  );
  await openDemoMail(page);
  await expect(page).toHaveURL(/\/mail\//u);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  const filename = "undo-reserved-video.mp4";

  await attachFiles(composer, {
    name: filename,
    mimeType: "video/mp4",
    buffer: Buffer.alloc(4_000_000, 1),
  });
  const linkedAttachment = composer.locator("[data-linked-attachment-node]");
  await expect(linkedAttachment).toContainText("30-day link");
  await linkedAttachment
    .getByRole("button", { name: `Remove ${filename}` })
    .click();
  await expect(linkedAttachment).toHaveCount(0);

  await attachFiles(
    composer,
    Array.from({ length: 10 }, (_, index) => ({
      name: `replacement-${index + 1}.txt`,
      mimeType: "text/plain",
      buffer: Buffer.from(`replacement ${index + 1}`),
    }))
  );
  // The removed file isn't the message's any more, so ten more fit.
  await expect(composer.getByText("Attached", { exact: true })).toHaveCount(10);

  // Undo takes the ten out again, and then brings the removed file back;
  // history can't hold both at once, so undo never goes over the limit.
  await composer.getByRole("button", { name: "Undo" }).click();
  await expect(composer.getByText("Attached", { exact: true })).toHaveCount(0);
  await composer.getByRole("button", { name: "Undo" }).click();
  await expect(linkedAttachment).toBeVisible();
  await composer.getByRole("button", { name: "Close composer" }).click();
});

test("does not discard submitted uploads while send is in flight", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Desktop composer interactions"
  );
  await openDemoMail(page);
  await expect(page).toHaveURL(/\/mail\//u);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await composer
    .getByRole("combobox", { name: "To recipients" })
    .fill("karri@example.com");
  await composer
    .getByRole("combobox", { name: "To recipients" })
    .press("Enter");
  await composer
    .getByRole("textbox", { name: "Message body" })
    .fill("Submission ownership");
  await attachFiles(composer, {
    name: "claimed.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("claimed upload"),
  });
  await expect(composer.getByText("Attached", { exact: true })).toBeVisible();

  let releaseSend = () => {};

  const sendGate = new Promise<void>((resolve) => {
    releaseSend = resolve;
  });

  await page.route("**/api/mail/messages", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();

      return;
    }

    await sendGate;
    await route.continue();
  });

  await composer.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    composer.getByRole("combobox", { name: "To recipients" })
  ).toBeDisabled();
  await expect(
    composer.getByRole("textbox", { name: "Subject" })
  ).toBeDisabled();
  await expect(
    composer.getByRole("textbox", { name: "Message body" })
  ).toHaveAttribute("contenteditable", "false");
  await expect(
    composer.getByRole("button", { name: "Add attachments" })
  ).toBeDisabled();

  // Files dropped on it are taken (and ignored while it sends), not opened by the browser.
  const preventedFileDrop = await composer.evaluate((dialog) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(["ignored"], "ignored.txt", {
        type: "text/plain",
      })
    );

    const dragOver = new DragEvent("dragover", {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer,
    });

    const drop = new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer,
    });

    dialog.dispatchEvent(dragOver);
    dialog.dispatchEvent(drop);

    return dragOver.defaultPrevented && drop.defaultPrevented;
  });

  expect(preventedFileDrop).toBe(true);
  await composer.getByRole("button", { name: "Close composer" }).click();
  await expect(composer).toBeVisible();
  await expect(
    page.getByText("Wait for the message to finish sending", { exact: true })
  ).toBeVisible();

  releaseSend();
  await expect(composer).toHaveCount(0);
});

test("retries a transient send with the same request id", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Desktop composer lifecycle");
  await openDemoMail(page);
  await expect(page).toHaveURL(/\/mail\//u);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await composer
    .getByRole("combobox", { name: "To recipients" })
    .fill("karri@example.com");
  await composer
    .getByRole("combobox", { name: "To recipients" })
    .press("Enter");
  await composer
    .getByRole("textbox", { name: "Message body" })
    .fill("Idempotent retry");

  const requestIds: string[] = [];
  await page.route("**/api/mail/messages", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();

      return;
    }

    requestIds.push(
      z.object({ requestId: z.string() }).parse(route.request().postDataJSON())
        .requestId
    );

    if (requestIds.length === 1) {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: { code: "UNAVAILABLE", message: "Try again" },
        }),
      });

      return;
    }

    await route.continue();
  });

  await composer.getByRole("button", { name: "Send", exact: true }).click();
  await expect(composer).toHaveCount(0);
  expect(requestIds).toHaveLength(2);
  expect(requestIds[1]).toBe(requestIds[0]);
});

test("sends an attachment using its completed delivery check", async ({
  page,
}) => {
  await openDemoMail(page);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  const to = composer.getByRole("combobox", { name: "To recipients" });
  await to.fill("karri@example.com");
  await to.press("Enter");
  await composer
    .getByRole("textbox", { name: "Message body" })
    .fill("See notes");
  let checks = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/attachment-preflight")) checks++;
  });

  const checked = page.waitForResponse(
    (response) =>
      response.url().endsWith("/attachment-preflight") && response.ok()
  );

  await attachFiles(composer, {
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("notes"),
  });
  await checked;
  await expect(composer.getByText("Attached", { exact: true })).toBeVisible();

  const sent = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/mail/messages") &&
      response.request().method() === "POST"
  );

  await composer.getByRole("button", { name: "Send", exact: true }).click();
  expect((await sent).status()).toBe(201);
  expect(checks).toBe(1);
});

test("cancels final attachment preflight when composer unmounts", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Desktop composer lifecycle");
  await openDemoMail(page);
  await expect(page).toHaveURL(/\/mail\//u);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await composer
    .getByRole("combobox", { name: "To recipients" })
    .fill("karri@example.com");
  await composer
    .getByRole("combobox", { name: "To recipients" })
    .press("Enter");
  await composer
    .getByRole("textbox", { name: "Message body" })
    .fill("Do not send after close");

  const checked = page.waitForResponse(
    (response) =>
      response.url().endsWith("/attachment-preflight") && response.ok()
  );

  await attachFiles(composer, {
    name: "cancelled-preflight.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("cancelled preflight"),
  });
  await expect(composer.getByText("Attached", { exact: true })).toBeVisible();

  await checked;

  let releasePreflight = () => {};

  const preflightGate = new Promise<void>((resolve) => {
    releasePreflight = resolve;
  });

  let markPreflightStarted = () => {};

  const preflightStarted = new Promise<void>((resolve) => {
    markPreflightStarted = resolve;
  });

  await page.route("**/api/mail/attachment-preflight", async (route) => {
    markPreflightStarted();
    await preflightGate;
    await route.continue().catch(() => {});
  });
  let sendRequests = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/mail/messages"
    ) {
      sendRequests += 1;
    }
  });

  // The body changed after preview; sending needs a fresh check.
  await composer
    .getByRole("textbox", { name: "Message body" })
    .fill("Do not mail after close");
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  await preflightStarted;

  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === "PUT" &&
      new URL(r.url()).pathname.startsWith("/api/mail/drafts/")
  );

  await mailNavigation(page)
    .getByRole("link", { name: /^Customer care/u })
    .click();
  await expect(composer).toHaveCount(0);
  releasePreflight();

  const response = await saved;
  expect(new URL(response.url()).searchParams.get("mailboxId")).toBe(
    "mbx_demo_personal"
  );
  expect(await response.json()).toMatchObject({
    ok: true,
    draft: {
      bodyText: "Do not mail after close",
      attachments: [
        expect.objectContaining({ filename: "cancelled-preflight.txt" }),
      ],
    },
  });
  expect(sendRequests).toBe(0);
});

test("keeps the composer open until its attachment can be saved in Drafts", async ({
  page,
}) => {
  await openDemoMail(page);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  const subject = `Keep the receipt ${Date.now()}`;
  await composer.getByRole("textbox", { name: "Subject" }).fill(subject);
  let release = () => {};

  const held = new Promise<void>((resolve) => {
    release = resolve;
  });

  await page.route(`**${LOCAL_S3_PATH}**`, async (route) => {
    await held;
    await route.continue();
  });

  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=",
    "base64"
  );

  await attachFiles(composer, {
    name: "receipt.png",
    mimeType: "image/png",
    buffer: bytes,
  });
  await expect(
    composer.getByText("receipt.png", { exact: true })
  ).toBeVisible();
  await composer.getByRole("button", { name: "Close composer" }).click();
  await expect(
    page.getByText("Wait for attachments to finish uploading before closing")
  ).toBeVisible();
  await expect(composer).toBeVisible();
  release();
  await expect(composer.getByText("Attached", { exact: true })).toBeVisible();
  await composer.getByRole("button", { name: "Close composer" }).click();
  await expect(composer).toHaveCount(0);
  await page.goto("/mail/mbx_demo_personal/drafts");
  await page
    .getByRole("button", { name: `Open ${subject} from (no recipients)` })
    .click();
  await expect(
    composer.getByText("receipt.png", { exact: true })
  ).toBeVisible();

  const id = required(
    new URL(page.url()).searchParams.get("compose"),
    "the opened draft id"
  );

  const query = "?mailboxId=mbx_demo_personal";
  const response = await page.request.get(`/api/mail/drafts/${id}${query}`);

  const { draft } = z
    .object({
      draft: z.object({
        attachments: z.tuple([z.object({ uploadId: z.string() })]),
      }),
    })
    .parse(await response.json());

  const file = await page.request.get(
    `/api/mail/drafts/files/${draft.attachments[0].uploadId}${query}`
  );

  expect(await file.body()).toEqual(bytes);
  await composer.getByRole("button", { name: "Discard draft" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Discard draft" })
    .click();
});

test("prints the displayed rich text of a sent message with translation off", async ({
  page,
}) => {
  // Before the demo opens: the list may load this conversation right away.
  await page.route(
    "**/api/mail/conversations/conv_demo_launch?*",
    async (route) => {
      const response = await route.fetch();
      const body = conversationBodySchema.parse(await response.json());

      const sent = required(
        body.messages.find((message) => message.id === "msg_demo_07"),
        "seeded reply"
      );

      sent.bodyHtml =
        '<p>Project <strong>report</strong></p><a href="https://example.org/report.pdf">Download report</a>';
      sent.bodyText = "Project report. Download report";
      sent.quotedText = "Original budget < €300";
      sent.hasSeparateHtmlQuote = true;
      await route.fulfill({ response, json: body });
    }
  );
  await openDemoMail(page);
  await page
    .getByRole("button", { name: "Open The craft behind fast software" })
    .click();
  const message = page.locator('[data-message-id="msg_demo_07"]');
  await expect(
    message
      .frameLocator("iframe[title^='HTML body']")
      .getByRole("link", { name: "Download report" })
  ).toBeVisible();
  await message.getByRole("button", { name: "More actions" }).click();
  await expect(
    page.getByRole("menuitem", { name: /^Translate to/u })
  ).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Print", exact: true }).click();
  const printed = page.frameLocator('iframe[aria-hidden="true"]');
  await expect(
    printed.getByRole("link", { name: "Download report", includeHidden: true })
  ).toHaveAttribute("href", "https://example.org/report.pdf");
  await expect(printed.locator("strong")).toHaveText("report");
  await expect(printed.locator("blockquote")).toHaveText(
    "Original budget < €300"
  );
});

test("prints a plain-text forward whose only content is the quoted message", async ({
  page,
}) => {
  const quote = "-----Original Message-----\nInvoice 4815, total €320";
  await page.route(
    "**/api/mail/conversations/conv_demo_launch?*",
    async (route) => {
      const response = await route.fetch();
      const body = conversationBodySchema.parse(await response.json());

      const message = required(
        body.messages.find((entry) => entry.id === "msg_demo_07"),
        "seeded message"
      );

      Object.assign(message, {
        direction: "incoming",
        bodyHtml: null,
        bodyText: "",
        quotedText: quote,
      });
      await route.fulfill({ response, json: body });
    }
  );
  await openDemoMail(page);
  await page
    .getByRole("button", { name: "Open The craft behind fast software" })
    .click();
  const message = page.locator('[data-message-id="msg_demo_07"]');
  await message.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Print", exact: true }).click();
  const printed = page.frameLocator('iframe[aria-hidden="true"]');
  await expect(printed.locator("pre")).toHaveText(quote);
});

test("does not restart a retry after discarding the message", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Desktop composer lifecycle");
  await openDemoMail(page);
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal/u);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  let uploadIntents = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/mail/uploads"
    ) {
      uploadIntents += 1;
    }
  });
  let failNextUpload = true;
  await page.route(`**${LOCAL_S3_PATH}**`, async (route) => {
    if (failNextUpload) {
      failNextUpload = false;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Simulated upload failure" }),
      });

      return;
    }

    await route.continue();
  });

  const filename = "retry-close.txt";
  await attachFiles(composer, {
    name: filename,
    mimeType: "text/plain",
    buffer: Buffer.from("retry close"),
  });
  // A failed file offers Retry beside it.
  await expect(
    composer.getByRole("button", { name: `Retry ${filename}` })
  ).toBeVisible();
  expect(uploadIntents).toBe(1);

  let releaseDelete = () => {};

  const deleteGate = new Promise<void>((resolve) => {
    releaseDelete = resolve;
  });

  let markDeleteStarted = () => {};

  const deleteStarted = new Promise<void>((resolve) => {
    markDeleteStarted = resolve;
  });

  await page.route("**/api/mail/uploads/**", async (route) => {
    if (route.request().method() !== "DELETE") {
      await route.continue();

      return;
    }

    markDeleteStarted();
    await deleteGate;
    await route.continue().catch(() => {});
  });

  await composer.getByRole("button", { name: `Retry ${filename}` }).click();
  await deleteStarted;
  await composer.getByRole("button", { name: "Discard draft" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Discard draft" })
    .click();
  await expect(composer).toHaveCount(0);
  releaseDelete();

  // oxlint-disable-next-line landmines/no-fixed-sleep -- an upload that never starts has no event to wait for
  await page.waitForTimeout(300);
  expect(uploadIntents).toBe(1);
});

test("shows upload intent failures inside the attachment card", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Desktop composer interactions"
  );
  await openDemoMail(page);
  await expect(page).toHaveURL(/\/mail\//u);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await page.route("**/api/mail/uploads?**", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();

      return;
    }

    // The status follows the code, as every API failure's does.
    await route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        error: { code: "BAD_REQUEST", message: "Simulated intent failure" },
      }),
    });
  });

  const filename = "intent-failure.txt";
  await attachFiles(composer, {
    name: filename,
    mimeType: "text/plain",
    buffer: Buffer.from("intent failure"),
  });
  const card = composer.locator("[data-linked-attachment-node]");
  await expect(card).toContainText(filename);
  await expect(card).toContainText("Upload failed");
  // The file's row says why, in the server's words.
  await expect(
    composer
      .getByRole("list", { name: "Attachments" })
      .getByText("Simulated intent failure")
  ).toBeVisible();

  await composer.getByRole("button", { name: "Close composer" }).click();
});

for (const field of ["Cc", "Bcc"] as const) {
  test(`follows up on ${field}-only mail and keeps the recipient in ${field}`, async ({
    page,
  }) => {
    // `alchemy dev`'s Email Sending reads To even for a Cc- or Bcc-only
    // message (workers-sdk#16789), so the send fails here; Cloudflare's
    // takes it. The stack tests give it a To (test/stack/mailbox.ts).
    test.fail(true, "Local Email Sending needs a To (workers-sdk#16789)");
    await openDemoMail(page);
    await expect(page).toHaveURL(/mbx_demo_personal$/u);

    const mailboxId = "mbx_demo_personal";
    const colleague = "colleague@example.test";

    const sent = await page.request.post("/api/mail/messages", {
      data: {
        mailboxId,
        requestId: crypto.randomUUID(),
        [field.toLowerCase()]: [colleague],
        subject: `${field} follow-up`,
        bodyText: "First note",
      },
    });

    expect(sent.status()).toBe(201);

    const { conversationId } = z
      .object({
        conversationId: z.string(),
        transportState: z.literal("submitted"),
      })
      .parse(await sent.json());

    await page.goto(`/mail/${mailboxId}/sent/${conversationId}`);
    await page.getByRole("button", { name: "Follow up", exact: true }).click();

    const form = page.locator("form").filter({
      has: page.getByRole("textbox", { name: "Reply", exact: true }),
    });

    await form
      .getByRole("textbox", { name: "Reply", exact: true })
      .fill("Second note");
    await form.getByRole("button", { name: `Remove ${colleague}` }).click();
    const send = form.getByRole("button", { name: "Send", exact: true });
    await expect(send).toBeDisabled();

    const recipients = form.getByRole("combobox", {
      name: `${field} recipients`,
    });

    await recipients.fill(colleague);
    await recipients.press("Enter");

    const response = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new URL(r.url()).pathname.endsWith("/replies")
    );

    await send.click();
    const reply = await response;
    expect(reply.status()).toBe(201);
    expect(await reply.json()).toMatchObject({ transportState: "submitted" });

    const conversation = await page.request.get(
      `/api/mail/conversations/${conversationId}?mailboxId=${mailboxId}`
    );

    expect((await conversation.json()).messages).toContainEqual(
      expect.objectContaining({
        bodyText: "Second note",
        toAddresses: [],
        ccAddresses: field === "Cc" ? [colleague] : [],
        bccAddresses: field === "Bcc" ? [colleague] : [],
      })
    );
  });
}

test("offers Reply and Reply all on a group message", async ({ page }) => {
  await openDemoMail(page);
  await page
    .getByRole("button", { name: "Open Your Workers architecture review" })
    .click();

  const message = page.locator('[data-message-id="msg_demo_02"]');
  await expandMessage(message);
  await expect(
    message.getByRole("button", { name: "Reply to this message" })
  ).toBeVisible();
  const replyForm = page.getByRole("region", { name: "Reply", exact: true });
  await expect(replyForm).toHaveCount(0);
  // Secondary reply modes live in the message's More menu.
  await message.getByRole("button", { name: "More actions" }).click();
  await page
    .getByRole("menuitem", { name: "Reply all to this message" })
    .click();
  await expect(
    replyForm.getByRole("button", { name: "Reply mode" })
  ).toHaveText(/Reply all/u);
  await expect(page.getByText("2 people", { exact: true })).toBeVisible();
  await message.getByRole("button", { name: "Reply to this message" }).click();
  await replyForm.getByRole("button", { name: "Cc", exact: true }).click();
  const replyCc = replyForm.getByRole("combobox", { name: "Cc recipients" });
  await replyCc.fill("kate");
  // The demo also has an outsider using Kate's name; pick her real address.
  await page
    .getByRole("option", { name: /Kate Morgan kate@demo\.example/u })
    .click();
  await expect(
    replyForm.getByText("Kate Morgan", { exact: true })
  ).toBeVisible();
  await replyForm.getByRole("button", { name: /Remove kate@/u }).click();

  const replyUploadCreated = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().includes("/api/mail/uploads?") &&
      response.status() === 201
  );

  const replyDropPrevented = await replyForm.evaluate((reply) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([new Uint8Array(4_000_000)], "reply-note.txt", {
        type: "text/plain",
      })
    );

    const dragOver = new DragEvent("dragover", {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer,
    });

    const drop = new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer,
    });

    reply.dispatchEvent(dragOver);
    reply.dispatchEvent(drop);

    return dragOver.defaultPrevented && drop.defaultPrevented;
  });

  expect(replyDropPrevented).toBe(true);
  await replyUploadCreated;
  await expect(
    replyForm.getByText("30-day link", { exact: true })
  ).toBeVisible();
  // The link card is in the text now, so the reply box isn't empty.
  await replyForm
    .getByRole("textbox", { name: "Reply" })
    .pressSequentially("Following up privately.");
  await replyForm.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page).toHaveURL(/\/mail\/[^/]+\/sent\/conv_[^/]+$/u);

  // The sent message's HTML shows in its frame.
  const sentBody = page
    .getByLabel("Reading pane", { exact: true })
    .frameLocator('iframe[title^="HTML body"]');

  await expect(
    sentBody.getByText("Following up privately.", { exact: false })
  ).toBeVisible();
  // As in a new message, the linked file is a download link in the text.
  await expect(
    sentBody.getByRole("link", { name: /^reply-note\.txt\s*Download file/u })
  ).toBeVisible();
});

test("permanently deletes a selected conversation from Trash", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Destructive bulk action is covered once"
  );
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

  const subject = `Permanent delete ${Date.now()}`;

  const created = z.object({ conversationId: z.string() }).parse(
    await page.evaluate(async (messageSubject) => {
      const response = await fetch("/api/mail/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          mailboxId: "mbx_demo_personal",
          to: ["delete-test@example.com"],
          cc: [],
          bcc: [],
          subject: messageSubject,
          bodyText: "Temporary conversation used by the permanent-delete test.",
          attachments: [],
        }),
      });

      if (!response.ok) throw new Error(await response.text());

      return response.json();
    }, subject)
  );

  await page.goto("/mail/mbx_demo_personal/sent");
  await expect(
    page.getByRole("button", { name: `Open ${subject}` })
  ).toBeVisible();
  await page.getByRole("button", { name: `Select ${subject}` }).click();
  await expect(
    page.getByRole("button", { name: "Move selected", exact: true })
  ).toBeDisabled();
  await page.getByRole("button", { name: "Move selected to Trash" }).click();
  await expect(
    page.getByText("1 conversation moved to Trash", { exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: `Open ${subject}` })
  ).toHaveCount(0);

  await folderButton(page, "Trash").click();
  await expect(
    page.getByRole("button", { name: `Open ${subject}` })
  ).toBeVisible();
  await page.getByRole("button", { name: `Select ${subject}` }).click();
  const reader = await page.context().newPage();
  await reader.goto(`/mail/mbx_demo_personal/trash/${created.conversationId}`);
  await expect(
    reader.getByRole("heading", { name: subject, exact: true })
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Delete selected permanently" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Delete permanently?" })
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Delete permanently", exact: true })
    .click();
  await expect(
    page.getByText("1 conversation deleted permanently", { exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: `Open ${subject}` })
  ).toHaveCount(0);

  const deletedStatus = await page.evaluate(async (conversationId) => {
    const response = await fetch(
      `/api/mail/conversations/${encodeURIComponent(conversationId)}?mailboxId=mbx_demo_personal`
    );

    return response.status;
  }, created.conversationId);

  expect(deletedStatus).toBe(404);
  await expect(reader).toHaveURL(/\/mail\/mbx_demo_personal\/trash$/u);
  await expect(
    reader.getByRole("heading", { name: subject, exact: true })
  ).toHaveCount(0);
  await reader.close();
});

test("opens a forwarded message in the corner composer", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Composer path is covered once"
  );
  await openDemoMail(page);
  await page
    .getByRole("button", { name: "Open The craft behind fast software" })
    .click();

  const message = page.locator('[data-message-id="msg_demo_01"]');
  await expandMessage(message);
  await message.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Forward", exact: true }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await expect(composer).toBeVisible();
  await expect(
    composer.getByText("Forwarding Kai Lindqvist", { exact: true })
  ).toBeVisible();
  await expect(composer.getByPlaceholder("Subject")).toHaveValue(
    "Fwd: The craft behind fast software"
  );
  const saved = draftSaved(page);
  await composer
    .getByRole("textbox", { name: "Message body" })
    .fill("Please review this.");
  await saved;

  const source = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
      "/api/mail/messages/msg_demo_01/forward-source"
  );

  await page.reload();
  expect((await source).status()).toBe(200);
  await expect(
    composer.getByText("Forwarding Kai Lindqvist", { exact: true })
  ).toBeVisible();
  await expect(
    composer.getByRole("textbox", { name: "Message body" })
  ).toContainText("Please review this.");
});

// The tests below change demo mail other tests read, so they run last.

test("closing the composer goes back to where it opened", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Composer history is covered once"
  );
  await openDemoMail(page);
  await folderButton(page, "Archive").click();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\/archive$/u);

  const composer = page.getByRole("dialog", { name: "New message" });
  const body = composer.getByRole("textbox", { name: "Message body" });

  const writeAndSave = async (text: string) => {
    await page.getByRole("button", { name: "New message" }).click();
    const saved = draftSaved(page);
    await body.click();
    await page.keyboard.type(text);
    await saved;
  };

  // Closed, its draft stays in Drafts; Back then leaves Archive, and
  // Forward opens the draft again.
  await writeAndSave("Kept for later");
  await composer.getByRole("button", { name: "Close composer" }).click();
  await expect(composer).toHaveCount(0);
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\/archive$/u);
  await page.goBack();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal$/u);
  await page.goForward();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\/archive$/u);
  await expect(composer).toHaveCount(0);
  await page.goForward();
  await expect(body).toContainText("Kept for later");
  await composer.getByRole("button", { name: "Close composer" }).click();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\/archive$/u);

  // Discarded, Forward doesn't bring it back.
  await writeAndSave("Thrown away");
  await composer.getByRole("button", { name: "Discard draft" }).click();
  await page
    .getByRole("alertdialog", { name: "Discard this draft?" })
    .getByRole("button", { name: "Discard draft" })
    .click();
  await expect(composer).toHaveCount(0);
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\/archive$/u);
  await page.goForward();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\/archive$/u);
  await expect(composer).toHaveCount(0);

  // Sent, Back leaves the page it was written on and doesn't reopen it.
  await folderButton(page, "Inbox").click();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal$/u);
  await page.getByRole("button", { name: "New message" }).click();
  const to = composer.getByRole("combobox", { name: "To recipients" });
  await to.fill("grace@example.net");
  await to.press("Enter");
  await composer.getByPlaceholder("Subject").fill("Sent from history");
  await body.fill("Sent and gone");
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  await expect(composer).toHaveCount(0);
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal$/u);
  await page.goBack();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\/archive$/u);
  await expect(composer).toHaveCount(0);
  await page.goForward();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal$/u);
  await page.goForward();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal$/u);
  await expect(composer).toHaveCount(0);
});

test("closing a new message stays on the conversation opened beside it", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Phones cover the list");
  await openDemoMail(page);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await expect(composer).toBeVisible();
  await page
    .getByRole("button", { name: /^Open The craft behind fast software/u })
    .click();
  await expect(page).toHaveURL(/\/inbox\/conv_\w+\?compose=/u);
  await composer.getByRole("button", { name: "Close composer" }).click();
  await expect(composer).toHaveCount(0);
  await expect(page).toHaveURL(/\/inbox\/conv_\w+$/u);
});

test("discarding the open draft from Drafts closes it without saving", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "The corner composer beside the list"
  );
  await openDemoMail(page);
  await folderButton(page, "Drafts").click();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\/drafts$/u);
  const composer = await compose(page);
  const saved = draftSaved(page);
  await composer.getByPlaceholder("Subject").fill("Discarded from the list");
  await saved;
  // An edit the next save would write.
  await composer
    .getByRole("textbox", { name: "Message body" })
    .fill("Not saved yet");

  let saves = 0;
  page.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      new URL(request.url()).pathname.startsWith("/api/mail/drafts/")
    ) {
      saves += 1;
    }
  });

  await selectConversations(page, ["Discarded from the list"]);
  await page.getByRole("button", { name: "Discard selected drafts" }).click();
  await expect(page.getByText("1 draft discarded")).toBeVisible();
  await expect(composer).toHaveCount(0);
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\/drafts$/u);
  // oxlint-disable-next-line landmines/no-fixed-sleep -- a save that never comes has no event to wait for
  await page.waitForTimeout(500);
  expect(saves).toBe(0);
  await expect(page.getByText(/Could not save|another window/u)).toHaveCount(0);
});

/** The reading pane's scrolling box around the open conversation. */
function readerScroll(page: Page) {
  return page
    .getByRole("article")
    .first()
    .evaluate((article) => {
      let box = article.parentElement;

      while (box && getComputedStyle(box).overflowY !== "auto") {
        box = box.parentElement;
      }

      return box?.scrollTop ?? -1;
    });
}

test("Next opens the next conversation at its top", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "The reader bar is covered once"
  );

  // Every conversation long enough to scroll.
  await page.route("**/api/mail/conversations/*?*", async (route) => {
    const response = await route.fetch();
    const body = conversationBodySchema.parse(await response.json());

    for (const message of body.messages) {
      // A plain-text message, as the server sends one.
      message.bodyHtml = null;
      message.bodyText = Array.from(
        { length: 200 },
        (_, index) => `Long conversation line ${index + 1}`
      ).join("\n");
    }

    await route.fulfill({ response, json: body });
  });

  await openDemoMail(page);
  await page
    .getByRole("button", { name: /^Open Your Workers architecture review/u })
    .click();
  await expect(page).toHaveURL(/\/inbox\/conv_demo_edgeworks$/u);
  await expect(
    page.getByText("Long conversation line 200").first()
  ).toBeVisible();

  await page.getByRole("article").first().hover();
  await page.mouse.wheel(0, 2000);
  await expect.poll(() => readerScroll(page)).toBeGreaterThan(1000);

  await page.getByRole("button", { name: "Next conversation" }).click();
  await expect(page).not.toHaveURL(/conv_demo_edgeworks/u);
  await expect(
    page
      .getByRole("region", { name: "Conversation" })
      .getByRole("heading", { name: "Your Workers architecture review" })
  ).toHaveCount(0);
  await expect(
    page.getByText("Long conversation line 200").first()
  ).toBeVisible();
  expect(await readerScroll(page)).toBe(0);
});

test("a message taller than the pane is read once scrolled through", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Read state is covered once");
  await openDemoMail(page);
  await mailNavigation(page)
    .getByRole("link", { name: /^Customer care/u })
    .click();

  // The first message fills the pane; the unread one below it, received
  // here, has an HTML body many panes tall, laid out in its frame only after
  // the conversation opens.
  await page.route(
    "**/api/mail/conversations/conv_demo_customer3?*",
    async (route) => {
      const response = await route.fetch();
      const body = conversationBodySchema.parse(await response.json());

      const first = required(
        body.messages.find((message) => message.id === "msg_demo_10"),
        "the conversation starts with msg_demo_10"
      );

      const tall = required(
        body.messages.find((message) => message.id === "msg_demo_11"),
        "the conversation goes on with msg_demo_11"
      );

      first.bodyText = Array.from(
        { length: 80 },
        (_, index) => `Visible message line ${index + 1}`
      ).join("\n");

      for (const [key, value] of Object.entries(first)) {
        if (key.startsWith("from")) tall[key] = value;
      }

      tall.direction = "incoming";
      tall.isRead = false;
      tall.bodyHtml = `<h2>Release notes</h2>${Array.from(
        { length: 400 },
        (_, index) => `<p>Tall message paragraph ${index + 1}</p>`
      ).join("")}`;

      await route.fulfill({ response, json: body });
    }
  );

  const readMessageIds = new Set<string>();
  page.on("request", (request) => {
    const messageId = new URL(request.url()).pathname.match(
      /\/api\/mail\/messages\/([^/]+)\/read$/u
    )?.[1];

    if (
      request.method() === "PATCH" &&
      messageId &&
      readChangeSchema.safeParse(request.postDataJSON()).data?.isRead === true
    ) {
      readMessageIds.add(messageId);
    }
  });

  await page
    .getByRole("button", { name: "Open Shared inbox notifications" })
    .click();
  await expect.poll(() => readMessageIds.has("msg_demo_10")).toBe(true);

  const tall = page.locator('[data-message-id="msg_demo_11"]');
  await expect(
    tall
      .frameLocator('iframe[title^="HTML body"]')
      .getByText("Tall message paragraph 400")
  ).toBeAttached();
  // oxlint-disable-next-line landmines/no-fixed-sleep -- a read that never comes has no event to wait for
  await page.waitForTimeout(1000);
  expect(readMessageIds.has("msg_demo_11")).toBe(false);

  // Scrolled through smoothly, a little at a time, as a reader does: the
  // message comes into view a few pixels at first.
  await page.getByRole("article").first().hover();

  for (let step = 0; step < 150 && !readMessageIds.has("msg_demo_11"); step++) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- scrolling is a series of steps, in order
    await page.mouse.wheel(0, 40);
    // Lets a frame render the scroll before the next step.
    // oxlint-disable-next-line eslint/no-await-in-loop -- as above
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          requestAnimationFrame(resolve);
        })
    );
  }

  await expect.poll(() => readMessageIds.has("msg_demo_11")).toBe(true);
});

test("a long message scrolls in the composer, with Send in sight", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "The phone's composer");
  await openDemoMail(page);
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await composer.getByRole("textbox", { name: "Message body" }).click();
  await page.keyboard.insertText(
    "A long paragraph of a long message. ".repeat(80)
  );

  await expect(
    composer.getByRole("button", { name: "Send", exact: true })
  ).toBeInViewport({ ratio: 1 });
  await composer.getByRole("button", { name: "Discard draft" }).click();
  await page
    .getByRole("alertdialog", { name: "Discard this draft?" })
    .getByRole("button", { name: "Discard draft" })
    .click();
  await expect(composer).toHaveCount(0);
});

test("the original message stays open as the composer's draft is first saved", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Desktop composer interactions"
  );
  await openDemoMail(page);
  await page
    .getByRole("button", { name: /^Open Your Workers architecture review/u })
    .click();
  await expect(page).toHaveURL(/\/inbox\/conv_demo_edgeworks$/u);

  // The first save waits until the original message is open.
  const sheet = page.getByRole("dialog", { name: "Original message" });
  const heldSaves: Route[] = [];

  await page.route("**/api/mail/drafts/**", (route) => {
    heldSaves.push(route);
  });

  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await composer.getByRole("textbox", { name: "Message body" }).click();
  await page.keyboard.type("Saved while the original is open");
  // Out of the way of the message's menu.
  await composer.getByRole("button", { name: "Minimize composer" }).click();

  const message = page.locator('[data-message-id="msg_demo_02"]');
  await message.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Show original" }).click();
  await expect(sheet).toBeVisible();
  // Let them go before dropping the handler: unrouting settles held requests.
  await Promise.all(heldSaves.map((route) => route.continue()));
  await page.unroute("**/api/mail/drafts/**");

  await expect(page).toHaveURL(/[?&]compose=new-drf_/u);
  await expect(sheet).toBeVisible();

  // Back still closes it, to the conversation and its composer.
  await page.goBack();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/inbox\/conv_demo_edgeworks\?compose=/u);
});

test("a message marked unread stays unread while it is on screen", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Read state is covered once");
  await openDemoMail(page);

  // Opened once, the message is read.
  const conversationUrl = "/mail/mbx_demo_personal/inbox/conv_demo_edgeworks";
  await page.goto(conversationUrl);
  await expect
    .poll(async () => {
      const response = await page.request.get(
        "/api/mail/conversations/conv_demo_edgeworks?mailboxId=mbx_demo_personal"
      );

      return z
        .object({ messages: z.array(z.object({ isRead: z.boolean() })) })
        .parse(await response.json())
        .messages.every((message) => message.isRead);
    })
    .toBe(true);

  // Opened again, it arrives read; marked unread, nothing reads it again.
  await page.reload();

  const readChanges: boolean[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "PATCH" &&
      new URL(request.url()).pathname === "/api/mail/messages/msg_demo_02/read"
    ) {
      readChanges.push(readChangeSchema.parse(request.postDataJSON()).isRead);
    }
  });

  const message = page.locator('[data-message-id="msg_demo_02"]');
  await message.getByRole("button", { name: "More actions" }).click();
  await page
    .getByRole("menuitem", { name: "Mark as unread from here" })
    .click();
  await expect.poll(() => readChanges).toEqual([false]);
  // oxlint-disable-next-line landmines/no-fixed-sleep -- a change that never comes has no event to wait for
  await page.waitForTimeout(1500);
  expect(readChanges).toEqual([false]);
});

/** The next save of a draft that succeeds. */
function draftSaved(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      new URL(response.url()).pathname.startsWith("/api/mail/drafts/") &&
      response.ok()
  );
}

/** Opens a new message with `text` in it, saved once given. */
async function compose(page: Page, text?: string) {
  await page.getByRole("button", { name: "New message" }).click();
  const composer = page.getByRole("dialog", { name: "New message" });
  await expect(page).toHaveURL(/\?compose=new-drf_/u);

  if (text) {
    const saved = draftSaved(page);
    await composer.getByRole("textbox", { name: "Message body" }).click();
    await page.keyboard.type(text);
    await saved;
  }

  return composer;
}

const EDGEWORKS = /^Open Your Workers architecture review/u;

test("Back closes the composer, and Forward opens its draft again", async ({
  page,
}) => {
  await openDemoMail(page);
  const composer = await compose(page, "Closed by Back");

  await page.goBack();
  await expect(composer).toHaveCount(0);
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal$/u);

  await page.goForward();
  await expect(page).toHaveURL(/\?compose=new-drf_/u);
  await expect(
    composer.getByRole("textbox", { name: "Message body" })
  ).toContainText("Closed by Back");
});

test("the composer stays open through Next and a reload", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Composer history");
  await openDemoMail(page);
  await page.getByRole("button", { name: EDGEWORKS }).click();
  await expect(page).toHaveURL(/\/conv_demo_edgeworks$/u);
  const composer = await compose(page, "Kept through Next");
  const body = composer.getByRole("textbox", { name: "Message body" });

  await page.getByRole("button", { name: "Next conversation" }).click();
  await expect(page).toHaveURL(/\/inbox\/conv_[^/?]+\?compose=new-drf_/u);
  await expect(page).not.toHaveURL(/conv_demo_edgeworks/u);
  await expect(body).toContainText("Kept through Next");

  await page.reload();
  await expect(body).toContainText("Kept through Next");

  // Next after the reload stays in the page: the composer is still there.
  await page.getByRole("button", { name: "Next conversation" }).click();
  await expect(page).toHaveURL(/\/inbox\/conv_[^/?]+\?compose=new-drf_/u);
  await expect(body).toContainText("Kept through Next");
});

test("a link with ?compose= opens its draft over the conversation", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Composer history");
  await openDemoMail(page);
  const composer = await compose(page, "Opened from a link");

  const draftId = required(
    /[?&]compose=new-(drf_[^&]+)/u.exec(page.url())?.[1],
    "the draft's id in the URL"
  );

  await composer.getByRole("button", { name: "Close composer" }).click();
  await expect(composer).toHaveCount(0);

  const draftReads: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());

    if (request.method() === "GET" && pathname.startsWith("/api/mail/drafts")) {
      draftReads.push(pathname);
    }
  });
  await page.goto(
    `/mail/mbx_demo_personal/inbox/conv_demo_edgeworks?compose=${draftId}`
  );
  await expect(
    composer.getByRole("textbox", { name: "Message body" })
  ).toContainText("Opened from a link");
  await expect(
    page.getByRole("heading", { name: /^Your Workers architecture review/u })
  ).toBeVisible();
  expect(draftReads).toEqual([`/api/mail/drafts/${draftId}`]);
});

test("a notification clicked while composing keeps the composer", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Composer history");
  await openDemoMail(page);
  const composer = await compose(page, "Interrupted by a notification");
  const body = composer.getByRole("textbox", { name: "Message body" });

  // What sw.js posts to the open app for a clicked notification.
  await page.evaluate(() => {
    navigator.serviceWorker.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "open",
          url: `${window.location.origin}/mail/mbx_demo_personal/inbox/conv_demo_edgeworks`,
        },
      })
    );
  });

  await expect(page).toHaveURL(/\/conv_demo_edgeworks\?compose=new-drf_/u);
  await expect(body).toContainText("Interrupted by a notification");

  // Closing it goes to its list, the composer still open.
  await page.getByRole("button", { name: "Close reading pane" }).click();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_personal\?compose=new-drf_/u);
  await expect(body).toContainText("Interrupted by a notification");
});

const conversationListSchema = z.looseObject({
  conversations: z.array(z.looseObject({ conversationId: z.string() })),
});

test("Next on a phone goes past the loaded page of the list", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "The list hides on phones");

  // The shared inbox (three conversations) comes two a page.
  const ids: string[] = [];

  await page.route(
    (url) => url.pathname === "/api/mail/conversations",
    async (route) => {
      const url = new URL(route.request().url());

      if (
        url.searchParams.get("mailboxId") !== "mbx_demo_support" ||
        url.searchParams.get("folder") !== "inbox"
      ) {
        await route.continue();

        return;
      }

      const nextPage = url.searchParams.get("cursor") === "e2e-page-2";
      url.searchParams.delete("cursor");
      const response = await route.fetch({ url: url.toString() });
      const body = conversationListSchema.parse(await response.json());
      ids.splice(
        0,
        ids.length,
        ...body.conversations.map((item) => item.conversationId)
      );

      await route.fulfill({
        response,
        json: nextPage
          ? {
              ...body,
              conversations: body.conversations.slice(2),
              nextCursor: null,
            }
          : {
              ...body,
              conversations: body.conversations.slice(0, 2),
              nextCursor: "e2e-page-2",
            },
      });
    }
  );

  await openDemoMail(page);
  await page
    .getByRole("navigation", { name: "Mailboxes" })
    .getByRole("button", { name: "Switch mailbox" })
    .click();
  await page
    .getByRole("dialog", { name: "Mailboxes" })
    .getByRole("button", { name: /^Customer care/u })
    .click();
  await expect(page).toHaveURL(/\/mail\/mbx_demo_support$/u);

  const rows = page
    .getByRole("region", { name: "Conversation list" })
    .getByRole("button", { name: /^Open /u });

  await expect(rows).toHaveCount(2);

  await rows.nth(1).click();
  const [, second, third] = ids;
  await expect(page).toHaveURL(
    new RegExp(`/inbox/${required(second, "a second conversation")}$`, "u")
  );

  await page.getByRole("button", { name: "Next conversation" }).click();
  await expect(page).toHaveURL(
    new RegExp(`/inbox/${required(third, "a third conversation")}$`, "u")
  );
});

test("a reply sent on a phone keeps the conversation where it was", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "Phones scroll the conversation on its own");
  await openDemoMail(page);
  await page
    .getByRole("button", { name: /^Open Intro: design systems meetup/u })
    .click();
  await expect(page).toHaveURL(/\/inbox\/conv_demo_meetup$/u);
  await page
    .getByRole("button", { name: /^Reply/u })
    .last()
    .click();

  const reply = page.getByRole("textbox", { name: "Reply" });

  await reply.fill("Thanks for letting me know.");

  // Scrolled down to the reply, then sampled on every frame until the sent
  // reply is in the thread.
  // Whatever scrolls the conversation on a phone: its nearest scrolling box.
  await page
    .getByRole("article")
    .first()
    .evaluate((article) => {
      let box = article.parentElement;

      while (box && !/auto|scroll/u.test(getComputedStyle(box).overflowY)) {
        box = box.parentElement;
      }

      if (box) box.dataset["e2eScroller"] = "";
    });

  const reader = page.locator("[data-e2e-scroller]");

  const scrolled = await reader.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    element.dataset.lowestScroll = String(element.scrollTop);

    const sample = () => {
      element.dataset.lowestScroll = String(
        Math.min(Number(element.dataset.lowestScroll), element.scrollTop)
      );
      requestAnimationFrame(sample);
    };

    requestAnimationFrame(sample);

    return element.scrollTop;
  });

  expect(scrolled).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  // The sent reply's HTML shows in its frame.
  await expect(
    page
      .getByRole("article")
      .last()
      .frameLocator('iframe[title^="HTML body"]')
      .getByText("Thanks for letting me know.")
  ).toBeVisible();
  await expect(reply).toHaveCount(0);
  // The reply joined this conversation, which stayed open.
  await expect(page).toHaveURL(/\/inbox\/conv_demo_meetup$/u);

  // It never went back to the top on the way.
  expect(
    Number(await reader.getAttribute("data-lowest-scroll"))
  ).toBeGreaterThan(scrolled / 2);
});
