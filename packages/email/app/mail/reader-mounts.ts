/** What the reader watches on the page: a message read, the open top, the reply's place. */
import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";

/** Reports when a message has been on screen long enough to count as read. */
export const WatchRead = Mount.make(
  "mail/WatchRead",
  { args: { id: Schema.String } },
  (node: HTMLElement, { id }) =>
    Effect.callback<string>((resume) => {
      let timer: ReturnType<typeof setTimeout> | undefined;

      const observer = new IntersectionObserver(
        (entries) => {
          const visible = entries.some((entry) => entry.isIntersecting);

          if (visible && timer === undefined) {
            timer = setTimeout(() => {
              observer.disconnect();
              resume(Effect.succeed(id));
            }, 600);
          } else if (!visible && timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
          }
        },
        { threshold: [0, 0.4] }
      );

      observer.observe(node);

      return Effect.sync(() => {
        clearTimeout(timer);
        observer.disconnect();
      });
    })
);

/**
 * The mail screen keeps the focus when what had it goes: the next
 * conversation, a sent reply, a notice's Undo, the search's Clear. The
 * button's successor has it (Next again), else the open message, so keys
 * still scroll it, or the list's first row.
 */
export const KeepFocus = Mount.make(
  "mail/KeepReaderFocus",
  {},
  (node: HTMLElement) =>
    Effect.callback<never>(() => {
      const doc = node.ownerDocument;
      const screen = node.parentElement ?? node;
      let last: Element | null = null;
      let frame = 0;

      const onFocus = (event: FocusEvent) => {
        // Navigation gives the focus to the body: what had it before counts.
        if (event.target instanceof Element && event.target !== doc.body) {
          last = event.target;
        }
      };

      const keep = () => {
        if (!last || last.isConnected || doc.activeElement !== doc.body) return;
        const label = last.getAttribute("aria-label");

        // A list still loading gets it with its rows.
        if (!node.querySelector(".mx-reader")) {
          screen
            .querySelector<HTMLElement>(".mx-row-main")
            ?.focus({ preventScroll: true });

          return;
        }

        last = null;

        const successor = [
          ...node.querySelectorAll<HTMLButtonElement>("button[aria-label]"),
        ].find(
          (button) =>
            !button.disabled && button.getAttribute("aria-label") === label
        );

        (successor ?? node).focus({ preventScroll: true });
      };

      // After the frame: a menu or dialog gives focus back itself.
      const observer = new MutationObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(keep);
      });

      doc.addEventListener("focusin", onFocus);
      observer.observe(screen, { childList: true, subtree: true });

      return Effect.sync(() => {
        cancelAnimationFrame(frame);
        doc.removeEventListener("focusin", onFocus);
        observer.disconnect();
      });
    })
);

/**
 * Another conversation opens at its top: the pane it scrolls in goes back
 * up, once per conversation (its view changing while open keeps the place).
 */
export const OpenAtTop = Mount.make(
  "mail/OpenAtTop",
  { args: { id: Schema.String } },
  (node: HTMLElement, { id }) =>
    Effect.sync(() => {
      const pane = node.closest<HTMLElement>(".mx-reader-pane");

      if (pane && pane.dataset["openedAt"] !== id) {
        pane.dataset["openedAt"] = id;
        pane.scrollTop = 0;
      }
    }).pipe(Effect.andThen(Effect.never))
);

/**
 * A reply stays where it is on the screen while someone writes it: a message
 * that arrives above it, or a picture there that loads, scrolls the pane by
 * its height. Once sent, its box gives way to Reply at the height it had, so
 * the conversation above it doesn't move (a phone scrolls it).
 */
export const HoldReplyPlace = Mount.make(
  "mail/HoldReplyPlace",
  {},
  (node: HTMLElement) =>
    Effect.callback<never>(() => {
      // Its height as last laid out, before a send changed the box.
      let height = node.offsetHeight;

      const sized = new ResizeObserver(() => {
        if (!node.dataset["sent"]) height = node.offsetHeight;
      });

      // Sent: the slot keeps the height it had, whatever the box does now.
      const held = new MutationObserver(() => {
        node.style.minHeight = node.dataset["sent"] ? `${height}px` : "";
      });

      const pane = node.closest<HTMLElement>(".mx-reader-pane");

      const placeOf = (within: HTMLElement) =>
        node.getBoundingClientRect().top - within.getBoundingClientRect().top;

      let place = pane ? placeOf(pane) : 0;

      const scrolled = () => {
        if (pane) place = placeOf(pane);
      };

      const pushed = new ResizeObserver(() => {
        if (pane && node.contains(node.ownerDocument.activeElement)) {
          pane.scrollTop += placeOf(pane) - place;
        }

        scrolled();
      });

      if (pane && node.parentElement) {
        pane.addEventListener("scroll", scrolled, { passive: true });
        pushed.observe(node.parentElement);
      }

      sized.observe(node);
      held.observe(node, { attributes: true, attributeFilter: ["data-sent"] });

      return Effect.sync(() => {
        pane?.removeEventListener("scroll", scrolled);
        pushed.disconnect();
        sized.disconnect();
        held.disconnect();
      });
    })
);
