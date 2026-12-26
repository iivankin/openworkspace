import { Context, Effect, Layer, Option, Schema } from "effect";
import { Query } from "effect/ui";

import { CoreClient } from "../services/core-client.ts";

/** This browser's notification state: what changes it refreshes what shows it. */
export const PushDeviceTag = Query.Tag("settings/push-device");

/** Something about this device's notifications went wrong, in words a person can act on. */
export class PushFailed extends Schema.TaggedError<PushFailed>()("PushFailed", {
  message: Schema.String,
}) {}

/** What this browser can do about notifications, for the server's current key. */
export const PushDeviceStatus = Schema.Literals([
  "unsupported",
  "denied",
  "prompt",
  "enabled",
]);

export type PushDeviceStatus = typeof PushDeviceStatus.Type;

const SERVICE_WORKER_READY_TIMEOUT_MS = 10_000;
const SUBSCRIBE_TIMEOUT_MS = 20_000;

/** Set when the person turned this device's notifications off, so the app doesn't offer them again. */
const TURNED_OFF_KEY = "openworkspace-push-off";

function turnedOff() {
  try {
    return localStorage.getItem(TURNED_OFF_KEY) === "1";
  } catch {
    return false;
  }
}

function setTurnedOff(off: boolean) {
  try {
    if (off) localStorage.setItem(TURNED_OFF_KEY, "1");
    else localStorage.removeItem(TURNED_OFF_KEY);
  } catch {
    // Without storage the offer just comes back on the next start.
  }
}

function pushIsSupported() {
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/**
 * Whether a subscription was made with the server's current VAPID key. One
 * made with another key (keys change when a stage is recreated) still looks
 * active, but the push service rejects every message signed with the new one.
 */
function pushKeyMatches(
  subscriptionKey: ArrayBuffer | null,
  currentKey: Uint8Array
) {
  if (!subscriptionKey) return false;
  const bytes = new Uint8Array(subscriptionKey);

  return (
    bytes.length === currentKey.length &&
    bytes.every((byte, index) => byte === currentKey[index])
  );
}

/** An API refusal's body: `{ error: { message } }`. */
const decodeRefusal = Schema.decodeUnknownOption(
  Schema.Struct({ error: Schema.Struct({ message: Schema.String }) })
);

const failed = (cause: unknown) =>
  new PushFailed({
    message: Option.match(decodeRefusal(cause), {
      onNone: () =>
        cause instanceof Error && cause.message
          ? cause.message
          : "Couldn't reach the workspace. Check your connection and try again.",
      onSome: (refusal) => refusal.error.message,
    }),
  });

/** A browser Promise, its rejection in words. */
const attempt = <A>(f: () => Promise<A>) =>
  Effect.tryPromise({ try: f, catch: failed });

const serverKey = (publicKey: string) =>
  attempt(async () => {
    const { urlBase64ToUint8Array } = await import("@mmmike/web-push/vapid");

    return urlBase64ToUint8Array(publicKey);
  });

/** The service worker, once it's active; it may still be installing on a first visit. */
const activeRegistration = Effect.gen(function* () {
  const current = yield* attempt(() =>
    navigator.serviceWorker.getRegistration()
  );

  if (current?.active) return current;

  return yield* attempt(() => navigator.serviceWorker.ready).pipe(
    Effect.timeoutOrElse({
      duration: SERVICE_WORKER_READY_TIMEOUT_MS,
      orElse: () =>
        Effect.fail(
          new PushFailed({ message: "The notification service is unavailable" })
        ),
    })
  );
});

/** The service worker's registration, if there is one. */
const registration = attempt(() => navigator.serviceWorker.getRegistration());

const browserSubscription = Effect.gen(function* () {
  if (!pushIsSupported()) return null;
  const found = yield* registration;

  return found === undefined
    ? null
    : yield* attempt(() => found.pushManager.getSubscription());
});

const fail = (message: string) => Effect.fail(new PushFailed({ message }));

/**
 * This browser's push subscription, which every app's notifications share.
 * Bound to the session on the server: claimed after sign-in, dropped before
 * sign-out. The web-push helpers load only when first needed.
 */
export class PushDevice extends Context.Service<
  PushDevice,
  {
    /** Inspects the browser without registering it again. */
    readonly status: (
      publicKey: string
    ) => Effect.Effect<PushDeviceStatus, PushFailed>;
    /** Asks for permission, subscribes with the server's key and registers the subscription. */
    readonly enable: (publicKey: string) => Effect.Effect<void, PushFailed>;
    /** Removes the registration and unsubscribes; `false` when the browser kept its subscription. */
    readonly disable: Effect.Effect<boolean, PushFailed>;
    /** Before sign-out: stops this device getting the account's notifications. Never fails. */
    readonly removeForSignOut: Effect.Effect<void>;
    /**
     * After sign-in: claims this browser's subscription for the session. One
     * the browser dropped (iOS does, now and then) is made again, unless the
     * person turned notifications off here; `"lost"` when the browser refuses
     * without a click.
     */
    readonly sync: Effect.Effect<"done" | "lost", PushFailed>;
    /** "Keep off": the app doesn't offer this device's notifications again. */
    readonly keepOff: Effect.Effect<void>;
  }
>()("settings/PushDevice") {
  static readonly layerBrowser = Layer.effect(
    PushDevice,
    Effect.gen(function* () {
      const client = yield* CoreClient;

      const bind = (subscription: PushSubscription) =>
        attempt(async () => {
          const { serializeSubscription } =
            await import("@mmmike/web-push/client");

          return serializeSubscription(subscription);
        }).pipe(
          Effect.flatMap((json) =>
            client.account
              .savePushSubscription({
                payload: { endpoint: json.endpoint, keys: json.keys },
              })
              .pipe(Effect.mapError(failed))
          )
        );

      const removeServer = (endpoint: string) =>
        client.account
          .removePushSubscription({ payload: { endpoint } })
          .pipe(Effect.mapError(failed));

      /** The subscription for the server's current key: `current`, or a new one in its place. */
      const subscriptionForKey = (
        found: ServiceWorkerRegistration,
        current: PushSubscription | null,
        publicKey: string
      ) =>
        Effect.gen(function* () {
          const key = yield* serverKey(publicKey);

          if (
            current &&
            pushKeyMatches(current.options.applicationServerKey, key)
          ) {
            return current;
          }

          if (current) {
            yield* removeServer(current.endpoint);
            // The browser has one subscription per service worker; another key needs it gone first.
            yield* attempt(() => current.unsubscribe());
          }

          return yield* attempt(() =>
            found.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: key,
            })
          ).pipe(
            // The browser waits for its maker's push service without an end.
            Effect.timeoutOrElse({
              duration: SUBSCRIBE_TIMEOUT_MS,
              orElse: () =>
                fail(
                  "The browser's notification service didn't answer. Check your connection and try again."
                ),
            })
          );
        });

      return PushDevice.of({
        status: (publicKey) =>
          Effect.gen(function* () {
            if (!pushIsSupported()) return "unsupported" as const;

            if (Notification.permission === "denied") return "denied" as const;

            if (Notification.permission !== "granted") return "prompt" as const;
            const subscription = yield* browserSubscription;

            if (!subscription) return "prompt" as const;

            return pushKeyMatches(
              subscription.options.applicationServerKey,
              yield* serverKey(publicKey)
            )
              ? ("enabled" as const)
              : ("prompt" as const);
          }),
        enable: (publicKey) =>
          Effect.gen(function* () {
            if (!pushIsSupported()) {
              return yield* fail("Push is not supported on this device");
            }

            if (
              (yield* attempt(() => Notification.requestPermission())) !==
              "granted"
            ) {
              return yield* fail("Notification permission was denied");
            }

            const found = yield* activeRegistration;

            const current = yield* attempt(() =>
              found.pushManager.getSubscription()
            );

            const subscription = yield* subscriptionForKey(
              found,
              current,
              publicKey
            );

            yield* bind(subscription).pipe(
              // Settings reads browser state: roll back a new subscription the server never confirmed.
              Effect.tapError(() =>
                subscription === current
                  ? Effect.void
                  : Effect.ignore(attempt(() => subscription.unsubscribe()))
              )
            );

            setTurnedOff(false);
          }),
        disable: Effect.gen(function* () {
          setTurnedOff(true);
          const subscription = yield* browserSubscription;

          if (!subscription) return true;
          yield* removeServer(subscription.endpoint);

          // The account mapping is already gone, which is the security boundary.
          return yield* attempt(() => subscription.unsubscribe()).pipe(
            Effect.orElseSucceed(() => false)
          );
        }),
        // Sign-out must not depend on browser push APIs being healthy.
        removeForSignOut: Effect.ignore(
          Effect.gen(function* () {
            const endpoint = (yield* browserSubscription)?.endpoint;

            if (endpoint) yield* removeServer(endpoint);
          })
        ),
        keepOff: Effect.sync(() => setTurnedOff(true)),
        sync: Effect.gen(function* () {
          if (!pushIsSupported()) return "done" as const;
          const found = yield* registration;

          if (!found) return "done" as const;

          const current = yield* attempt(() =>
            found.pushManager.getSubscription()
          );

          if (Notification.permission === "denied" && current) {
            yield* removeServer(current.endpoint);
          }

          if (
            Notification.permission !== "granted" ||
            (!current && turnedOff())
          ) {
            return "done" as const;
          }

          const config = yield* client.account
            .pushConfig()
            .pipe(Effect.mapError(failed));

          if (!config.publicKey) return "done" as const;

          const subscribed = subscriptionForKey(
            found,
            current,
            config.publicKey
          );

          const subscription = yield* current
            ? subscribed
            : Effect.orElseSucceed(subscribed, () => null);

          if (!subscription) return "lost" as const;
          yield* bind(subscription);

          return "done" as const;
        }),
      });
    })
  ).pipe(Layer.provide(CoreClient.layer));
}
