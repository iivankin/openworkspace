import { expect, test } from "playwright/test";

// iOS animates a swipe back itself: a fade after it would show the search again.
test("a search fades out by its button, and goes at once on Back", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "A swipe on a phone");

  await page.goto("/");
  await page
    .getByRole("button", { name: "Open the demo as an administrator" })
    .click();

  const search = page.getByRole("dialog", { name: "Search" });

  /** The animations that run once `close` took the search off the URL. */
  const closing = async (close: "back" | "button") => {
    await page.getByRole("button", { name: "Search" }).first().click();
    // Faded in to the end.
    await expect(search).toHaveCSS("opacity", "1");

    const animations = await page.evaluate(async (by) => {
      const went = new Promise((resolve) => {
        window.addEventListener("popstate", resolve, { once: true });
      });

      if (by === "back") history.back();
      else {
        document
          .querySelector<HTMLElement>('[aria-label="Close search"]')
          ?.click();
      }

      await went;

      return document
        .getAnimations()
        .map((animation) =>
          animation instanceof CSSTransition
            ? animation.transitionProperty
            : "animation"
        );
    }, close);

    await expect(search).toBeHidden();

    return animations;
  };

  expect(await closing("back")).not.toContain("opacity");
  expect(await closing("button")).toContain("opacity");
});
