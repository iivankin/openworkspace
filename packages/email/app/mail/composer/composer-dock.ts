/**
 * The compose windows: one open at a time in the corner (full screen on a
 * phone), the others minimized beside it as chips, each keeping what was
 * typed. `?compose=` opens one: `new-<draft id>` a new message,
 * `share-<draft id>` a new message with what the share sheet sent, a saved
 * draft's id to reopen it (a forward when the mail screen says so). The mail
 * screen keeps the dock mounted, so windows survive moving around mail.
 */
import { Effect, Schema } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Mailbox } from "../../../shared/api/mail-schemas.ts";
import { Composer } from "./composer.ts";
import { Opening } from "./opening.ts";

const ComposeSource = Schema.NullOr(
  Schema.Struct({
    kind: Schema.Literals(["reply", "forward"]),
    messageId: Schema.String,
  })
);

const Window = Schema.Struct({
  id: Schema.String,
  /** The `?compose=` value it opened for. */
  param: Schema.String,
  mailboxId: Schema.String,
  opening: Opening,
  minimized: Schema.Boolean,
  /** Back took its `?compose=` away: it should close (saving first) while this holds. */
  urlGone: Schema.Boolean,
});

type Window = typeof Window.Type;

export const ComposerDockMessage = UiSchema.TaggedEnum({
  /** `loaded`: the mailbox just loaded, so `compose` is the URL Mail opened with. */
  ChangedComposeParam: {
    compose: Schema.NullOr(Schema.String),
    loaded: Schema.Boolean,
  },
  ClosedWindow: { id: Schema.String, back: Schema.Boolean },
  HeldWindowOpen: { id: Schema.String },
  RequestedMinimizeWindow: { id: Schema.String },
  RequestedRestoreWindow: { id: Schema.String },
});

type Msg = typeof ComposerDockMessage.Type;

export const ComposerDockEvents = UiSchema.TaggedEnum({
  /**
   * The window `?compose=` names closed: the URL should drop it, by going
   * back when `back` (a Back it held open first).
   */
  ClosedCompose: { compose: Schema.String, back: Schema.Boolean },
  /** Back took a window's `?compose=` away while it couldn't close: it should come back. */
  HeldCompose: { compose: Schema.String },
});

export const ComposerDockProps = Schema.Struct({
  compose: Schema.NullOr(Schema.String),
  mailbox: Schema.NullOr(Mailbox),
  mailboxes: Schema.Array(Mailbox),
  source: ComposeSource,
  userName: Schema.String,
  /** Drafts discarded from the Drafts list: their windows close unsaved. */
  discarded: Schema.Array(Schema.String),
});

type Props = typeof ComposerDockProps.Type;

/**
 * The window `?compose=` asks for. `reopened`: it was open before (Back
 * and Forward, a return to Mail), so a new message loads what it saved.
 */
function windowFor(props: Props, compose: string, reopened: boolean) {
  if (!props.mailbox) return null;
  const shared = compose.startsWith("share-");
  const fresh = compose.startsWith("new-") || shared;
  const id = fresh ? compose.slice(compose.indexOf("-") + 1) : compose;

  const opening: Opening =
    props.source?.kind === "forward" && fresh
      ? Opening.Forward({ messageId: props.source.messageId, reopened })
      : fresh
        ? Opening.New({ shared, reopened: reopened && !shared })
        : Opening.Draft();

  return {
    id,
    param: compose,
    mailboxId: props.mailbox.id,
    opening,
    minimized: false,
    urlGone: false,
  };
}

/** Opens (or brings back) the window for `compose`; the others minimize. */
function opened(
  windows: readonly Window[],
  props: Props,
  compose: string | null,
  previous: string | null,
  /** Whether a window `compose` opens was open before. */
  reopened: boolean
) {
  if (!compose) {
    // Back from a window opened by URL closes it.
    return windows.map((w) =>
      w.param === previous && !w.minimized ? { ...w, urlGone: true } : w
    );
  }

  const known = windows.find((w) => w.param === compose || w.id === compose);
  const next = known ?? windowFor(props, compose, reopened);

  if (!next) return windows;

  return [
    ...windows.flatMap((w) =>
      w.id === next.id ? [] : [{ ...w, minimized: true }]
    ),
    { ...next, minimized: false, urlGone: false },
  ];
}

/**
 * A window that closes with focus in it gives focus back to what had it
 * before the window opened (New message, Forward), as a dialog does.
 */
const ReturnFocus = Mount.make(
  "mail/ReturnComposerFocus",
  {},
  (node: HTMLElement) =>
    Effect.callback<never>(() => {
      const doc = node.ownerDocument;
      // What had focus outside the dock last, and each window's opener.
      let outside: Element | null = null;
      const openers = new WeakMap<Node, Element>();

      const onFocus = (event: FocusEvent) => {
        if (event.target instanceof Element && !node.contains(event.target)) {
          outside = event.target;
        }
      };

      const observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const added of record.addedNodes) {
            if (outside && !openers.has(added)) openers.set(added, outside);
          }

          for (const removed of record.removedNodes) {
            const opener = openers.get(removed);
            const active = doc.activeElement;

            // Focus in a removed window falls to the body.
            if (
              opener instanceof HTMLElement &&
              opener.isConnected &&
              (active === null || active === doc.body)
            ) {
              opener.focus();
            }
          }
        }
      });

      doc.addEventListener("focusin", onFocus);
      observer.observe(node, { childList: true });

      return Effect.sync(() => {
        doc.removeEventListener("focusin", onFocus);
        observer.disconnect();
      });
    })
);

export const ComposerDock = Html.component({
  name: "ComposerDock",
  props: ComposerDockProps,
  model: Schema.Struct({
    windows: Schema.Array(Window),
    /** The `?compose=` last seen. */
    compose: Schema.NullOr(Schema.String),
    /** The `?compose=` values of windows closed here: Forward reopens them. */
    left: Schema.Array(Schema.String),
  }),
  message: ComposerDockMessage,
  events: ComposerDockEvents,
  // Back on the page from history: a new message may have been saved since,
  // and the window its URL names opens again.
  restore: (model) => ({
    ...model,
    windows: model.windows.map((w) => ({
      ...w,
      minimized: w.minimized && w.param !== model.compose,
      opening:
        (w.opening._tag === "New" && !w.opening.shared) ||
        w.opening._tag === "Forward"
          ? { ...w.opening, reopened: true }
          : w.opening,
    })),
  }),
}).make({
  // A window the URL opens as Mail mounts (a reload, Back into Mail) may have been saved.
  init: ($) => ({
    windows: opened([], $.props, $.props.compose, null, true),
    compose: $.props.compose,
    left: [],
  }),
  onPropsChange: (props, previous) =>
    props.compose !== previous.compose ||
    (props.mailbox !== null) !== (previous.mailbox !== null)
      ? ComposerDockMessage.ChangedComposeParam({
          compose: props.compose,
          loaded: previous.mailbox === null && props.mailbox !== null,
        })
      : undefined,
  update: ($, message: Msg) => {
    switch (message._tag) {
      case "ChangedComposeParam": {
        return $.evolve({
          windows: opened(
            $.model.windows,
            $.props,
            message.compose,
            $.model.compose,
            // Closed here before, or the URL Mail opened with.
            message.loaded ||
              (message.compose !== null &&
                $.model.left.includes(message.compose))
          ),
          compose: message.compose,
        });
      }

      case "ClosedWindow": {
        const closing = $.model.windows.find((w) => w.id === message.id);

        const step = $.evolve({
          windows: (windows) => windows.filter((w) => w.id !== message.id),
          left: (left) => (closing ? [...left, closing.param] : left),
        });

        return closing && $.props.compose === closing.param
          ? step.emit(
              ComposerDockEvents.ClosedCompose({
                compose: closing.param,
                back: message.back,
              })
            )
          : step;
      }

      case "HeldWindowOpen": {
        const held = $.model.windows.find((w) => w.id === message.id);

        return held
          ? $.emit(ComposerDockEvents.HeldCompose({ compose: held.param }))
          : $.model;
      }

      case "RequestedMinimizeWindow": {
        return $.evolve({
          windows: (windows) =>
            windows.map((w) =>
              w.id === message.id ? { ...w, minimized: true } : w
            ),
        });
      }

      case "RequestedRestoreWindow": {
        return $.evolve({
          windows: (windows) =>
            windows.map((w) => ({
              ...w,
              minimized: w.id !== message.id,
              urlGone: false,
            })),
        });
      }

      default: {
        return message satisfies never;
      }
    }
  },
  view: (h, model) => {
    const { props } = h;
    const sendable = props.mailboxes.filter((m) => m.canSend);

    // Chips first, the open window last (rightmost).
    const ordered = [
      ...model.windows.filter((w) => w.minimized),
      ...model.windows.filter((w) => !w.minimized),
    ].flatMap((w) => {
      const mailbox =
        props.mailboxes.find((m) => m.id === w.mailboxId) ?? props.mailbox;

      return mailbox ? [{ ...w, mailbox }] : [];
    });

    return h.div
      .class("cx-dock", ordered.some((w) => !w.minimized) && "has-open")
      .onMount(ReturnFocus({}))
      .children(
        ordered.map((w) =>
          h.div
            .key(w.id)
            .class("cx-slot", w.minimized && "is-min")
            .children(
              Composer(h, {
                key: w.id,
                props: {
                  id: w.id,
                  presentation: "window",
                  mailbox: w.mailbox,
                  mailboxes: sendable.length ? sendable : [w.mailbox],
                  opening: w.opening,
                  userName: props.userName,
                  minimized: w.minimized,
                  urlGone: w.urlGone,
                  discarded: props.discarded.includes(w.id),
                },
                onEmit: {
                  Closed: ({ back }) =>
                    ComposerDockMessage.ClosedWindow({
                      id: w.id,
                      back: back ?? false,
                    }),
                  HeldOpen: () =>
                    ComposerDockMessage.HeldWindowOpen({ id: w.id }),
                  RequestedReload: () => undefined,
                  Sent: () => undefined,
                  RequestedMinimize: () =>
                    ComposerDockMessage.RequestedMinimizeWindow({ id: w.id }),
                  RequestedRestore: () =>
                    ComposerDockMessage.RequestedRestoreWindow({ id: w.id }),
                  ChangedSubject: () => undefined,
                  // Windows aren't asked to make way.
                  KeptDraft: () => undefined,
                },
                fallback: () =>
                  h.section
                    .class("cx-window")
                    .attrs({ role: "dialog", "aria-label": "New message" })
                    .children(
                      h.p
                        .attr("role", "alert")
                        .children(
                          "The composer couldn't be shown. Your draft is kept in Drafts."
                        )
                    ),
              })
            )
        )
      );
  },
});
