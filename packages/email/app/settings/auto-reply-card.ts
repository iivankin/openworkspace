import type { HostShared } from "@open-workspace/core/ui";
import {
  addToast,
  Chip,
  DateTimeField,
  Facts,
  FormDialog,
  Icon,
  FailedLoad,
  LoadingRows,
  StepDialog,
  TextField,
} from "@open-workspace/core/ui";
/**
 * One mailbox's auto-reply, read first and edited in a dialog: when it runs,
 * and one message for people inside the workspace and one for everyone
 * else, each able to be off. Settings → Auto-reply shows one per own
 * mailbox; an address's page under Administration shows its own.
 */
import { dateLocale } from "@open-workspace/core/ui/date-locale";
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { RadioGroup, ToastProvider } from "effect/ui/kit";
import { Plane } from "lucide";

import type { AutoReplyState } from "../../shared/api/groups/mail-settings.ts";
import { autoReplyAudiences } from "../../shared/mail.ts";
import { MailClient } from "../mail/api.ts";
import { CardHeader, SwitchRow } from "./fields.ts";
import { AutoReplyTag, failureText, GetAutoReply } from "./queries.ts";
import { RichBody } from "./rich-body.ts";
import {
  autoReplyImageUrl,
  richContentValue,
  storedImagesHtml,
} from "./rich-content.ts";

import "../styles/mail-settings.css";

const AutoReplyFailed = FailedLoad("mail/AutoReplyFailed", GetAutoReply);

const Audience = Schema.Literals(autoReplyAudiences);
const Who = Schema.Literals(["inside", "outside"]);

type Who = typeof Who.Type;

const MessageDraft = Schema.Struct({
  enabled: Schema.Boolean,
  subject: Schema.String,
  /** The editor's HTML; null until it reports an edit. */
  html: Schema.NullOr(Schema.String),
  /** Why its images keep it from being saved yet (one uploading or failed). */
  imageProblem: Schema.NullOr(Schema.String),
});

const Draft = Schema.Struct({
  /** The switch as the dialog opened with it; only a change is sent. */
  openedEnabled: Schema.Boolean,
  enabled: Schema.Boolean,
  /** Local date-times ("2026-12-24T09:00", `DateTimeField`); "" for none. */
  startsAt: Schema.String,
  endsAt: Schema.String,
  interval: Schema.String,
  inside: MessageDraft,
  outside: MessageDraft,
  audience: Audience,
});

type Draft = typeof Draft.Type;

export const AutoReplyCardMessage = UiSchema.TaggedEnum({
  ClickedEdit: {},
  RequestedCloseEditDialog: {},
  ToggledAutoReply: { checked: Schema.Boolean },
  UpdatedStart: { value: Schema.String },
  UpdatedEnd: { value: Schema.String },
  UpdatedInterval: { value: Schema.String },
  ToggledMessage: { who: Who, checked: Schema.Boolean },
  UpdatedSubject: { who: Who, value: Schema.String },
  ChangedMessage: {
    who: Who,
    html: Schema.String,
    problem: Schema.NullOr(Schema.String),
  },
  PickedAudience: { audience: Audience },
  SubmittedAutoReply: {},
  SucceededSaveAutoReply: {},
  FailedSaveAutoReply: { message: Schema.String },
});

type Msg = typeof AutoReplyCardMessage.Type;

const intervalMessage = "Enter a whole number of days from 1 to 30";

/** The interval typed, or null when it isn't a whole number from 1 to 30. */
function intervalDays(value: string) {
  const days = Number(value.trim());

  return value.trim() !== "" &&
    Number.isInteger(days) &&
    days >= 1 &&
    days <= 30
    ? days
    : null;
}

/** Saves the dialog: both messages' editor HTML becomes what the Worker stores. */
export class SaveAutoReplyText extends Command.Service<SaveAutoReplyText>()(
  "mail-settings/SaveAutoReplyText",
  {
    args: {
      mailboxId: Schema.String,
      draft: Draft,
      insideHtml: Schema.String,
      outsideHtml: Schema.String,
    },
    success: AutoReplyCardMessage,
    invalidates: () => [AutoReplyTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;

      return ({ mailboxId, draft, insideHtml, outsideHtml }) =>
        Effect.gen(function* () {
          const message = (who: Who, html: string) => ({
            ...richContentValue(html, mailboxId),
            enabled: draft[who].enabled,
            subject: draft[who].subject.trim() || null,
          });

          const at = (value: string) =>
            value === "" ? null : new Date(value).toISOString();

          return yield* client.mailSettings.saveAutoReply({
            params: { id: mailboxId },
            payload: {
              // Only a change: the banner may have turned it off meanwhile.
              ...(draft.enabled !== draft.openedEnabled && {
                enabled: draft.enabled,
              }),
              startsAt: at(draft.startsAt),
              endsAt: at(draft.endsAt),
              replyIntervalDays: intervalDays(draft.interval) ?? 4,
              inside: message("inside", insideHtml),
              outside: {
                ...message("outside", outsideHtml),
                audience: draft.audience,
              },
            },
          });
        }).pipe(
          Effect.match({
            onSuccess: () => AutoReplyCardMessage.SucceededSaveAutoReply(),
            onFailure: (error) =>
              AutoReplyCardMessage.FailedSaveAutoReply({
                message: failureText(error),
              }),
          })
        );
    })
  );
}

const dateTime = new Intl.DateTimeFormat(dateLocale, {
  dateStyle: "medium",
  timeStyle: "short",
});

const at = (value: string | null | undefined) =>
  value ? dateTime.format(new Date(value)) : "";

/** A saved time as a `DateTimeField` value, in this browser's time zone. */
function localInput(value: string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  const pad = (n: number) => String(n).padStart(2, "0");

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

type State = AutoReplyState;

function statusChip<M>(h: Html.H<M>, state: State) {
  const { settings } = state;

  switch (state.status) {
    case "scheduled": {
      return Chip(h, `Starts ${at(settings?.startsAt)}`, "blue");
    }

    case "active": {
      return Chip(
        h,
        settings?.endsAt ? `On until ${at(settings.endsAt)}` : "On",
        "ok"
      );
    }

    case "ended": {
      return Chip(h, `Ended ${at(settings?.endsAt)}`);
    }

    default: {
      return Chip(h, "Off");
    }
  }
}

const messageHtml = (mailboxId: string, html: string | undefined) =>
  storedImagesHtml(html ?? "", mailboxId, (contentId) =>
    autoReplyImageUrl(mailboxId, contentId)
  );

function openDraft(state: State | null) {
  const settings = state?.settings ?? null;

  return {
    openedEnabled: settings?.enabled ?? false,
    enabled: settings?.enabled ?? false,
    startsAt: localInput(settings?.startsAt),
    endsAt: localInput(settings?.endsAt),
    interval: String(settings?.replyIntervalDays ?? 4),
    inside: {
      enabled: settings?.inside.enabled ?? true,
      subject: settings?.inside.subject ?? "",
      html: null,
      imageProblem: null,
    },
    outside: {
      enabled: settings?.outside.enabled ?? true,
      subject: settings?.outside.subject ?? "",
      html: null,
      imageProblem: null,
    },
    audience: settings?.outside.audience ?? "everyone",
  };
}

const AutoReplyCardProps = Schema.Struct({
  mailboxId: Schema.String,
  address: Schema.String,
  /** The card's title: the address in Settings, "Auto-reply" on an address. */
  title: Schema.String,
  /** The page's open dialog (`?dialog=`): this card's is `auto-reply:<mailbox id>`. */
  dialog: Schema.NullOr(Schema.String),
});

/** This card's dialog in the URL: Back closes it, a link opens it. */
const dialogKey = (props: { readonly mailboxId: string }) =>
  `auto-reply:${props.mailboxId}`;

const AutoReplyCardModel = Schema.Struct({
  /** What was changed in the open dialog; null: as saved. */
  editing: Schema.NullOr(Draft),
  /**
   * The draft being saved, null when no save is on its way (so "saving" is
   * this, and can't disagree with it). An edit made meanwhile keeps the
   * dialog open.
   */
  submitted: Schema.NullOr(Draft),
  /** The interval was left wrong when saving: say so under it. */
  showInvalid: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

/** A save is on its way (`submitted` holds what it sends). */
const isSaving = (model: { readonly submitted: unknown }) =>
  model.submitted !== null;

type Model = typeof AutoReplyCardModel.Type;

/** The open dialog's draft: what was changed, else the auto-reply as saved. */
const draftOf = (
  model: Model,
  state: AsyncResult.AsyncResult<State, unknown>
) => model.editing ?? openDraft(Option.getOrNull(AsyncResult.value(state)));

const editDraft = (
  model: Model,
  state: AsyncResult.AsyncResult<State, unknown>,
  change: (draft: Draft) => Draft
) => ({ editing: change(draftOf(model, state)), error: null });

export const AutoReplyCardNoDeps = Html.component({
  name: "AutoReplyCard",
  props: AutoReplyCardProps,
  model: AutoReplyCardModel,
  message: AutoReplyCardMessage,
  queries: {
    state: {
      query: GetAutoReply,
      args: ({ props }) => ({ params: { id: props.mailboxId } }),
    },
  },
  restore: (model) => ({
    ...model,
    editing: null,
    submitted: null,
  }),
}).make({
  init: () => ({
    editing: null,
    submitted: null,
    showInvalid: false,
    error: null,
  }),
  update: {
    ClickedEdit: ($) =>
      $.evolve({ editing: null, showInvalid: false, error: null }).run(
        StepDialog.make({ dialog: dialogKey($.props) })
      ),
    RequestedCloseEditDialog: ($) =>
      isSaving($.model)
        ? $.model
        : $.evolve({ editing: null }).run(StepDialog.make({ dialog: null })),
    ToggledAutoReply: ($, { checked }) =>
      $.evolve(
        editDraft($.model, $.queries.state, (draft) => ({
          ...draft,
          enabled: checked,
        }))
      ),
    UpdatedStart: ($, { value }) =>
      $.evolve(
        editDraft($.model, $.queries.state, (draft) => ({
          ...draft,
          startsAt: value,
        }))
      ),
    UpdatedEnd: ($, { value }) =>
      $.evolve(
        editDraft($.model, $.queries.state, (draft) => ({
          ...draft,
          endsAt: value,
        }))
      ),
    UpdatedInterval: ($, { value }) =>
      $.evolve(
        editDraft($.model, $.queries.state, (draft) => ({
          ...draft,
          interval: value,
        }))
      ),
    ToggledMessage: ($, { who, checked }) =>
      $.evolve(
        editDraft($.model, $.queries.state, (draft) => ({
          ...draft,
          [who]: { ...draft[who], enabled: checked },
        }))
      ),
    UpdatedSubject: ($, { who, value }) =>
      $.evolve(
        editDraft($.model, $.queries.state, (draft) => ({
          ...draft,
          [who]: { ...draft[who], subject: value },
        }))
      ),
    ChangedMessage: ($, { who, html, problem }) =>
      $.evolve(
        editDraft($.model, $.queries.state, (draft) => ({
          ...draft,
          [who]: { ...draft[who], html, imageProblem: problem },
        }))
      ),
    PickedAudience: ($, { audience }) =>
      $.evolve(
        editDraft($.model, $.queries.state, (draft) => ({ ...draft, audience }))
      ),
    SubmittedAutoReply: ($) => {
      const draft = draftOf($.model, $.queries.state);

      if (isSaving($.model)) return $.model;

      if (intervalDays(draft.interval) === null) {
        return $.evolve({ showInvalid: true });
      }

      // The editors have reported their last edits: they do on blur and before Mod-Enter.
      const problem = draft.inside.imageProblem ?? draft.outside.imageProblem;

      if (problem) return $.evolve({ error: problem });

      // The last answer, also kept by a refresh that failed: an unedited
      // message is sent as it was saved, not empty.
      const state = Option.getOrNull(AsyncResult.value($.queries.state));

      const { mailboxId } = $.props;

      return $.evolve({ error: null, submitted: draft }).run(
        SaveAutoReplyText.make({
          mailboxId,
          draft,
          insideHtml:
            draft.inside.html ??
            messageHtml(mailboxId, state?.settings?.inside.html),
          outsideHtml:
            draft.outside.html ??
            messageHtml(mailboxId, state?.settings?.outside.html),
        })
      );
    },
    SucceededSaveAutoReply: ($) => {
      // Changed while it saved: stays open, to be saved again.
      const changed =
        $.model.editing !== null &&
        $.model.submitted !== null &&
        JSON.stringify($.model.editing) !== JSON.stringify($.model.submitted);

      const saved = $.evolve({
        submitted: null,
        editing: changed ? $.model.editing : null,
      }).send(
        ToastProvider,
        addToast(`auto-reply-${$.props.mailboxId}`, "Auto-reply saved")
      );

      return changed ? saved : saved.run(StepDialog.make({ dialog: null }));
    },
    FailedSaveAutoReply: ($, { message }) =>
      $.evolve({ submitted: null, error: message }),
  },
  view: (h, model) => {
    const { props } = h;
    const result = h.queries.state;

    return h.section
      .class("card3 mail-card")
      .attr("aria-label", `Auto-reply for ${props.address}`)
      .children(
        CardHeader(h, {
          icon: Icon(h, Plane),
          title: props.title,
          // The last answer, also kept by a refresh that failed.
          action: Option.match(AsyncResult.value(result), {
            onNone: () => null,
            onSome: (value) =>
              h.span
                .class("row-trail")
                .children(
                  statusChip(h, value),
                  h.button
                    .class("link")
                    .attr("type", "button")
                    .attr(
                      "aria-label",
                      `Edit the auto-reply for ${props.address}`
                    )
                    .on("click", AutoReplyCardMessage.ClickedEdit())
                    .children("Edit")
                ),
          }),
        }),
        AsyncResult.match(result, {
          onInitial: () => LoadingRows(h, 1),
          // A refresh that failed keeps what it showed, and an open editor.
          onFailure: (failure) =>
            Option.match(AsyncResult.value(failure), {
              onNone: () =>
                AutoReplyFailed(h, {
                  key: "failed",
                  props: { what: `the auto-reply for ${props.address}` },
                }),
              onSome: (value) => summary(h, value),
            }),
          onSuccess: ({ value }) => summary(h, value),
        }),
        Option.match(AsyncResult.value(result), {
          onNone: () => null,
          onSome: (value) => editDialog(h, model, props, value),
        })
      );
  },
});

/** The saved auto-reply in facts: when, and what each side gets. */
function summary(h: Html.H<Msg>, state: State) {
  const { settings } = state;

  if (settings === null) {
    return h.p
      .class("card-empty")
      .children("No automatic replies are set up for this address.");
  }

  const message = (
    who: "inside" | "outside",
    saved: { readonly enabled: boolean; readonly subject: string | null }
  ) =>
    saved.enabled
      ? (saved.subject ?? "Auto: <original subject>") +
        (who === "outside" && settings.outside.audience === "knownSenders"
          ? ", only to people this mailbox has written to"
          : "")
      : "Not sent";

  return Facts(h, [
    {
      label: "Start",
      value: settings.startsAt ? at(settings.startsAt) : "When turned on",
      half: true,
    },
    {
      label: "End",
      value: settings.endsAt ? at(settings.endsAt) : "Until turned off",
      half: true,
    },
    {
      label: "People in this workspace",
      value: message("inside", settings.inside),
    },
    {
      label: "People outside the workspace",
      value: message("outside", settings.outside),
    },
    {
      label: "Replies to the same sender",
      value:
        settings.replyIntervalDays === 1
          ? "At most one a day"
          : `At most one every ${settings.replyIntervalDays} days`,
    },
  ]);
}

function messageFields(
  h: Html.H<Msg>,
  options: {
    readonly who: Who;
    readonly title: string;
    readonly description: string;
    readonly draft: Draft;
    readonly initialHtml: string;
    readonly extra?: View.Content<Msg, HostShared>;
  }
) {
  const { who, draft } = options;
  const message = draft[who];

  return h.fieldset.class("reply-message").children(
    SwitchRow(h, {
      id: `auto-reply-${who}`,
      label: options.title,
      detail: options.description,
      checked: message.enabled,
      onToggle: (checked) =>
        AutoReplyCardMessage.ToggledMessage({ who, checked }),
    }),
    message.enabled &&
      h.div.class("reply-message-body").children(
        options.extra ?? null,
        TextField(h, {
          key: `${who}-subject`,
          label: "Subject",
          value: message.subject,
          placeholder: "Auto: <original subject>",
          onUpdate: (value) =>
            AutoReplyCardMessage.UpdatedSubject({ who, value }),
        }),
        RichBody(h, {
          key: `${who}-body`,
          props: {
            initialHtml: options.initialHtml,
            label: `Message to ${options.title.toLowerCase()}`,
            placeholder:
              "Thanks for your message. I'm away until Monday and will reply when I'm back.",
            // Editable while it saves: an edit made then stays to be saved.
            readonly: false,
            toolbar: true,
          },
          onEmit: {
            Changed: ({ html, problem }) =>
              AutoReplyCardMessage.ChangedMessage({ who, html, problem }),
            RequestedSave: () => AutoReplyCardMessage.SubmittedAutoReply(),
          },
        })
      )
  );
}

function audienceField(h: Html.H<Msg>, draft: Draft) {
  const choices = [
    { value: "everyone", label: "Everyone" },
    { value: "knownSenders", label: "Only people this mailbox has written to" },
  ] as const;

  return h.div.class("f").children(
    h.span.class("l").children("Who gets it"),
    RadioGroup(h, {
      key: "audience",
      props: {
        value: draft.audience,
        items: choices.map(({ value }) => ({ value })),
      },
      onEmit: {
        Picked: ({ value }) =>
          AutoReplyCardMessage.PickedAudience({
            audience: value === "knownSenders" ? "knownSenders" : "everyone",
          }),
      },
      view: (group) =>
        group
          .root(
            h.div.class("picks").attrs({
              "aria-label": "Who outside the workspace gets it",
            })
          )
          .children(
            choices.map((choice) =>
              group
                .radio({
                  element: h.button
                    .key(choice.value)
                    .class("pk", draft.audience === choice.value && "on"),
                  value: choice.value,
                })
                .children(choice.label)
            )
          ),
    })
  );
}

function dateField(
  h: Html.H<Msg>,
  options: {
    readonly id: string;
    readonly label: string;
    readonly value: string;
    readonly placeholder: string;
    readonly help: string;
    readonly onUpdate: (value: string) => Msg;
  }
) {
  return h.div.class("f").children(
    h.label.class("l").attr("for", options.id).children(options.label),
    DateTimeField(h, {
      key: options.id,
      id: options.id,
      label: options.label,
      value: options.value,
      placeholder: options.placeholder,
      describedBy: `${options.id}-help`,
      onChange: options.onUpdate,
    }),
    h.span.class("help").id(`${options.id}-help`).children(options.help)
  );
}

function editDialog(
  h: Html.H<Msg>,
  model: Model,
  props: typeof AutoReplyCardProps.Type,
  state: State
) {
  const open = props.dialog === dialogKey(props);
  const draft = model.editing ?? openDraft(state);
  const id = `auto-reply-${props.mailboxId}`;

  const intervalWrong =
    model.showInvalid && intervalDays(draft.interval) === null;

  return FormDialog(h, {
    key: "edit-auto-reply",
    open,
    title: "Auto-reply",
    detail:
      "Mailing lists, bounces, other auto-responders, Spam and Trash are never answered.",
    submit: isSaving(model) ? "Saving…" : "Save auto-reply",
    busy: isSaving(model),
    unsaved: JSON.stringify(draft) !== JSON.stringify(openDraft(state)),
    error: model.error,
    onSubmit: AutoReplyCardMessage.SubmittedAutoReply(),
    onCancel: AutoReplyCardMessage.RequestedCloseEditDialog(),
    fields: open
      ? h.div.class("rich-fields").children(
          SwitchRow(h, {
            id: `${id}-on`,
            label: `Send automatic replies from ${props.address}`,
            checked: draft.enabled,
            onToggle: (checked) =>
              AutoReplyCardMessage.ToggledAutoReply({ checked }),
          }),
          h.div.class("f-dates").children(
            dateField(h, {
              id: `${id}-start`,
              label: "Start",
              value: draft.startsAt,
              placeholder: "Now",
              help: "Leave empty to start now.",
              onUpdate: (value) => AutoReplyCardMessage.UpdatedStart({ value }),
            }),
            dateField(h, {
              id: `${id}-end`,
              label: "End",
              value: draft.endsAt,
              placeholder: "Until turned off",
              help: "Leave empty to keep it on until turned off.",
              onUpdate: (value) => AutoReplyCardMessage.UpdatedEnd({ value }),
            })
          ),
          messageFields(h, {
            who: "inside",
            title: "People in this workspace",
            description: "Senders at the workspace's own mail domains.",
            draft,
            initialHtml: messageHtml(
              props.mailboxId,
              state.settings?.inside.html
            ),
          }),
          messageFields(h, {
            who: "outside",
            title: "People outside the workspace",
            description: "Everyone else who writes to this address.",
            draft,
            initialHtml: messageHtml(
              props.mailboxId,
              state.settings?.outside.html
            ),
            extra: audienceField(h, draft),
          }),
          TextField(h, {
            key: "interval",
            label: "The same sender gets at most one reply every",
            type: "number",
            value: draft.interval,
            suffix: "days",
            error: intervalWrong ? intervalMessage : null,
            onUpdate: (value) =>
              AutoReplyCardMessage.UpdatedInterval({ value }),
          })
        )
      : h.div,
  });
}

export const AutoReplyCard = AutoReplyCardNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetAutoReply.layer, SaveAutoReplyText.layer).pipe(
      Layer.provide(MailClient.layer),
      Layer.merge(StepDialog.layer)
    )
  )
);
