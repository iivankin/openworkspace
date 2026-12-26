import { Effect, Function, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Bell, BellOff, Smartphone } from "lucide";

import type { PushConfig } from "../../shared/api/groups/account.ts";
import { Icon } from "../components/icon.ts";
import { CoreClient } from "../services/core-client.ts";
import { ActionFailed } from "../ui/action-failed.ts";
import { Group, PageHeader, Row } from "../ui/blocks.ts";
import { keepLoaded } from "../ui/keep-loaded.ts";
import { addToast } from "../ui/toast.ts";
import { GetPushConfig } from "./account-queries.ts";
import { PushDevice, PushDeviceStatus, PushFailed } from "./push-device.ts";

/** This browser's notification state; turning them on or off refreshes it. */
const PushDeviceTag = Query.Tag("settings/push-device");

/** What this browser can do about notifications, read without registering it again. */
export class GetPushDeviceStatus extends Query.Service<GetPushDeviceStatus>()(
  "settings/GetPushDeviceStatus",
  {
    args: { publicKey: Schema.String },
    success: PushDeviceStatus,
    error: PushFailed,
    staleTime: 0,
    tags: [PushDeviceTag],
  }
) {
  static readonly layer = this.toLayer(
    PushDevice.useSync(
      (device) =>
        ({ publicKey }) =>
          device.status(publicKey)
    )
  );
}

export const NotificationsMessage = UiSchema.TaggedEnum({
  ClickedEnable: { publicKey: Schema.String },
  ClickedDisable: {},
  ClickedRetry: {},
  SucceededEnablePush: {},
  FailedEnablePush: { message: Schema.String },
  SucceededDisablePush: { browserUnsubscribed: Schema.Boolean },
  FailedDisablePush: { message: Schema.String },
});

export class EnablePush extends Command.Service<EnablePush>()(
  "settings/EnablePush",
  {
    args: { publicKey: Schema.String },
    success: NotificationsMessage,
    invalidates: () => [PushDeviceTag],
  }
) {
  static readonly layer = this.toLayer(
    PushDevice.useSync(
      (device) =>
        ({ publicKey }) =>
          device.enable(publicKey).pipe(
            Effect.match({
              onSuccess: () => NotificationsMessage.SucceededEnablePush(),
              onFailure: ({ message }) =>
                NotificationsMessage.FailedEnablePush({ message }),
            })
          )
    )
  );
}

export class DisablePush extends Command.Service<DisablePush>()(
  "settings/DisablePush",
  {
    args: {},
    success: NotificationsMessage,
    invalidates: () => [PushDeviceTag],
  }
) {
  static readonly layer = this.toLayer(
    PushDevice.useSync(
      (device) => () =>
        device.disable.pipe(
          Effect.match({
            onSuccess: (browserUnsubscribed) =>
              NotificationsMessage.SucceededDisablePush({
                browserUnsubscribed,
              }),
            onFailure: ({ message }) =>
              NotificationsMessage.FailedDisablePush({ message }),
          })
        )
    )
  );
}

/** Checks the server's push settings and this browser again. Silent: the queries answer. */
export class CheckPushAgain extends Command.Service<CheckPushAgain>()(
  "settings/CheckPushAgain",
  {
    args: {},
    invalidates: () => [PushDeviceTag, GetPushConfig],
  }
) {
  static readonly layer = this.toLayer(() => Effect.void);
}

type DeviceState =
  | { readonly _tag: "loading" }
  | { readonly _tag: "error" }
  | { readonly _tag: "off"; readonly sentence: string }
  | {
      readonly _tag: "ready";
      readonly status: PushDeviceStatus;
      readonly publicKey: string;
    };

/**
 * Settings → Notifications: turns this browser's notifications on or off.
 * A browser has one push subscription for the app, so every app's
 * notifications share this switch; modules' blocks below it choose what
 * each notifies about.
 */
export const NotificationsSectionNoDeps = Html.component({
  name: "NotificationsSection",
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: NotificationsMessage,
  queries: {
    config: { query: GetPushConfig, args: () => ({}) },
    device: {
      query: GetPushDeviceStatus,
      args: ({ queries }) =>
        AsyncResult.isSuccess(queries.config) &&
        queries.config.value.enabled &&
        queries.config.value.publicKey !== null
          ? { publicKey: queries.config.value.publicKey }
          : undefined,
    },
  },
  restore: false,
}).make({
  init: () => ({ error: null }),
  update: {
    ClickedEnable: ($, { publicKey }) =>
      $.evolve({ error: null }).run(EnablePush.make({ publicKey })),
    ClickedDisable: ($) => $.evolve({ error: null }).run(DisablePush.make({})),
    ClickedRetry: ($) => $.evolve({ error: null }).run(CheckPushAgain.make({})),
    SucceededEnablePush: ($) =>
      $.send(
        ToastProvider,
        addToast("push", "Notifications enabled on this device")
      ),
    FailedEnablePush: ($, { message }) => $.evolve({ error: message }),
    SucceededDisablePush: ($, { browserUnsubscribed }) =>
      $.send(
        ToastProvider,
        browserUnsubscribed
          ? addToast("push", "Notifications disabled on this device")
          : addToast(
              "push",
              "Notifications are disabled; this browser kept an unused subscription.",
              "warning"
            )
      ),
    FailedDisablePush: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const busy = h.isRunning(EnablePush) || h.isRunning(DisablePush);
    const state = deviceState(h.queries.config, h.queries.device);

    return h.div.class("settings-section").children(
      PageHeader(
        h,
        "Notifications",
        "Alerts from your workspace on this device, even when it's closed."
      ),
      model.error !== null &&
        ActionFailed(h, {
          title: "Notifications didn't change",
          message: model.error,
        }),
      Group(h).children(
        Row(h, {
          lead: h.span.class("ic2 ic2-blue").children(Icon(h, Smartphone)),
          title: "This device",
          detail: sentence(state),
          trail: action(h, state, busy),
        })
      )
    );
  },
});

function deviceState(
  configAnswer: AsyncResult.AsyncResult<typeof PushConfig.Type, unknown>,
  deviceAnswer: AsyncResult.AsyncResult<PushDeviceStatus, unknown>
) {
  const config = keepLoaded(configAnswer);
  const device = keepLoaded(deviceAnswer);

  if (AsyncResult.isFailure(config)) {
    return { _tag: "error" } satisfies DeviceState;
  }

  if (!AsyncResult.isSuccess(config)) {
    return { _tag: "loading" } satisfies DeviceState;
  }

  const { enabled, publicKey, error } = config.value;

  if (error !== null) {
    return { _tag: "off", sentence: error } satisfies DeviceState;
  }

  if (!enabled || publicKey === null) {
    return {
      _tag: "off",
      sentence: "Web Push is not configured on this server.",
    } satisfies DeviceState;
  }

  if (AsyncResult.isFailure(device)) {
    return { _tag: "error" } satisfies DeviceState;
  }

  if (!AsyncResult.isSuccess(device)) {
    return { _tag: "loading" } satisfies DeviceState;
  }

  return {
    _tag: "ready",
    status: device.value,
    publicKey,
  } satisfies DeviceState;
}

function sentence(state: DeviceState) {
  switch (state._tag) {
    case "loading": {
      return "Checking whether this device can get notifications…";
    }

    case "error": {
      return "Could not check this device. Try again.";
    }

    case "off": {
      return state.sentence;
    }

    case "ready": {
      switch (state.status) {
        case "unsupported": {
          return "Push is unavailable in this browser. On iPhone or iPad, add the app to the Home Screen first.";
        }

        case "denied": {
          return "Notifications are blocked in this browser's site settings.";
        }

        case "enabled": {
          return "This device can notify you when OpenWorkspace is closed.";
        }

        case "prompt": {
          return "Enable notifications for this browser and device.";
        }

        default: {
          return Function.absurd<string>(state.status);
        }
      }
    }

    default: {
      return Function.absurd<string>(state);
    }
  }
}

function action(
  h: Html.H<typeof NotificationsMessage.Type>,
  state: DeviceState,
  busy: boolean
) {
  if (state._tag === "error") {
    return h.button
      .class("btn btn-quiet btn-sm")
      .attr("type", "button")
      .on("click", NotificationsMessage.ClickedRetry())
      .children("Retry");
  }

  if (state._tag === "ready" && state.status === "enabled") {
    return h.button
      .class("btn btn-quiet btn-sm")
      .attr("type", "button")
      .disabled(busy)
      .on("click", NotificationsMessage.ClickedDisable())
      .children(Icon(h, BellOff), busy ? "Disabling…" : "Disable");
  }

  const button = h.button
    .class("btn btn-primary btn-sm")
    .attr("type", "button");

  return (
    state._tag === "ready" && state.status === "prompt"
      ? button
          .disabled(busy)
          .on(
            "click",
            NotificationsMessage.ClickedEnable({ publicKey: state.publicKey })
          )
      : button.disabled(true)
  ).children(Icon(h, Bell), busy ? "Enabling…" : "Enable");
}

export const NotificationsSection = NotificationsSectionNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetPushConfig.layer,
      GetPushDeviceStatus.layer,
      EnablePush.layer,
      DisablePush.layer,
      CheckPushAgain.layer
    ).pipe(Layer.provide([CoreClient.layer, PushDevice.layerBrowser]))
  )
);
