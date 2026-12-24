import { expect, test } from "playwright/test";
import type { Page } from "playwright/test";

import { openDemoMail } from "./demo.ts";

/**
 * The signature's editor (contenteditable) and its image uploads. The other
 * mail settings forms are Play tests (test/play/mail-settings.play.test.ts).
 */

async function openDemo(page: Page) {
  await openDemoMail(page);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
}

/** Settings → Signature shows it; Add or Edit opens its form. */
async function editSignature(page: Page) {
  await page.goto("/settings/signature");
  await page
    .getByRole("button", { name: /^(Add a signature|Edit your signature)$/u })
    .click();
}

/**
 * The signature editor in its dialog; the page also shows the saved
 * signature in a read-only editor of the same name.
 */
const signatureEditor = (page: Page) =>
  page
    .getByRole("dialog", { name: /^(Add a signature|Edit your signature)$/u })
    .getByRole("textbox", { name: "Your signature" });

test("signature keeps a switch changed during Save", async ({ page }) => {
  await openDemo(page);
  await editSignature(page);
  await signatureEditor(page).fill("Jane from finance");
  const replies = page.getByRole("switch", { name: "Replies and forwards" });
  const updated = !(await replies.isChecked());
  const save = page.getByRole("button", { name: "Save signature" });
  let release = () => {};

  const held = new Promise<void>((resolve) => {
    release = resolve;
  });

  const endpoint = (url: URL) => url.pathname === "/api/mail/signature";
  await page.route(endpoint, async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.continue();
  });

  const pending = page.waitForRequest(
    (r) => endpoint(new URL(r.url())) && r.method() === "PUT"
  );

  await save.click();
  await pending;

  try {
    await replies.click();
  } finally {
    release();
  }

  await expect(save).toBeEnabled();
  await expect(replies).toBeChecked({ checked: updated });
  await save.click();
  // Save reads "Saving…" meanwhile: the dialog going is what says it saved.
  await expect(page.getByRole("dialog").filter({ has: replies })).toHaveCount(
    0
  );
  // Reloaded, the editor shows what was saved.
  await editSignature(page);
  await expect(replies).toBeChecked({ checked: updated });
});

test("signature rejects oversized images before upload and recovers a failed image", async ({
  page,
}) => {
  await openDemo(page);
  await editSignature(page);
  await signatureEditor(page).fill("Finance");
  const save = page.getByRole("button", { name: "Save signature" });
  const picker = page.getByRole("button", { name: "Insert inline image" });
  const intents: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/mail/uploads"
    ) {
      intents.push(request.postDataJSON().filename);
    }
  });

  async function chooseImage(name: string, buffer: Buffer) {
    const chooser = page.waitForEvent("filechooser");
    await picker.click();
    await (await chooser).setFiles({ name, mimeType: "image/png", buffer });
  }

  await chooseImage("too-big.png", Buffer.alloc(1_000_001));
  await expect(
    page.getByText(/Images are limited to 1 MB each.*too-big\.png/u)
  ).toBeVisible();
  expect(intents).toEqual([]);

  await page.route(
    "**/cdn-cgi/local/r2/s3/**",
    (route) => route.fulfill({ status: 503 }),
    { times: 1 }
  );
  await chooseImage(
    "logo.png",
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO6RrHkAAAAASUVORK5CYII=",
      "base64"
    )
  );
  const retry = page.getByRole("button", { name: "Retry logo.png" });
  await expect(retry).toBeVisible();
  await save.click();
  await expect(
    page.getByText("Retry or remove logo.png before saving")
  ).toBeVisible();
  await retry.click();
  await expect(
    page.getByRole("button", { name: "Remove logo.png" })
  ).toBeHidden();
  await save.click();
  await expect(
    page.getByText("Signature saved", { exact: true })
  ).toBeVisible();
  // Reloaded, the editor shows what was saved.
  await editSignature(page);
  await expect(
    signatureEditor(page).getByRole("img", { name: "logo.png", exact: true })
  ).toBeVisible();
  expect(intents).toEqual(["logo.png", "logo.png"]);

  // Later tests write mail without it.
  await page.request.put("/api/mail/signature", {
    data: { html: "", text: "" },
  });
});
