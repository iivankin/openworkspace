import { expect, test } from "playwright/test";
import type { Page } from "playwright/test";

const open = async (page: Page, html = "") => {
  await page.goto(html ? `/?html=${encodeURIComponent(html)}` : "/");
  const body = page.getByRole("textbox", { name: "Message body" });
  await expect(body).toBeVisible();

  return body;
};

const html = (page: Page) => page.evaluate(() => window.__editor.html());
const text = (page: Page) => page.evaluate(() => window.__editor.text());
const mod = process.platform === "darwin" ? "Meta" : "Control";

test("typing, Enter and Shift+Enter", async ({ page }) => {
  const body = await open(page);
  await body.click();
  await page.keyboard.type("Hello");
  await page.keyboard.press("Enter");
  await page.keyboard.type("two");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("lines  kept");
  expect(await html(page)).toBe("<p>Hello</p><p>two<br>lines  kept</p>");
  await expect(page.getByTestId("html")).toHaveText(
    "<p>Hello</p><p>two<br>lines  kept</p>"
  );
});

test("placeholder shows only while empty, and the root is an accessible textbox", async ({
  page,
}) => {
  const body = await open(page);
  await expect(body).toHaveAttribute("aria-multiline", "true");
  await expect(body).toHaveAttribute("aria-placeholder", "Write a message");
  await body.click();
  await page.keyboard.type("x");
  await expect(body).not.toHaveAttribute("aria-placeholder");
});

test("Backspace and Delete, including emoji", async ({ page }) => {
  const body = await open(page, "<p>ab👍🏽cd</p>");
  await body.click();
  await page.keyboard.press(`${mod}+a`);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Backspace");
  expect(await html(page)).toBe("<p>abcd</p>");
  await page.keyboard.press("Delete");
  expect(await html(page)).toBe("<p>abd</p>");
});

test("undo groups fast typing and redo brings it back", async ({ page }) => {
  await page.clock.install();
  const body = await open(page);
  await body.click();
  await page.keyboard.type("first");
  // Past the history's 500 ms grouping delay.
  await page.clock.fastForward(600);
  await page.keyboard.type(" second");
  await page.keyboard.press(`${mod}+z`);
  expect(await html(page)).toBe("<p>first</p>");
  await page.keyboard.press(`${mod}+z`);
  expect(await html(page)).toBe("<p></p>");
  await page.keyboard.press(`${mod}+Shift+z`);
  expect(await html(page)).toBe("<p>first</p>");
  // The Edit menu's undo arrives as beforeinput.
  await body.evaluate((el) =>
    el.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "historyUndo",
        cancelable: true,
        bubbles: true,
      })
    )
  );
  expect(await html(page)).toBe("<p></p>");
});

test("toolbar and shortcuts format, and focus stays in the text", async ({
  page,
}) => {
  const body = await open(page);
  await body.click();
  await page.keyboard.press(`${mod}+b`);
  await page.keyboard.type("bold");
  await page.getByRole("button", { name: "Bold" }).click();
  await page.keyboard.type(" plain");
  await expect(body).toBeFocused();
  expect(await html(page)).toBe("<p><strong>bold</strong> plain</p>");
  await page.getByRole("button", { name: "Bulleted list" }).click();
  await expect(
    page.getByRole("button", { name: "Bulleted list" })
  ).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Enter");
  await page.keyboard.type("next");
  await page.keyboard.press("Tab");
  expect(await html(page)).toBe(
    "<ul><li><p><strong>bold</strong> plain</p><ul><li><p>next</p></li></ul></li></ul><p></p>"
  );
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("out");
  expect(await html(page)).toBe(
    "<ul><li><p><strong>bold</strong> plain</p></li><li><p>next</p></li></ul><p>out</p><p></p>"
  );
});

test("Tab leaves the editor outside lists", async ({ page }) => {
  const body = await open(page, "<p>a</p>");
  await body.click();
  await page.keyboard.press("Tab");
  await expect(body).not.toBeFocused();
});

test("block input rules and Backspace undoing them", async ({ page }) => {
  const body = await open(page);
  await body.click();
  await page.keyboard.type("- item");
  expect(await html(page)).toBe("<ul><li><p>item</p></li></ul><p></p>");
  await page.keyboard.press(`${mod}+a`);
  await page.keyboard.type("> ");
  expect(await html(page)).toBe("<blockquote><p></p></blockquote><p></p>");
  await page.keyboard.press("Backspace");
  expect(await html(page)).toBe("<p>&gt; </p>");
});

test("links from the popover: a selection, and the address inserted at the caret", async ({
  page,
}) => {
  const body = await open(page);
  await body.click();
  await page.keyboard.type("Join meeting");
  await page.keyboard.press("Enter");
  await page.keyboard.type("See also: ");
  await body.getByText("Join meeting", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Shift+Home");

  const addLink = async (url: string) => {
    await page.getByRole("button", { name: "Link", exact: true }).click();
    await page.getByRole("textbox", { name: "Link URL" }).fill(url);
    await page.getByRole("button", { name: "Apply", exact: true }).click();
  };

  await addLink("https://example.com/meeting");
  await expect(body).toBeFocused();
  await expect(
    body.getByRole("link", { name: "Join meeting" })
  ).toHaveAttribute("href", "https://example.com/meeting");
  await body.getByText("See also:", { exact: true }).click();
  await page.keyboard.press("End");
  await addLink("example.com/contact");
  await page.keyboard.type(" after");
  expect(await text(page)).toBe(
    "Join meeting (https://example.com/meeting)\n\nSee also: https://example.com/contact after"
  );
});

test("autolink on space; typing after a link is plain", async ({ page }) => {
  const body = await open(page);
  await body.click();
  await page.keyboard.type("go to example.com now");
  await expect(body.getByRole("link", { name: "example.com" })).toHaveAttribute(
    "href",
    "https://example.com"
  );
  expect(await text(page)).toBe("go to example.com (https://example.com) now");
});

test("select all then type replaces everything, tables included", async ({
  page,
}) => {
  const body = await open(
    page,
    "<table><tr><td>Team</td><td>April</td></tr></table><p>x</p>"
  );

  await body.click();
  await page.keyboard.press(`${mod}+a`);
  await page.keyboard.type("Revised budget");
  expect(await html(page)).toBe("<p>Revised budget</p>");
});

test("triple-click a paragraph then type replaces only it", async ({
  page,
}) => {
  const body = await open(page, "<p>first line</p><p>second line</p>");
  await body.getByText("first line").click({ clickCount: 3 });
  await page.keyboard.type("new");
  expect(await html(page)).toBe("<p>new</p><p>second line</p>");
});

const paste = (page: Page, data: Record<string, string>) =>
  page.getByRole("textbox", { name: "Message body" }).evaluate((el, types) => {
    const transfer = new DataTransfer();

    for (const [type, value] of Object.entries(types)) {
      transfer.setData(type, value);
    }

    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      })
    );
  }, data);

test("paste: HTML is sanitised to the schema, plain text becomes paragraphs", async ({
  page,
}) => {
  const body = await open(page);
  await body.click();
  await paste(page, {
    "text/html":
      '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:700">Bold</span> <a href="https://e.com" class="x" onclick="steal()">link</a><img src="https://tracker/p.gif"><script>alert(1)</script></p></b>',
    "text/plain": "Bold link",
  });
  expect(await html(page)).toBe(
    '<p><strong>Bold</strong> <a target="_blank" rel="noopener noreferrer nofollow" href="https://e.com">link</a></p>'
  );
  await page.keyboard.press("Enter");
  await paste(page, { "text/plain": "one\n\ntwo https://e.com/x" });
  expect(await text(page)).toBe(
    "Bold link (https://e.com)\n\none\n\ntwo https://e.com/x"
  );
});

test("paste a table from a spreadsheet", async ({ page }) => {
  const body = await open(page);
  await body.click();
  await paste(page, {
    "text/html":
      "<google-sheets-html-origin><table><tr><td>Team</td><td>April</td></tr><tr><td>Sales</td><td>1200</td></tr></table></google-sheets-html-origin>",
  });
  await expect(body.getByRole("table")).toBeVisible();
  expect(await text(page)).toContain("Team\tApril\nSales\t1200");
});

test("copy writes our HTML and text without attachment tokens", async ({
  page,
}) => {
  const body = await open(page, "<p>copy <strong>me</strong></p>");
  await body.click();
  await page.keyboard.press(`${mod}+a`);

  const copied = await body.evaluate((el) => {
    const transfer = new DataTransfer();
    el.dispatchEvent(
      new ClipboardEvent("copy", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      })
    );

    return {
      html: transfer.getData("text/html"),
      text: transfer.getData("text/plain"),
    };
  });

  expect(copied).toEqual({
    html: '<div data-ow-slice=""><p>copy <strong>me</strong></p></div>',
    text: "copy me",
  });
});

test("inline image atoms: caret right after, Backspace removes, undo restores", async ({
  page,
}) => {
  const body = await open(page, "<p>ab</p>");
  await body.click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.getByRole("button", { name: "Add image" }).click();
  await expect(body.getByRole("img", { name: "pixel-1.png" })).toBeVisible();
  await expect(body).toBeFocused();
  await page.keyboard.type("X");
  expect(await html(page)).toBe(
    '<p>a<span data-composer-asset="asset-1" data-composer-asset-intent="inline"></span>Xb</p>'
  );
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  expect(await html(page)).toBe("<p>ab</p>");
  await page.keyboard.press(`${mod}+z`);
  await expect(body.getByRole("img", { name: "pixel-1.png" })).toBeVisible();
});

test("linked attachment card with a Remove button", async ({ page }) => {
  const body = await open(page, "<p>Before</p><p>After</p>");
  await body.getByText("After").click();
  await page.keyboard.press("End");
  await page.getByRole("button", { name: "Link file" }).click();

  const card = body.getByRole("group", {
    name: "file-1.pdf, linked attachment",
  });

  await expect(card).toBeVisible();
  expect(await text(page)).toBe(
    "Before\n\nAfter\n\n[[openworkspace-attachment:up-1]]\n\n"
  );
  await card.getByRole("button", { name: "Remove file-1.pdf" }).click();
  await expect(card).toHaveCount(0);
  expect(await page.evaluate(() => window.__editor.assetIds())).toEqual([]);
});

test("Mod+Enter asks to send and doesn't split", async ({ page }) => {
  const body = await open(page, "<p>ab</p>");
  await body.click();
  await page.keyboard.press(`${mod}+Enter`);
  await expect(page.getByTestId("sends")).toHaveText("1");
  expect(await html(page)).toBe("<p>ab</p>");
});

test("foreign DOM changes (spellcheck, extensions) are read back and cleaned", async ({
  page,
}) => {
  const body = await open(page, "<p>helo world</p>");
  await body.click();
  await body.evaluate((el) => {
    const paragraph = el.querySelector("p");
    const typed = paragraph?.firstChild;

    if (!paragraph || !(typed instanceof Text)) {
      throw new Error("The paragraph has no text");
    }

    typed.data = "hello world";
    const font = document.createElement("font");
    font.textContent = "!";
    paragraph.append(font);
  });
  await expect.poll(() => html(page)).toBe("<p>hello world!</p>");
  await expect(body.locator("font")).toHaveCount(0);
});

test("changes are reported after edits only", async ({ page }) => {
  await page.clock.install();
  const body = await open(page, "<p>start</p>");
  // Past the 180 ms report delay: a change reported on load would show.
  await page.clock.fastForward(400);
  await expect(page.getByTestId("html")).toHaveText("");
  expect(await page.evaluate(() => window.__editor.isUntouched())).toBe(true);
  await body.click();
  await page.keyboard.type("!");
  await expect(page.getByTestId("html")).toHaveText(/<p>/u);
  expect(await page.evaluate(() => window.__editor.isUntouched())).toBe(false);
});

test("readonly: no editing", async ({ page }) => {
  await page.goto(`/?readonly=1&html=${encodeURIComponent("<p>fixed</p>")}`);
  const body = page.getByRole("textbox", { name: "Message body" });
  await expect(body).toHaveAttribute("aria-disabled", "true");
  await expect(body).toHaveAttribute("contenteditable", "false");
  await expect(page.getByRole("button", { name: "Bold" })).toBeDisabled();
});

test.describe("IME (Chromium, CDP)", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "CDP only");

  test("a composition commits as one undo step, with the stored mark", async ({
    page,
  }) => {
    const body = await open(page, "<p>a</p>");
    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.press(`${mod}+b`);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", {
      text: "ｎ",
      selectionStart: 1,
      selectionEnd: 1,
    });
    await cdp.send("Input.imeSetComposition", {
      text: "日本",
      selectionStart: 2,
      selectionEnd: 2,
    });
    await cdp.send("Input.insertText", { text: "日本語" });
    await expect.poll(() => html(page)).toBe("<p>a<strong>日本語</strong></p>");
    await page.keyboard.type("!");
    expect(await html(page)).toBe("<p>a<strong>日本語!</strong></p>");
    await page.keyboard.press(`${mod}+z`);
    expect(await html(page)).toBe("<p>a<strong>日本語</strong></p>");
    await page.keyboard.press(`${mod}+z`);
    expect(await html(page)).toBe("<p>a</p>");
  });

  test("a composition over a selection replaces it; at a block start too", async ({
    page,
  }) => {
    const body = await open(page, "<p>replace me</p><p></p>");
    await body.getByText("replace me").click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", {
      text: "か",
      selectionStart: 1,
      selectionEnd: 1,
    });
    await cdp.send("Input.insertText", { text: "漢" });
    await expect.poll(() => html(page)).toBe("<p>漢</p><p></p>");
    await page.keyboard.press("ArrowDown");
    await cdp.send("Input.imeSetComposition", {
      text: "ㅎ",
      selectionStart: 1,
      selectionEnd: 1,
    });
    await cdp.send("Input.insertText", { text: "한" });
    await expect.poll(() => html(page)).toMatch(/<p>한<\/p>$/u);
  });
});
