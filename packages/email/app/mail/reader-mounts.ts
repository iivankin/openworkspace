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
 * A sent reply's box gives way to Reply at the height it had, so the
 * conversation above it doesn't move (a phone scrolls it).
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

      sized.observe(node);
      held.observe(node, { attributes: true, attributeFilter: ["data-sent"] });

      return Effect.sync(() => {
        sized.disconnect();
        held.disconnect();
      });
    })
);
