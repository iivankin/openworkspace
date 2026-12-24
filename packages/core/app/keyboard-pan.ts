/**
 * With the on-screen keyboard open, iOS lets a drag move the whole page
 * under what covers it (a dialog, a new message): from a part that doesn't
 * scroll, or past the end of one that does. The cover then slides away with
 * its buttons. Such a drag does nothing instead.
 */
export function holdPageUnderKeyboard(viewport: VisualViewport) {
  let startedAt = 0;

  document.addEventListener(
    "touchstart",
    (event) => {
      startedAt = event.touches[0]?.clientY ?? 0;
    },
    { passive: true }
  );

  document.addEventListener(
    "touchmove",
    (event) => {
      const [touch, second] = event.touches;

      if (
        !touch ||
        second ||
        !event.cancelable ||
        viewport.scale > 1.01 ||
        viewport.height > window.innerHeight - 100 ||
        !(event.target instanceof Element)
      ) {
        return;
      }

      const down = touch.clientY < startedAt;

      for (
        let element: Element | null = event.target;
        element && element !== document.body;
        element = element.parentElement
      ) {
        const style = getComputedStyle(element);

        // It has somewhere to go: the drag scrolls it.
        if (canScroll(element, style, down)) return;

        if (style.position === "fixed") {
          event.preventDefault();

          return;
        }
      }
    },
    { passive: false }
  );
}

function canScroll(
  element: Element,
  style: CSSStyleDeclaration,
  down: boolean
) {
  // A slider, or a row that scrolls sideways.
  if (
    element.matches("input[type=range]") ||
    (/auto|scroll/u.test(style.overflowX) &&
      element.scrollWidth > element.clientWidth + 1)
  ) {
    return true;
  }

  if (!/auto|scroll/u.test(style.overflowY)) return false;

  return down
    ? element.scrollTop + element.clientHeight < element.scrollHeight - 1
    : element.scrollTop > 0;
}
