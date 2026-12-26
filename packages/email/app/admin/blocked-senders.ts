import {
  addToast,
  EmptyState,
  FormDialog,
  Group,
  Icon,
  keepLoaded,
  LoadFailed,
  LoadingRows,
  PageHeader,
  RefetchQuery,
  Row,
  StepDialog,
  TextField,
} from "@open-workspace/core/ui";
import { dateLocale } from "@open-workspace/core/ui/date-locale";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Building2, ShieldBan } from "lucide";

import { normalizeBlockPattern } from "../../shared/mail-feedback.ts";
import { MailClient } from "../mail/api.ts";
import {
  BlockSender,
  failureText,
  GetBlockedSenders,
  UnblockSender,
} from "../settings/queries.ts";

import "../styles/mail-settings.css";

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

const dateFormat = new Intl.DateTimeFormat(dateLocale, { dateStyle: "medium" });

export const BlockedSendersMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
  ClickedBlock: {},
  RequestedCloseBlockDialog: {},
  UpdatedPattern: { value: Schema.String },
  ToggledMoveExisting: { checked: Schema.Boolean },
  SubmittedBlockForm: {},
  SucceededBlockSender: {
    pattern: Schema.String,
    detail: Schema.NullOr(Schema.String),
    warning: Schema.NullOr(Schema.String),
  },
  FailedBlockSender: { message: Schema.String },
  ClickedUnblock: { pattern: Schema.String },
  SucceededUnblockSender: { pattern: Schema.String },
  FailedUnblockSender: { message: Schema.String },
});

type Msg = typeof BlockedSendersMessage.Type;

/** Asks for the list again after it failed to load. */
const RetryBlockedSenders = RefetchQuery(
  "mail-admin/RetryBlockedSenders",
  GetBlockedSenders
);

const patternHelp =
  "Enter an address like name@example.com or a domain like example.com";

const BlockForm = Validation.make({
  pattern: {
    required: patternHelp,
    rules: [[(value) => normalizeBlockPattern(value) !== null, patternHelp]],
  },
});

const BlockedSendersModel = Schema.Struct({
  form: BlockForm.State,
  moveExisting: Schema.Boolean,
  submitting: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

/** `?dialog=` for "Block a sender". */
const BLOCK_DIALOG = "block";

const closeDialog = StepDialog.make({ dialog: null }).pipe(Command.asNoop);

/** Administration → Blocked senders: addresses and domains blocked for every mailbox. */
export const BlockedSendersNoDeps = Html.component({
  name: "BlockedSenders",
  props: Schema.Struct({
    /** The page's open dialog: the URL's `?dialog=`, so Back closes it. */
    dialog: Schema.NullOr(Schema.String),
  }),
  model: BlockedSendersModel,
  message: BlockedSendersMessage,
  queries: { list: { query: GetBlockedSenders, args: () => ({}) } },
  restore: (model) => ({ ...model, submitting: false }),
}).make({
  init: () => ({
    form: BlockForm.init({ pattern: "" }),
    moveExisting: true,
    submitting: false,
    error: null,
  }),
  update: {
    ClickedRetry: ($) => $.run(RetryBlockedSenders.make()),
    ClickedBlock: ($) =>
      $.evolve({
        form: BlockForm.init({ pattern: "" }),
        moveExisting: true,
        error: null,
      }).run(StepDialog.make({ dialog: BLOCK_DIALOG }).pipe(Command.asNoop)),
    RequestedCloseBlockDialog: ($) =>
      $.model.submitting ? $.model : $.run(closeDialog),
    UpdatedPattern: ($, { value }) =>
      $.evolve({ form: BlockForm.change("pattern", value), error: null }),
    ToggledMoveExisting: ($, { checked }) =>
      $.evolve({ moveExisting: checked }),
    SubmittedBlockForm: ($) => {
      if ($.model.submitting) return $.model;
      const form = BlockForm.submit($.model.form);
      const pattern = normalizeBlockPattern(form.values.pattern);

      if (pattern === null) return $.evolve({ form });

      return $.evolve({ form, submitting: true, error: null }).run(
        BlockSender.make({
          payload: { pattern, moveExisting: $.model.moveExisting },
        }).pipe(
          Command.match({
            onSuccess: ({ pattern: blocked, moved }) =>
              BlockedSendersMessage.SucceededBlockSender({
                pattern: blocked,
                detail: moved?.conversations
                  ? `${plural(moved.conversations, "conversation", "conversations")} moved to Spam in ${plural(moved.mailboxes, "mailbox", "mailboxes")}.`
                  : null,
                warning: moved?.failedMailboxes
                  ? `Existing mail could not be moved in ${plural(moved.failedMailboxes, "mailbox", "mailboxes")}.`
                  : null,
              }),
            onFailure: (error) =>
              BlockedSendersMessage.FailedBlockSender({
                message: failureText(error),
              }),
          })
        )
      );
    },
    SucceededBlockSender: ($, { pattern, detail, warning }) => {
      const next = $.evolve({ submitting: false })
        .run(closeDialog)
        .send(
          ToastProvider,
          addToast(
            "blocked",
            `${pattern} is blocked for everyone`,
            "success",
            detail ?? undefined
          )
        );

      return warning === null
        ? next
        : next.send(
            ToastProvider,
            addToast("blocked-warning", warning, "warning")
          );
    },
    FailedBlockSender: ($, { message }) =>
      $.evolve({ submitting: false, error: message }),
    ClickedUnblock: ($, { pattern }) =>
      $.run(
        UnblockSender.make({ query: { pattern } }).pipe(
          Command.match({
            onSuccess: () =>
              BlockedSendersMessage.SucceededUnblockSender({ pattern }),
            onFailure: (error) =>
              BlockedSendersMessage.FailedUnblockSender({
                message: failureText(error),
              }),
          })
        )
      ),
    SucceededUnblockSender: ($, { pattern }) =>
      $.send(
        ToastProvider,
        addToast("unblocked", `${pattern} unblocked`, "success")
      ),
    FailedUnblockSender: ($, { message }) =>
      $.send(ToastProvider, addToast("unblocked", message, "error")),
  },
  view: (h, model) => {
    const blockButton = h.button
      .class("btn btn-primary btn-sm")
      .attr("type", "button")
      .on("click", BlockedSendersMessage.ClickedBlock())
      .children(Icon(h, ShieldBan), "Block a sender");

    return h.div.class("section-body mail-settings").children(
      h.div
        .class("ph-row")
        .children(
          PageHeader(
            h,
            "Blocked senders",
            "Mail from these senders goes to Spam in every mailbox. Senders are not notified."
          ),
          blockButton
        ),
      AsyncResult.match(keepLoaded(h.queries.list), {
        onInitial: () => LoadingRows(h, 2),
        onFailure: () =>
          LoadFailed(
            h,
            "the blocked senders",
            undefined,
            BlockedSendersMessage.ClickedRetry()
          ),
        onSuccess: ({ value }) =>
          value.blockedSenders.length === 0
            ? EmptyState(h, {
                icon: ShieldBan,
                title: "No senders are blocked for everyone",
                detail:
                  "Block an address or a whole domain, and its mail goes to Spam in every mailbox.",
              })
            : Group(h)
                .attrs({
                  role: "list",
                  "aria-label": "Senders blocked for everyone",
                })
                .children(
                  value.blockedSenders.map((item) =>
                    Row(h, {
                      key: item.pattern,
                      lead: h.span
                        .class("ic2")
                        .children(
                          Icon(
                            h,
                            item.scope === "domain" ? Building2 : ShieldBan
                          )
                        ),
                      title: item.pattern,
                      detail: `${item.scope === "domain" ? "Whole domain" : "Address"}, blocked ${dateFormat.format(new Date(item.createdAt))}${item.createdByName ? ` by ${item.createdByName}` : ""}`,
                      trail: h.button
                        .class("btn btn-quiet btn-sm")
                        .attr("type", "button")
                        .attr("aria-label", `Unblock ${item.pattern}`)
                        .disabled(h.isRunning(UnblockSender))
                        .on(
                          "click",
                          BlockedSendersMessage.ClickedUnblock({
                            pattern: item.pattern,
                          })
                        )
                        .children("Unblock"),
                    }).attr("role", "listitem")
                  )
                ),
      }),
      blockDialog(h, model, h.props.dialog === BLOCK_DIALOG)
    );
  },
});

function blockDialog(
  h: Html.H<Msg>,
  model: typeof BlockedSendersModel.Type,
  open: boolean
) {
  return FormDialog(h, {
    key: "block",
    open,
    title: "Block a sender for everyone",
    detail:
      "Their mail goes to Spam in every mailbox of the workspace. They aren't told.",
    submit: model.submitting ? "Blocking…" : "Block",
    danger: true,
    busy: model.submitting,
    error: model.error,
    onSubmit: BlockedSendersMessage.SubmittedBlockForm(),
    onCancel: BlockedSendersMessage.RequestedCloseBlockDialog(),
    fields: h.div.class("rich-fields").children(
      TextField(h, {
        key: "pattern",
        label: "Address or domain",
        value: model.form.values.pattern,
        field: BlockForm.validate(model.form).fields.pattern,
        placeholder: "name@example.com or example.com",
        inputmode: "email",
        verbatim: true,
        onUpdate: (value) => BlockedSendersMessage.UpdatedPattern({ value }),
      }),
      h.label.class("check-row").children(
        h.input
          .attrs({ type: "checkbox" })
          .checked(model.moveExisting)
          .on("change", ({ checked }) =>
            BlockedSendersMessage.ToggledMoveExisting({ checked })
          ),
        h.span
          .class("grow")
          .children(h.b("Also move mail already delivered from it to Spam"))
      )
    ),
  });
}

export const BlockedSenders = BlockedSendersNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetBlockedSenders.layer,
      BlockSender.layer,
      UnblockSender.layer
    ).pipe(Layer.provide(MailClient.layer), Layer.merge(StepDialog.layer))
  )
);
