import { D1Bookmark, RefetchQuery } from "@open-workspace/core/ui";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  Predicate,
  Queue,
  Schedule,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";

import { parseMailboxRealtimeUpdate } from "../../shared/mail.ts";
import { ListMailboxes, MailDataLayer, MailVersions } from "./api.ts";
import { locationOf, parseMailRoute } from "./routes.ts";

/** The Inbox unread count of every mailbox, on Mail's icon in the rail and the tab bar. */
export const MailBadge = Html.component({
  name: "MailBadge",
  model: Schema.Null,
  message: Schema.Never,
  queries: { mailboxes: { query: ListMailboxes, args: () => ({}) } },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => {
      const result = h.queries.mailboxes;

      const total = unreadOf(result);

      return total > 0
        ? h.span
            .class("badge")
            .attr("aria-label", `${total} unread`)
            .children(total > 99 ? "99+" : String(total))
        : h.span.attr("hidden", "");
    },
  })
  .pipe(Component.provide(MailDataLayer));

/* ------------------------------------------------------------------ */
/* The sockets                                                         */
/* ------------------------------------------------------------------ */

/** What the person sees of the mail screen: the mailbox on screen, and whether the tab shows. */
const Presence = Schema.Struct({
  active: Schema.NullOr(Schema.String),
  visible: Schema.Boolean,
});

type Presence = typeof Presence.Type;

/** What a mailbox's socket says. */
type Announcement =
  /** The mailbox's change counter: when the socket opens and after every change. */
  | { readonly _tag: "Version"; readonly version: number }
  /** The socket was refused: access may have gone. */
  | { readonly _tag: "Refused" };

/** Why a socket closed, when it should open again. */
type Closed =
  /** It never opened: the handshake was rejected or the network failed. */
  { readonly _tag: "Rejected" } | { readonly _tag: "Dropped" };

/** A dropped socket opens again after 500 ms, doubling to 30 s, with jitter; an opened one starts over. */
const reconnect = Schedule.min([
  Schedule.exponential("500 millis").pipe(Schedule.jittered),
  Schedule.spaced("30 seconds"),
]);

/** While its mailbox is on screen, a socket says so again this often. */
const heartbeat = Schedule.spaced("25 seconds");

const presenceIn = (mailboxId: string, presence: Presence) =>
  presence.visible && presence.active === mailboxId ? "visible" : "hidden";

/**
 * The realtime sockets of the person's mailboxes
 * (/api/mail/mailboxes/:id/realtime). Each says whether its mailbox is on
 * screen ("visible"/"hidden": when it opens, on every change, and every 25 s
 * while visible), and the server announces the mailbox's change counter
 * when the socket opens and after every change. Each announcement's D1
 * bookmark is kept first, so the reads it starts see that change.
 */
export class MailSocket extends Context.Service<
  MailSocket,
  {
    readonly setPresence: (presence: Presence) => Effect.Effect<void>;
    /**
     * A mailbox's announcements for as long as the Stream runs: it
     * reconnects when the socket drops, and ends when the socket is refused
     * for good (close 1008: no access any more) or closed normally.
     */
    readonly announcements: (mailboxId: string) => Stream.Stream<Announcement>;
  }
>()("mail/MailSocket") {
  static readonly layerBrowser = Layer.effect(
    MailSocket,
    Effect.gen(function* () {
      const bookmark = yield* D1Bookmark;

      const presence = yield* SubscriptionRef.make<Presence>({
        active: null,
        visible: false,
      });

      /** One socket, from open to close: its updates, or why it closed. */
      const socketOf = (mailboxId: string) =>
        Stream.callback<
          | {
              readonly _tag: "Update";
              readonly version: number;
              readonly bookmark: string | null;
            }
          | { readonly _tag: "Refused" },
          Closed
        >((queue) =>
          Effect.gen(function* () {
            const url = new URL(
              `/api/mail/mailboxes/${encodeURIComponent(mailboxId)}/realtime`,
              location.origin
            );

            url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

            url.searchParams.set(
              "visibility",
              presenceIn(mailboxId, yield* SubscriptionRef.get(presence))
            );

            const opened = yield* Deferred.make<undefined>();

            const socket = yield* Effect.acquireRelease(
              Effect.sync(() => new WebSocket(url)),
              (open) =>
                Effect.sync(() => open.close(1000, "Client disconnected"))
            );

            socket.addEventListener("open", () => {
              Deferred.doneUnsafe(opened, Effect.undefined);
            });

            socket.addEventListener("message", (event) => {
              const update = Predicate.isString(event.data)
                ? parseMailboxRealtimeUpdate(event.data)
                : null;

              if (update) {
                Queue.offerUnsafe(queue, {
                  _tag: "Update",
                  version: update.version,
                  bookmark: update.bookmark ?? null,
                });
              }
            });

            socket.addEventListener("close", (event) => {
              if (event.code === 1000) {
                Queue.endUnsafe(queue);
              } else if (event.code === 1008) {
                Queue.offerUnsafe(queue, { _tag: "Refused" });
                Queue.endUnsafe(queue);
              } else {
                Queue.failCauseUnsafe(
                  queue,
                  Cause.fail(
                    Deferred.isDoneUnsafe(opened)
                      ? { _tag: "Dropped" as const }
                      : { _tag: "Rejected" as const }
                  )
                );
              }
            });

            yield* Deferred.await(opened);

            const send = (state: Presence) =>
              Effect.sync(() => {
                if (socket.readyState === WebSocket.OPEN) {
                  socket.send(presenceIn(mailboxId, state));
                }
              });

            // Now and on every change, then again every 25 s while visible.
            yield* SubscriptionRef.changes(presence).pipe(
              Stream.runForEach(send),
              Effect.forkScoped
            );

            yield* SubscriptionRef.get(presence).pipe(
              Effect.flatMap((state) =>
                presenceIn(mailboxId, state) === "visible"
                  ? send(state)
                  : Effect.void
              ),
              Effect.repeat(heartbeat),
              Effect.delay("25 seconds"),
              Effect.forkScoped
            );

            return yield* Effect.never;
          })
        );

      return {
        setPresence: (next) => SubscriptionRef.set(presence, next),
        announcements: (mailboxId) =>
          Stream.callback<Announcement>((out) =>
            socketOf(mailboxId).pipe(
              // A rejected handshake: the list says whether access is still there.
              Stream.tapError((closed) =>
                closed._tag === "Rejected"
                  ? Queue.offer(out, { _tag: "Refused" })
                  : Effect.void
              ),
              Stream.retry(reconnect),
              Stream.runForEach((event) =>
                event._tag === "Refused"
                  ? Queue.offer(out, event)
                  : bookmark.note(event.bookmark).pipe(
                      Effect.andThen(
                        Queue.offer(out, {
                          _tag: "Version",
                          version: event.version,
                        })
                      )
                    )
              ),
              Effect.ignore,
              Effect.andThen(Queue.end(out))
            )
          ),
      };
    })
  );
}

/** Tells the sockets what is on screen. */
class SetMailPresence extends Command.Service<SetMailPresence>()(
  "mail/SetMailPresence",
  { args: Presence.fields }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const socket = yield* MailSocket;

      return (presence) => socket.setPresence(presence);
    })
  );
}

/** Reads again what is older than a mailbox's announced version. */
class RefreshStale extends Command.Service<RefreshStale>()(
  "mail/RefreshStale",
  {
    args: { mailboxId: Schema.String, version: Schema.Number },
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const versions = yield* MailVersions;

      return ({ mailboxId, version }) =>
        Effect.all(versions.stale(mailboxId, version), { discard: true });
    })
  );
}

/** Asks for the mailbox list again: a socket was refused, so access may have changed. */
const RefreshMailboxes = RefetchQuery("mail/RefreshMailboxes", ListMailboxes);

const MailRealtimeProps = Schema.Struct({
  path: Schema.String,
  search: Schema.String,
});

const MailRealtimeMessage = UiSchema.TaggedEnum({
  ChangedRoute: {},
  LoadedMailboxes: {},
  ChangedVisibility: { visible: Schema.Boolean },
  ChangedConnectivity: { online: Schema.Boolean },
  AnnouncedVersion: { mailboxId: Schema.String, version: Schema.Number },
  RefusedSocket: { mailboxId: Schema.String },
});

/** What Mail's background tells the app. */
const MailRealtimeEvents = UiSchema.TaggedEnum({
  /** The Inbox unread count of every mailbox, for the tab's title and the app badge. */
  CountedUnread: { count: Schema.Number },
});

/** The Inbox unread count of every mailbox. */
const unreadOf = (
  result: AsyncResult.AsyncResult<
    readonly { readonly unreadCount: number }[],
    unknown
  >
) =>
  AsyncResult.isSuccess(result)
    ? result.value.reduce((sum, mailbox) => sum + mailbox.unreadCount, 0)
    : 0;

/** The mailbox the person reads: the URL's on the mail screen (the first at /mail), none elsewhere. */
function activeOf(
  props: typeof MailRealtimeProps.Type,
  mailboxIds: readonly string[]
) {
  const location = locationOf(parseMailRoute(props.path, props.search));
  const onMail = location.mailboxId !== null || props.path === "/mail";

  return onMail ? (location.mailboxId ?? mailboxIds[0] ?? null) : null;
}

/** What is on screen, for the sockets' presence. */
const presenceOf = ($: {
  readonly props: typeof MailRealtimeProps.Type;
  readonly model: { readonly visible: boolean };
  readonly queries: {
    readonly mailboxes: AsyncResult.AsyncResult<
      readonly { readonly id: string }[],
      unknown
    >;
  };
}) =>
  SetMailPresence.make({
    active: activeOf($.props, mailboxIdsOf($.queries.mailboxes)),
    visible: $.model.visible,
  });

const mailboxIdsOf = (
  result: AsyncResult.AsyncResult<readonly { readonly id: string }[], unknown>
) =>
  // A refresh of the list that failed closes no socket.
  Option.match(AsyncResult.value(result), {
    onNone: () => [],
    onSome: (mailboxes) => mailboxes.map((item) => item.id),
  });

/**
 * Mail's background: a socket per mailbox the person can open, while they
 * are signed in and online. A new list of mailboxes opens and closes
 * sockets; what is on screen reaches the open ones without reconnecting.
 */
export const MailRealtime = Html.component({
  name: "MailRealtime",
  props: MailRealtimeProps,
  model: Schema.Struct({ visible: Schema.Boolean, online: Schema.Boolean }),
  message: MailRealtimeMessage,
  events: MailRealtimeEvents,
  queries: {
    mailboxes: {
      query: ListMailboxes,
      args: () => ({}),
      onChange: () => MailRealtimeMessage.LoadedMailboxes(),
    },
  },
})
  .make({
    init: () => ({ visible: false, online: true }),
    onPropsChange: (props, previous) =>
      props.path === previous.path && props.search === previous.search
        ? undefined
        : MailRealtimeMessage.ChangedRoute(),
    update: {
      ChangedRoute: ($) => $.run(presenceOf($)),
      // A failed load keeps the last count rather than clearing it.
      LoadedMailboxes: ($) =>
        AsyncResult.isSuccess($.queries.mailboxes)
          ? $.run(presenceOf($)).emit(
              MailRealtimeEvents.CountedUnread({
                count: unreadOf($.queries.mailboxes),
              })
            )
          : $.run(presenceOf($)),
      ChangedVisibility: ($, { visible }) =>
        $.evolve({ visible }).run(
          presenceOf({
            props: $.props,
            queries: $.queries,
            model: { visible },
          })
        ),
      ChangedConnectivity: ($, { online }) => $.evolve({ online }),
      AnnouncedVersion: ($, { mailboxId, version }) =>
        $.run(RefreshStale.make({ mailboxId, version })),
      RefusedSocket: ($) => $.run(RefreshMailboxes.make()),
    },
    subscriptions: ({ model, queries }) => [
      HtmlSubscription.onVisibility((visible) =>
        MailRealtimeMessage.ChangedVisibility({ visible })
      ),
      HtmlSubscription.onConnectivity((online) =>
        MailRealtimeMessage.ChangedConnectivity({ online })
      ),
      // Offline, the sockets close; back online, they open at once.
      ...(model.online
        ? mailboxIdsOf(queries.mailboxes).map((id) =>
            Subscription.make("socket", id, (mailboxId) =>
              Stream.unwrap(
                Effect.gen(function* () {
                  const socket = yield* MailSocket;

                  return socket.announcements(mailboxId);
                })
              ).pipe(
                Stream.map((announcement) =>
                  announcement._tag === "Version"
                    ? MailRealtimeMessage.AnnouncedVersion({
                        mailboxId,
                        version: announcement.version,
                      })
                    : MailRealtimeMessage.RefusedSocket({ mailboxId })
                )
              )
            )
          )
        : []),
    ],
    view: (h) => h.div.attr("hidden", ""),
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(RefreshStale.layer, SetMailPresence.layer).pipe(
        Layer.provideMerge(MailSocket.layerBrowser),
        Layer.provideMerge(MailDataLayer)
      )
    )
  );
