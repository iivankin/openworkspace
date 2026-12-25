/**
 * A signature, read first and edited in a dialog: the person's own (Settings
 * → Signature, `mailboxId` null) or a shared inbox's (its address under
 * Administration → Teams). The text is shown by the editor itself, read
 * only, so it looks as it will once sent.
 */
import {
  addToast,
  Chip,
  EmptyState,
  FormDialog,
  Icon,
  FailedLoad,
  LoadingRows,
  StepDialog,
} from "@open-workspace/core/ui";
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { PenLine } from "lucide";

import { MailTag, MailClient } from "../mail/api.ts";
import { CardHeader, contentKey, SwitchRow } from "./fields.ts";
import {
  failureText,
  GetSignature,
  GetTeamSignature,
  SignatureTag,
} from "./queries.ts";
import { RichBody } from "./rich-body.ts";
import {
  richContentValue,
  signatureImageUrl,
  storedImagesHtml,
} from "./rich-content.ts";

import "../styles/mail-settings.css";

const SignatureFailed = FailedLoad("mail/SignatureFailed", GetSignature);

const TeamSignatureFailed = FailedLoad(
  "mail/TeamSignatureFailed",
  GetTeamSignature
);

export const SignatureCardMessage = UiSchema.TaggedEnum({
  ClickedEdit: {},
  RequestedCloseEditDialog: {},
  ChangedSignature: {
    html: Schema.String,
    problem: Schema.NullOr(Schema.String),
  },
  ToggledNewMessages: { checked: Schema.Boolean },
  ToggledReplies: { checked: Schema.Boolean },
  SubmittedSignature: {},
  SucceededSaveSignature: {},
  FailedSaveSignature: { message: Schema.String },
});

type Msg = typeof SignatureCardMessage.Type;

/**
 * Saves the editor's HTML as a signature: the sent HTML, its text and the
 * stored images it keeps. To a shared inbox when `mailboxId` is set.
 */
export class SaveSignatureText extends Command.Service<SaveSignatureText>()(
  "mail-settings/SaveSignatureText",
  {
    args: {
      mailboxId: Schema.NullOr(Schema.String),
      ownerId: Schema.String,
      editorHtml: Schema.String,
      useOnNew: Schema.Boolean,
      useOnReply: Schema.Boolean,
    },
    success: SignatureCardMessage,
    invalidates: () => [SignatureTag, MailTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;

      return (args) =>
        Effect.gen(function* () {
          const payload = {
            ...richContentValue(args.editorHtml, args.ownerId),
            useOnNew: args.useOnNew,
            useOnReply: args.useOnReply,
          };

          return yield* args.mailboxId === null
            ? client.mailSettings.saveSignature({ payload })
            : client.mailAdmin.saveTeamSignature({
                params: { mailboxId: args.mailboxId },
                payload,
              });
        }).pipe(
          Effect.match({
            onSuccess: () => SignatureCardMessage.SucceededSaveSignature(),
            onFailure: (error) =>
              SignatureCardMessage.FailedSaveSignature({
                message: failureText(error),
              }),
          })
        );
    })
  );
}

const Draft = Schema.Struct({
  /** The editor's HTML; null until it reports an edit. */
  html: Schema.NullOr(Schema.String),
  useOnNew: Schema.Boolean,
  useOnReply: Schema.Boolean,
  /** Why its images keep it from being saved yet (one uploading or failed). */
  imageProblem: Schema.NullOr(Schema.String),
});

const sameDraft = (a: typeof Draft.Type, b: typeof Draft.Type) =>
  a.html === b.html &&
  a.useOnNew === b.useOnNew &&
  a.useOnReply === b.useOnReply;

type Saved = {
  readonly ownerId: string;
  readonly html: string;
  readonly useOnNew: boolean;
  readonly useOnReply: boolean;
} | null;

/** Where the signature goes, in words. */
function usedOn(saved: NonNullable<Saved>) {
  if (saved.useOnNew && saved.useOnReply) {
    return "Added to new messages, replies and forwards.";
  }

  if (saved.useOnNew) return "Added to new messages only.";

  if (saved.useOnReply) return "Added to replies and forwards only.";

  return "Saved, but added to no message: turn on new messages or replies.";
}

const SignatureCardProps = Schema.Struct({
  /** A shared inbox's id, or null for the signed-in person's own signature. */
  mailboxId: Schema.NullOr(Schema.String),
  /** "Signature for support@acme.com". */
  label: Schema.String,
  /** What the empty editor suggests. */
  placeholder: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  /** The page's open dialog (`?dialog=`): this card's is `signature:<mailbox id or "me">`. */
  dialog: Schema.NullOr(Schema.String),
});

type Props = typeof SignatureCardProps.Type;

/** This card's dialog in the URL: Back closes it, a link opens it. */
const dialogKey = (props: Props) => `signature:${props.mailboxId ?? "me"}`;

const SignatureCardModel = Schema.Struct({
  /** What was changed in the open dialog; null: as saved. */
  editing: Schema.NullOr(Draft),
  /**
   * The draft being saved, null when no save is on its way (so "saving" is
   * this, and can't disagree with it). An edit made meanwhile keeps the
   * dialog open.
   */
  submitted: Schema.NullOr(Draft),
  error: Schema.NullOr(Schema.String),
});

/** A save is on its way (`submitted` holds what it sends). */
const isSaving = (model: { readonly submitted: unknown }) =>
  model.submitted !== null;

export const SignatureCardNoDeps = Html.component({
  name: "SignatureCard",
  props: SignatureCardProps,
  model: SignatureCardModel,
  message: SignatureCardMessage,
  queries: {
    own: {
      query: GetSignature,
      args: ({ props }) => (props.mailboxId === null ? {} : undefined),
    },
    team: {
      query: GetTeamSignature,
      args: ({ props }) =>
        props.mailboxId === null
          ? undefined
          : { params: { mailboxId: props.mailboxId } },
    },
  },
  restore: (model) => ({
    ...model,
    editing: null,
    submitted: null,
  }),
}).make({
  init: () => ({ editing: null, submitted: null, error: null }),
  update: {
    ClickedEdit: ($) =>
      $.evolve({ editing: null, error: null }).run(
        StepDialog.make({ dialog: dialogKey($.props) })
      ),
    RequestedCloseEditDialog: ($) =>
      isSaving($.model)
        ? $.model
        : $.evolve({ editing: null }).run(StepDialog.make({ dialog: null })),
    ChangedSignature: ($, { html, problem }) =>
      $.evolve({
        editing: {
          ...draftOf($.model, savedOf($.queries)),
          html,
          imageProblem: problem,
        },
        error: null,
      }),
    ToggledNewMessages: ($, { checked }) =>
      $.evolve({
        editing: { ...draftOf($.model, savedOf($.queries)), useOnNew: checked },
      }),
    ToggledReplies: ($, { checked }) =>
      $.evolve({
        editing: {
          ...draftOf($.model, savedOf($.queries)),
          useOnReply: checked,
        },
      }),
    // The editor has reported its last edit: it does on blur and before Mod-Enter.
    SubmittedSignature: ($) => {
      const editing = draftOf($.model, savedOf($.queries));

      if (isSaving($.model)) return $.model;

      if (editing.imageProblem) {
        return $.evolve({ error: editing.imageProblem });
      }

      const saved = savedOf($.queries);

      return $.evolve({ error: null, submitted: editing }).run(
        SaveSignatureText.make({
          mailboxId: $.props.mailboxId,
          ownerId: saved?.ownerId ?? "",
          editorHtml: editing.html ?? initialHtml(saved),
          useOnNew: editing.useOnNew,
          useOnReply: editing.useOnReply,
        })
      );
    },
    SucceededSaveSignature: ($) => {
      // Changed while it saved: stays open, to be saved again.
      const changed =
        $.model.editing !== null &&
        $.model.submitted !== null &&
        !sameDraft($.model.editing, $.model.submitted);

      const saved = $.evolve({
        submitted: null,
        editing: changed ? $.model.editing : null,
      }).send(ToastProvider, addToast("signature", "Signature saved"));

      return changed ? saved : saved.run(StepDialog.make({ dialog: null }));
    },
    FailedSaveSignature: ($, { message }) =>
      $.evolve({ submitted: null, error: message }),
  },
  view: (h, model) => {
    const { props } = h;
    const result = props.mailboxId === null ? h.queries.own : h.queries.team;
    const last = AsyncResult.value(result);

    return h.section.class("card3 mail-card").children(
      CardHeader(h, {
        icon: Icon(h, PenLine),
        title: props.title,
        detail: props.detail,
        action:
          Option.isSome(last) &&
          last.value.signature !== null &&
          h.button
            .class("link")
            .attr("type", "button")
            .attr("aria-label", `Edit ${props.title.toLowerCase()}`)
            .on("click", SignatureCardMessage.ClickedEdit())
            .children("Edit"),
      }),
      AsyncResult.match(result, {
        onInitial: () => LoadingRows(h, 1),
        // A refresh that failed keeps what it showed, and an open editor.
        onFailure: () =>
          Option.match(last, {
            onNone: () =>
              (h.props.mailboxId === null
                ? SignatureFailed
                : TeamSignatureFailed)(h, {
                key: "failed",
                props: { what: "the signature" },
              }),
            onSome: ({ signature }) => shown(signature),
          }),
        onSuccess: ({ value }) => shown(value.signature),
      }),
      // Opens once the signature has loaded: the editor starts from it.
      Option.isSome(last) &&
        editDialog(
          h,
          model,
          props,
          props.dialog === dialogKey(props),
          last.value.signature
        )
    );

    function shown(saved: Saved) {
      if (saved === null) {
        return h.div.class("card-body").children(
          EmptyState(h, {
            title: "No signature yet",
            detail:
              props.mailboxId === null
                ? "Messages you send from your own mailboxes go out without one."
                : "Messages sent from here go out without one.",
            action: h.button
              .class("btn btn-quiet")
              .attr("type", "button")
              .on("click", SignatureCardMessage.ClickedEdit())
              .children("Add a signature"),
          })
        );
      }

      const html = initialHtml(saved);

      return h.div.class("card-body").children(
        h.div.class("rich-preview").children(
          RichBody(h, {
            key: contentKey(html),
            props: {
              initialHtml: html,
              label: props.label,
              placeholder: "",
              readonly: true,
              toolbar: false,
            },
          })
        ),
        h.p
          .class("card-line")
          .children(
            usedOn(saved),
            !saved.useOnNew && !saved.useOnReply && " ",
            !saved.useOnNew && !saved.useOnReply && Chip(h, "Not used", "warn")
          )
      );
    }
  },
});

function savedOf(queries: {
  readonly own: AsyncResult.AsyncResult<{ readonly signature: Saved }, unknown>;
  readonly team: AsyncResult.AsyncResult<
    { readonly signature: Saved },
    unknown
  >;
}) {
  // The last answer, also kept by a refresh that failed (the dialog stays).
  const loaded = Option.orElse(AsyncResult.value(queries.own), () =>
    AsyncResult.value(queries.team)
  );

  return Option.match(loaded, {
    onNone: () => null,
    onSome: (value) => value.signature,
  });
}

/** The open dialog's draft: what was changed, else the signature as saved. */
function draftOf(
  model: Pick<typeof SignatureCardModel.Type, "editing">,
  saved: Saved
) {
  return (
    model.editing ?? {
      html: null,
      useOnNew: saved?.useOnNew ?? true,
      useOnReply: saved?.useOnReply ?? true,
      imageProblem: null,
    }
  );
}

function initialHtml(saved: Saved) {
  return saved === null
    ? ""
    : storedImagesHtml(saved.html, saved.ownerId, (contentId) =>
        signatureImageUrl(saved.ownerId, contentId)
      );
}

function editDialog(
  h: Html.H<Msg>,
  model: typeof SignatureCardModel.Type,
  props: typeof SignatureCardProps.Type,
  open: boolean,
  saved: Saved
) {
  const editing = draftOf(model, saved);

  return FormDialog(h, {
    key: "edit-signature",
    open,
    title:
      saved === null ? "Add a signature" : `Edit ${props.title.toLowerCase()}`,
    ...(props.detail !== "" && { detail: props.detail }),
    submit: isSaving(model) ? "Saving…" : "Save signature",
    busy: isSaving(model),
    unsaved: !sameDraft(editing, draftOf({ editing: null }, saved)),
    error: model.error,
    onSubmit: SignatureCardMessage.SubmittedSignature(),
    onCancel: SignatureCardMessage.RequestedCloseEditDialog(),
    fields: open
      ? h.div.class("rich-fields").children(
          RichBody(h, {
            key: "editor",
            props: {
              initialHtml: initialHtml(saved),
              label: props.label,
              placeholder: props.placeholder,
              readonly: isSaving(model),
              toolbar: true,
            },
            onEmit: {
              Changed: ({ html, problem }) =>
                SignatureCardMessage.ChangedSignature({ html, problem }),
              RequestedSave: () => SignatureCardMessage.SubmittedSignature(),
            },
          }),
          h.div.class("checks").children(
            SwitchRow(h, {
              id: "signature-new",
              label: "New messages",
              checked: editing.useOnNew,
              onToggle: (checked) =>
                SignatureCardMessage.ToggledNewMessages({ checked }),
            }),
            SwitchRow(h, {
              id: "signature-replies",
              label: "Replies and forwards",
              checked: editing.useOnReply,
              onToggle: (checked) =>
                SignatureCardMessage.ToggledReplies({ checked }),
            })
          )
        )
      : h.div,
  });
}

export const SignatureCard = SignatureCardNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetSignature.layer,
      GetTeamSignature.layer,
      SaveSignatureText.layer
    ).pipe(Layer.provide(MailClient.layer), Layer.merge(StepDialog.layer))
  )
);
