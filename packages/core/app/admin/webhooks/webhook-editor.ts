import { Option, Redacted, Schema } from "effect";
import type { Types } from "effect";
import { Command, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { FlaskConical, Inbox, RotateCw, Trash2, TriangleAlert } from "lucide";

import type { WebhookChange } from "../../../shared/api/groups/admin-webhooks.ts";
import {
  noCredentials,
  WebhookListing,
  WebhookResourceChoices,
} from "../../../shared/api/groups/admin-webhooks.ts";
import { mergeWebhookEvents } from "../../../shared/webhooks.ts";
import { Icon } from "../../components/icon.ts";
import { clientModules } from "../../modules/registry.ts";
import { failureMessage } from "../../session/sign-in-page.ts";
import { ConfirmDialog } from "../../ui/confirm-dialog.ts";
import { FormDialog } from "../../ui/form-dialog.ts";
import { Secret } from "../../ui/one-time-secret-dialog.ts";
import { RefreshFailed } from "../../ui/refresh-failed.ts";
import { TextField } from "../../ui/text-field.ts";
import { addToast } from "../../ui/toast.ts";
import { SwitchRow } from "../apps/fields.ts";
import {
  CreateWebhook,
  DeleteWebhook,
  RotateWebhookSecret,
  TestWebhook,
  UpdateWebhook,
} from "./webhooks-queries.ts";

type Offered = {
  readonly label: string;
  readonly description: string;
  readonly resource?: string;
};

/** The events this app can send: the modules' first, in their order, then core's. */
export function offeredEvents() {
  const offered: ReadonlyMap<string, Offered> = new Map(
    Object.entries(mergeWebhookEvents(clientModules))
  );

  return offered;
}

const isHttps = (value: string) => {
  try {
    return new URL(value.trim()).protocol === "https:";
  } catch {
    return false;
  }
};

export const WebhookForm = Validation.make(
  {
    name: {
      required: "Give it a name",
      rules: [
        [
          (value: string) => value.trim().length >= 2,
          "Use at least 2 characters",
        ],
        [
          (value: string) => value.trim().length <= 80,
          "Use at most 80 characters",
        ],
      ],
    },
    url: {
      required: "Add the address that receives the events",
      rules: [
        [isHttps, "Webhook URL must use HTTPS"],
        [
          (value: string) => noCredentials(value.trim()),
          "Webhook URL cannot contain credentials or a fragment",
        ],
      ],
    },
    events: {
      value: Schema.Array(Schema.String),
      required: "Choose at least one event",
    },
    resourceIds: {
      value: Schema.Array(Schema.String),
      required: (values) =>
        values.events.some(
          (event) => offeredEvents().get(event)?.resource !== undefined
        )
          ? "Choose what its events are about."
          : false,
    },
    enabled: { value: Schema.Boolean },
  },
  { mode: "onBlur" }
);

type Values = (typeof WebhookForm.State.Type)["values"];

const EditorRef = Html.ref("WebhookEditorForm", "form");
const TextName = Schema.Literals(["name", "url"]);

export const WebhookEditorMessage = UiSchema.TaggedEnum({
  UpdatedText: { name: TextName, value: Schema.String },
  LeftText: { name: TextName },
  ToggledEvent: { event: Schema.String, checked: Schema.Boolean },
  ToggledResource: { id: Schema.String, checked: Schema.Boolean },
  ToggledEnabled: { checked: Schema.Boolean },
  SubmittedWebhook: {},
  SucceededCreateWebhook: { id: Schema.String, secret: Secret },
  SucceededUpdateWebhook: {},
  ClickedTest: {},
  SucceededTest: {},
  ClickedRotate: {},
  ClickedDelete: {},
  RequestedCloseConfirmDialog: {},
  ConfirmedRotate: {},
  SucceededRotate: { secret: Secret },
  ConfirmedDelete: {},
  SucceededDelete: {},
  FailedWebhookAction: { message: Schema.String },
  RequestedCloseEditor: {},
  ClickedRetryRefresh: {},
});

type Message = typeof WebhookEditorMessage.Type;

export const WebhookEditorEvents = UiSchema.TaggedEnum({
  RequestedClose: {},
  /** A new or rotated signing secret, shown once by the page. */
  ReceivedSecret: { secret: Secret },
  /** Retry after the page's settings couldn't be refreshed. */
  RequestedRefresh: {},
});

function initialValues(webhook: WebhookListing | null) {
  const values: Values =
    webhook === null
      ? {
          name: "",
          url: "",
          events: [...offeredEvents().keys()].slice(0, 1),
          resourceIds: [],
          enabled: true,
        }
      : {
          name: webhook.name,
          url: webhook.url,
          events: webhook.events,
          resourceIds: webhook.resourceIds,
          enabled: webhook.enabled,
        };

  return values;
}

const aboutResources = (events: readonly string[]) =>
  events.some((event) => offeredEvents().get(event)?.resource !== undefined);

/**
 * Saving the endpoint unchanged resumes its delivery as you: some of what it
 * covers stopped getting events (whoever saved it can't open it), and you
 * can choose all of it.
 */
function resumesDelivery(
  initial: WebhookListing | null,
  choices: readonly WebhookResourceChoices[],
  values: Values
) {
  if (initial === null || !initial.enabled) return false;

  const selectable = new Set(
    choices.flatMap((choice) => choice.items.map((item) => item.id))
  );

  return (
    JSON.stringify(values) === JSON.stringify(initialValues(initial)) &&
    aboutResources(values.events) &&
    initial.resources.some((resource) => !resource.available) &&
    initial.resourceIds.every((id) => selectable.has(id))
  );
}

/**
 * A webhook endpoint in a dialog: its name, URL, events and the resources
 * they're about, on or off; for a saved one also a test delivery, a new
 * signing secret and deleting it. Declared endpoints are read-only.
 */
export const WebhookEditor = Html.component({
  name: "WebhookEditor",
  props: Schema.Struct({
    /** The endpoint as it was when the editor opened; null for a new one. */
    initial: Schema.NullOr(WebhookListing),
    choices: Schema.Array(WebhookResourceChoices),
    /** The page's settings couldn't be refreshed: what's shown may be old. */
    stale: Schema.Boolean,
  }),
  model: Schema.Struct({
    form: WebhookForm.State,
    confirming: Schema.Literals(["none", "rotate", "delete"]),
    submitting: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: WebhookEditorMessage,
  events: WebhookEditorEvents,
  restore: (model) => ({
    ...model,
    submitting: false,
    confirming: "none" as const,
  }),
}).make({
  init: ($) => ({
    form: WebhookForm.init(initialValues($.props.initial)),
    confirming: "none" as const,
    submitting: false,
    error: null,
  }),
  update: {
    UpdatedText: ($, { name, value }) =>
      $.evolve({ form: (f) => WebhookForm.change(f, name, value) }),
    LeftText: ($, { name }) =>
      $.evolve({ form: (f) => WebhookForm.blur(f, name) }),
    ToggledEvent: ($, { event, checked }) =>
      $.evolve({
        form: (f) =>
          WebhookForm.change(
            f,
            "events",
            checked
              ? [...f.values.events, event]
              : f.values.events.filter((item) => item !== event)
          ),
      }),
    ToggledResource: ($, { id, checked }) =>
      $.evolve({
        form: (f) =>
          WebhookForm.change(
            f,
            "resourceIds",
            checked
              ? [...f.values.resourceIds, id]
              : f.values.resourceIds.filter((item) => item !== id)
          ),
      }),
    ToggledEnabled: ($, { checked }) =>
      $.evolve({ form: (f) => WebhookForm.change(f, "enabled", checked) }),
    SubmittedWebhook: ($) => {
      if ($.model.submitting) return $.model;
      const form = WebhookForm.submit($.model.form);
      const { initial } = $.props;

      return Option.match(WebhookForm.validate(form).value, {
        onNone: () => $.evolve({ form }),
        onSome: (values) => {
          // Resources belong to events about them only.
          const resourceIds = aboutResources(values.events)
            ? values.resourceIds
            : [];

          const payload = {
            name: values.name.trim(),
            url: values.url.trim(),
            events: values.events,
            resourceIds,
            enabled: values.enabled,
          };

          const onFailure = (error: Parameters<typeof failureMessage>[0]) =>
            WebhookEditorMessage.FailedWebhookAction({
              message: failureMessage(error),
            });

          if (initial === null) {
            return $.evolve({ form, submitting: true, error: null }).run(
              CreateWebhook.make({ payload }).pipe(
                Command.match({
                  onSuccess: (result) =>
                    WebhookEditorMessage.SucceededCreateWebhook({
                      id: result.webhook.id,
                      secret: Redacted.make(result.signingSecret),
                    }),
                  onFailure,
                })
              )
            );
          }

          // Only what changed, so a change someone made meanwhile elsewhere stays.
          const same = (a: readonly string[], b: readonly string[]) =>
            JSON.stringify(a) === JSON.stringify(b);

          const eventsChanged = !same(payload.events, initial.events);

          const change: Types.Mutable<WebhookChange> = {};

          if (payload.name !== initial.name) change.name = payload.name;

          if (payload.url !== initial.url) change.url = payload.url;

          if (payload.enabled !== initial.enabled) {
            change.enabled = payload.enabled;
          }

          if (eventsChanged) change.events = payload.events;

          if (
            !same(resourceIds, initial.resourceIds) ||
            resumesDelivery(initial, $.props.choices, $.model.form.values) ||
            eventsChanged
          ) {
            change.resourceIds = resourceIds;
          }

          if (Object.keys(change).length === 0) {
            return $.evolve({ form }).emit(
              WebhookEditorEvents.RequestedClose()
            );
          }

          return $.evolve({ form, submitting: true, error: null }).run(
            UpdateWebhook.make({
              params: { id: initial.id },
              payload: change,
            }).pipe(
              Command.match({
                onSuccess: () => WebhookEditorMessage.SucceededUpdateWebhook(),
                onFailure,
              })
            )
          );
        },
      });
    },
    SucceededCreateWebhook: ($, { secret }) =>
      $.evolve({ submitting: false })
        .send(ToastProvider, addToast("webhook-saved", "Webhook created"))
        .emit(WebhookEditorEvents.ReceivedSecret({ secret })),
    SucceededUpdateWebhook: ($) =>
      $.evolve({ submitting: false })
        .send(ToastProvider, addToast("webhook-saved", "Webhook updated"))
        .emit(WebhookEditorEvents.RequestedClose()),
    ClickedTest: ($) => {
      const { initial } = $.props;

      if (initial === null) return $.model;

      return $.evolve({ error: null }).run(
        TestWebhook.make({ params: { id: initial.id } }).pipe(
          Command.match({
            onSuccess: () => WebhookEditorMessage.SucceededTest(),
            onFailure: (error) =>
              WebhookEditorMessage.FailedWebhookAction({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    SucceededTest: ($) =>
      $.send(ToastProvider, addToast("webhook-test", "Test delivery queued")),
    ClickedRotate: ($) => $.evolve({ confirming: "rotate" }),
    ClickedDelete: ($) => $.evolve({ confirming: "delete" }),
    RequestedCloseConfirmDialog: ($) => $.evolve({ confirming: "none" }),
    ConfirmedRotate: ($) => {
      const { initial } = $.props;

      if (initial === null) return $.model;

      return $.evolve({ confirming: "none", error: null }).run(
        RotateWebhookSecret.make({ params: { id: initial.id } }).pipe(
          Command.match({
            onSuccess: (result) =>
              WebhookEditorMessage.SucceededRotate({
                secret: Redacted.make(result.signingSecret),
              }),
            onFailure: (error) =>
              WebhookEditorMessage.FailedWebhookAction({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    SucceededRotate: ($, { secret }) =>
      $.send(
        ToastProvider,
        addToast("webhook-secret", "Signing secret rotated")
      ).emit(WebhookEditorEvents.ReceivedSecret({ secret })),
    ConfirmedDelete: ($) => {
      const { initial } = $.props;

      if (initial === null) return $.model;

      return $.evolve({ confirming: "none", error: null }).run(
        DeleteWebhook.make({ params: { id: initial.id } }).pipe(
          Command.match({
            onSuccess: () => WebhookEditorMessage.SucceededDelete(),
            onFailure: (error) =>
              WebhookEditorMessage.FailedWebhookAction({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    SucceededDelete: ($) =>
      $.send(
        ToastProvider,
        addToast("webhook-deleted", "Webhook deleted")
      ).emit(WebhookEditorEvents.RequestedClose()),
    FailedWebhookAction: ($, { message }) =>
      $.evolve({ submitting: false, error: message }),
    ClickedRetryRefresh: ($) => $.emit(WebhookEditorEvents.RequestedRefresh()),
    RequestedCloseEditor: ($) =>
      $.model.submitting
        ? $.model
        : $.emit(WebhookEditorEvents.RequestedClose()),
  },
  view: (h, model) => {
    const { initial } = h.props;
    const { choices } = h.props;
    const managed = initial?.managedBy === "deployment";
    const disabled = managed || model.submitting;
    const validated = WebhookForm.validate(model.form);
    const { values } = model.form;
    const offered = offeredEvents();
    // An endpoint keeps events no module here sends any more until they're unticked.
    const events = [...new Set([...offered.keys(), ...values.events])];

    const kinds = new Set(
      values.events.flatMap((event) => offered.get(event)?.resource ?? [])
    );

    const shownChoices = choices.filter((choice) => kinds.has(choice.kind));

    const unavailable =
      initial?.resources.filter((resource) => !resource.available) ?? [];

    const busy = h.isRunning(RotateWebhookSecret) || h.isRunning(DeleteWebhook);

    const fieldError = (field: {
      readonly _tag: string;
      readonly errors?: readonly string[];
    }) => (field._tag === "Invalid" ? field.errors?.[0] : undefined);

    const fields = h.div.class("form-stack").children(
      // In the dialog, where it can be reached; what's typed stays.
      h.props.stale &&
        RefreshFailed(h, {
          message: "Could not refresh webhook settings.",
          busy: false,
          onRetry: WebhookEditorMessage.ClickedRetryRefresh(),
        }),
      managed &&
        h.p
          .class("inline-warn")
          .children(
            Icon(h, TriangleAlert),
            "Declared in alchemy.run.ts: change it there and deploy. Its signing secret is the Webhook resource's secret."
          ),
      h.div.class("two").children(
        TextField(h, {
          key: "name",
          label: "Name",
          placeholder: "Automation service",
          value: values.name,
          field: validated.fields.name,
          disabled,
          onUpdate: (value) =>
            WebhookEditorMessage.UpdatedText({ name: "name", value }),
          onBlur: WebhookEditorMessage.LeftText({ name: "name" }),
        }),
        TextField(h, {
          key: "url",
          label: "Endpoint URL",
          type: "url",
          placeholder: "https://hooks.example.com/openworkspace",
          value: values.url,
          field: validated.fields.url,
          disabled,
          onUpdate: (value) =>
            WebhookEditorMessage.UpdatedText({ name: "url", value }),
          onBlur: WebhookEditorMessage.LeftText({ name: "url" }),
        })
      ),
      h.fieldset.class("events").children(
        h.legend("Events"),
        h.div.class("group event-list").children(
          events.map((event) =>
            h.label
              .key(event)
              .class("pick")
              .children(
                h.input
                  .attr("type", "checkbox")
                  .checked(values.events.includes(event))
                  .disabled(disabled)
                  .on("change", ({ checked }) =>
                    WebhookEditorMessage.ToggledEvent({ event, checked })
                  ),
                h.span
                  .class("grow")
                  .children(
                    h.b(offered.get(event)?.label ?? event),
                    h.small(
                      offered.get(event)?.description ??
                        "Not sent by this workspace's modules."
                    )
                  )
              )
          )
        ),
        fieldError(validated.fields.events) !== undefined &&
          h.span
            .class("err")
            .attr("role", "alert")
            .children(fieldError(validated.fields.events) ?? "")
      ),
      !managed &&
        initial !== null &&
        unavailable.length > 0 &&
        Unavailable(h, initial),
      !managed &&
        shownChoices.map((choice) =>
          h.fieldset
            .key(choice.kind)
            .class("events")
            .children(
              h.legend(choice.label),
              h.small
                .class("help")
                .children(
                  "Events about these are sent only while you can open them; you can choose the ones you have access to."
                ),
              choice.items.length === 0
                ? h.p
                    .class("inline-warn")
                    .children(
                      Icon(h, Inbox),
                      "You can't open any of these, so none of their events can be sent."
                    )
                : h.div.class("group event-list").children(
                    choice.items.map((item) =>
                      h.label
                        .key(item.id)
                        .class("pick")
                        .children(
                          h.input
                            .attr("type", "checkbox")
                            .checked(values.resourceIds.includes(item.id))
                            .disabled(disabled)
                            .on("change", ({ checked }) =>
                              WebhookEditorMessage.ToggledResource({
                                id: item.id,
                                checked,
                              })
                            ),
                          h.span
                            .class("grow")
                            .children(
                              h.b(item.label),
                              item.description !== undefined &&
                                h.small(item.description)
                            )
                        )
                    )
                  )
            )
        ),
      fieldError(validated.fields.resourceIds) !== undefined &&
        h.span
          .class("err")
          .attr("role", "alert")
          .children(fieldError(validated.fields.resourceIds) ?? ""),
      h.div.class("group switches").children(
        SwitchRow(h, {
          label: "Endpoint enabled",
          detail: "Pausing preserves its URL, events, and delivery history.",
          checked: values.enabled,
          disabled,
          onToggle: (checked) =>
            WebhookEditorMessage.ToggledEnabled({ checked }),
        })
      ),
      initial !== null &&
        h.div.class("preset-row").children(
          h.button
            .class("btn btn-quiet btn-sm")
            .attr("type", "button")
            .disabled(h.isRunning(TestWebhook) || values.url !== initial.url)
            .on("click", WebhookEditorMessage.ClickedTest())
            .children(
              Icon(h, FlaskConical),
              h.isRunning(TestWebhook) ? "Sending…" : "Send test"
            ),
          !managed &&
            h.button
              .class("btn btn-quiet btn-sm")
              .attr("type", "button")
              .disabled(busy)
              .on("click", WebhookEditorMessage.ClickedRotate())
              .children(Icon(h, RotateCw), "Rotate secret"),
          !managed &&
            h.button
              .class("btn btn-quiet btn-sm btn-danger-text")
              .attr("type", "button")
              .disabled(busy)
              .on("click", WebhookEditorMessage.ClickedDelete())
              .children(Icon(h, Trash2), "Delete")
        )
    );

    return h.div.style({ display: "contents" }).children(
      FormDialog(h, {
        key: "editor",
        open: true,
        title: initial?.name ?? "New webhook",
        detail:
          "Selected events are delivered across the workspace; events about mailboxes and the like only for the ones chosen below.",
        submit: managed
          ? "Close"
          : resumesDelivery(initial, choices, values)
            ? "Resume delivery with my access"
            : initial === null
              ? model.submitting
                ? "Creating…"
                : "Create webhook"
              : model.submitting
                ? "Saving…"
                : "Save changes",
        busy: model.submitting,
        unsaved:
          !managed &&
          JSON.stringify(values) !== JSON.stringify(initialValues(initial)),
        formRef: EditorRef,
        error: model.error,
        onSubmit: managed
          ? WebhookEditorMessage.RequestedCloseEditor()
          : WebhookEditorMessage.SubmittedWebhook(),
        onCancel: WebhookEditorMessage.RequestedCloseEditor(),
        fields,
      }),
      ConfirmDialog(h, {
        key: "rotate",
        open: model.confirming === "rotate",
        title: "Rotate signing secret?",
        detail:
          "The current secret stops working immediately. Update the receiving service before sending more events.",
        confirm: "Rotate secret",
        danger: true,
        onConfirm: WebhookEditorMessage.ConfirmedRotate(),
        onCancel: WebhookEditorMessage.RequestedCloseConfirmDialog(),
      }),
      ConfirmDialog(h, {
        key: "delete",
        open: model.confirming === "delete",
        title: `Delete “${initial?.name ?? "webhook"}”?`,
        detail:
          "Delivery stops immediately and its recent delivery history is removed.",
        confirm: "Delete webhook",
        danger: true,
        onConfirm: WebhookEditorMessage.ConfirmedDelete(),
        onCancel: WebhookEditorMessage.RequestedCloseConfirmDialog(),
      })
    );
  },
});

/**
 * What an endpoint covers that no longer gets events: whoever saved it can't
 * open it any more, or it's gone. Saving it as yourself resumes delivery.
 */
function Unavailable(h: Html.H<Message>, webhook: WebhookListing) {
  const unavailable = webhook.resources.filter(
    (resource) => !resource.available
  );

  const gone = unavailable.filter((resource) => resource.label === null);
  const lost = unavailable.filter((resource) => resource.label !== null);
  const owner = webhook.savedBy ?? "Whoever saved this endpoint";

  return h.div
    .class("form-stack")
    .children(
      lost.length > 0 &&
        h.p
          .class("inline-warn")
          .children(
            Icon(h, TriangleAlert),
            `Events about ${lost.map((resource) => resource.label).join(", ")} aren't delivered: ${owner}, who saved this endpoint, can no longer open ${lost.length === 1 ? "it" : "them"}.`
          ),
      gone.length > 0 &&
        h.p
          .class("inline-warn")
          .children(
            Icon(h, TriangleAlert),
            `${gone.length === 1 ? "Something it covered is gone or no longer gets events" : `${gone.length} things it covered are gone or no longer get events`}; remove ${gone.length === 1 ? "it" : "them"} here.`
          )
    );
}
