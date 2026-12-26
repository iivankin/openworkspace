import { Effect, Layer, Option, Queue, Schema, Stream } from "effect";
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { clientModules, moduleForPath } from "../modules/registry.ts";
import { AppRoute } from "../routes.ts";
import { CoreClient } from "../services/core-client.ts";
import { addToast } from "../ui/toast.ts";
import { PushDevice, PushDeviceTag, PushFailed } from "./push-device.ts";

export const DeviceBackgroundMessage = UiSchema.TaggedEnum({
  FoundPushSubscriptionLost: {},
  ClickedNotification: { url: Schema.String },
  ClickedTurnOnPush: {},
  ClickedKeepPushOff: {},
  SucceededTurnOnPush: {},
  FailedTurnOnPush: { message: Schema.String },
});

/** "Turn on": subscribes this browser again with the server's key. */
export class TurnOnPush extends Command.Service<TurnOnPush>()(
  "settings/TurnOnPush",
  {
    args: {},
    success: DeviceBackgroundMessage,
    invalidates: () => [PushDeviceTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const push = yield* PushDevice;
      const client = yield* CoreClient;

      return () =>
        client.account.pushConfig({}).pipe(
          Effect.flatMap(({ publicKey }) =>
            publicKey === null
              ? Effect.fail(
                  new PushFailed({
                    message: "This workspace can't send notifications.",
                  })
                )
              : push.enable(publicKey)
          ),
          Effect.match({
            onSuccess: () => DeviceBackgroundMessage.SucceededTurnOnPush(),
            onFailure: (error) =>
              DeviceBackgroundMessage.FailedTurnOnPush({
                message:
                  error instanceof PushFailed
                    ? error.message
                    : "Couldn't reach the workspace. Check your connection and try again.",
              }),
          })
        );
    })
  );
}

/** "Keep off": not offered again on this device. */
export class KeepPushOff extends Command.Service<KeepPushOff>()(
  "settings/KeepPushOff",
  { args: {} }
) {
  static readonly layer = this.toLayer(
    Effect.map(PushDevice, (push) => () => push.keepOff)
  );
}

/**
 * After sign-in: claims this browser's push subscription for the session
 * (core's part), then runs each module's `afterSignIn`. Failures are
 * logged; they don't keep anyone from working.
 */
export class PrepareDevice extends Command.Service<PrepareDevice>()(
  "settings/PrepareDevice",
  {
    args: {},
    /** Whether the browser lost a subscription the person didn't turn off, and wants a click for another. */
    success: Schema.Boolean,
    invalidates: () => [PushDeviceTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const push = yield* PushDevice;

      const modules = Effect.forEach(
        clientModules,
        (module) =>
          module.afterSignIn === undefined
            ? Effect.void
            : Effect.tryPromise(module.afterSignIn).pipe(
                Effect.catch((error) =>
                  Effect.sync(() =>
                    console.error(
                      `Module ${module.name} could not finish signing in`,
                      error
                    )
                  )
                )
              ),
        { concurrency: "unbounded", discard: true }
      );

      const device = push.sync.pipe(
        Effect.catch((error) =>
          Effect.as(
            Effect.sync(() =>
              console.error(
                "Could not register this device for notifications",
                error
              )
            ),
            "done" as const
          )
        )
      );

      return () =>
        Effect.all([device, modules], { concurrency: "unbounded" }).pipe(
          Effect.map(([result]) => result === "lost")
        );
    })
  );
}

/**
 * Goes to a clicked notification's address. The module whose page is open
 * may keep what it has open there (`ClientModule.openNotification`).
 */
class OpenNotification extends Command.Service<OpenNotification>()(
  "settings/OpenNotification",
  { args: { href: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router;

      return ({ href }) =>
        Effect.gen(function* () {
          const url = new URL(router.location().url, "http://app.invalid");
          const current = { path: url.pathname, search: url.search.slice(1) };
          const open = moduleForPath(current.path)?.module.openNotification;

          yield* router.navigate(open ? open(href, current) : href);
        });
    })
  );
}

/** What sw.js posts when a notification is clicked while the app is open. */
const OpenMessage = Schema.Struct({
  type: Schema.Literal("open"),
  url: Schema.String,
});

const isOpenMessage = Schema.is(OpenMessage);

/** Notification clicks the service worker hands to this open tab. */
const notificationClicks = Stream.callback<typeof DeviceBackgroundMessage.Type>(
  (queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (!("serviceWorker" in navigator)) return undefined;

        const listener = (event: MessageEvent<unknown>) => {
          if (isOpenMessage(event.data)) {
            Queue.offerUnsafe(
              queue,
              DeviceBackgroundMessage.ClickedNotification({
                url: event.data.url,
              })
            );
          }
        };

        navigator.serviceWorker.addEventListener("message", listener);

        return listener;
      }),
      (listener) =>
        Effect.sync(() => {
          if (listener !== undefined) {
            navigator.serviceWorker.removeEventListener("message", listener);
          }
        })
    )
);

/**
 * Mounted while someone is signed in; draws nothing. Prepares this device
 * after sign-in and opens a notification clicked while the app is open in
 * this tab, without reloading it.
 */
export const DeviceBackgroundNoDeps = Html.component({
  name: "DeviceBackground",
  props: Schema.Struct({ origin: Schema.String }),
  /** Whether it offers to turn notifications on again. */
  model: Schema.Struct({ offer: Schema.Boolean }),
  message: DeviceBackgroundMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({ offer: false }).run(
      PrepareDevice.make({}).pipe(
        Command.map((lost) =>
          lost
            ? DeviceBackgroundMessage.FoundPushSubscriptionLost()
            : Component.noop
        )
      )
    ),
  update: {
    FoundPushSubscriptionLost: ($) => $.evolve({ offer: true }),
    ClickedTurnOnPush: ($) =>
      $.evolve({ offer: false }).run(TurnOnPush.make({})),
    ClickedKeepPushOff: ($) =>
      $.evolve({ offer: false }).run(KeepPushOff.make({})),
    SucceededTurnOnPush: ($) =>
      $.send(
        ToastProvider,
        addToast("push-offer", "Notifications enabled on this device")
      ),
    FailedTurnOnPush: ($, { message }) =>
      $.send(ToastProvider, addToast("push-offer", message, "error")),
    ClickedNotification: ($, { url }) => {
      let target: URL;

      try {
        target = new URL(url, $.props.origin);
      } catch {
        return $.model;
      }

      if (target.origin !== $.props.origin) return $.model;

      const href = `${target.pathname}${target.search}${target.hash}`;

      return Option.isNone(AppRoute.parse(href))
        ? $.model
        : $.run(OpenNotification.make({ href }));
    },
  },
  subscriptions: () => [
    Subscription.make("notification-clicks", null, () => notificationClicks),
  ],
  view: (h, model) =>
    model.offer
      ? h.section
          .class("device-offer")
          .attrs({
            role: "alertdialog",
            "aria-labelledby": h.id("title"),
            "aria-describedby": h.id("detail"),
          })
          .children(
            h.strong
              .id(h.id("title"))
              .children("Notifications are off on this device"),
            h.p
              .id(h.id("detail"))
              .children("This browser stopped getting them."),
            h.div
              .class("device-offer-actions")
              .children(
                h.button
                  .class("btn btn-quiet btn-sm")
                  .attr("type", "button")
                  .on("click", DeviceBackgroundMessage.ClickedKeepPushOff())
                  .children("Keep off"),
                h.button
                  .class("btn btn-primary btn-sm")
                  .attr("type", "button")
                  .on("click", DeviceBackgroundMessage.ClickedTurnOnPush())
                  .children("Turn on")
              )
          )
      : h.span.attr("hidden", ""),
});

export const DeviceBackground = DeviceBackgroundNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      PrepareDevice.layer,
      TurnOnPush.layer,
      KeepPushOff.layer,
      OpenNotification.layer
    ).pipe(Layer.provide([PushDevice.layerBrowser, CoreClient.layer]))
  )
);
