/** Folders & AI sorting → AI sorting. */
import { LoadFailed, RefetchQuery } from "@open-workspace/core/ui";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import type { MailboxAiSettings } from "../../../shared/api/groups/organize.ts";
import { failureText } from "../../settings/queries.ts";
import { GetAiSettings, SaveAiSettings } from "../organize-api.ts";
import { InlineNotice, Notice } from "./notice.ts";

export const AiTabMessage = UiSchema.TaggedEnum({
  UpdatedInstructions: { value: Schema.String },
  UpdatedThreshold: { value: Schema.String },
  SubmittedAiSettings: {},
  SucceededSaveAiSettings: {
    instructions: Schema.String,
    threshold: Schema.String,
  },
  FailedSaveAiSettings: { message: Schema.String },
  ClickedRetry: {},
});

const RetryAiSettings = RefetchQuery("mail/RetryAiSettings", GetAiSettings);

/** AI tab: whether the workspace runs AI sorting, the minimum confidence, the mailbox's own rules. */
export const AiTabNoDeps = Html.component({
  name: "AiTab",
  props: Schema.Struct({
    mailboxId: Schema.String,
    canOrganize: Schema.Boolean,
  }),
  model: Schema.Struct({
    /**
     * Fields edited here and not saved yet; null shows what is saved, so a
     * field left alone follows the saved one (changed elsewhere, too).
     */
    draft: Schema.Struct({
      instructions: Schema.NullOr(Schema.String),
      threshold: Schema.NullOr(Schema.String),
    }),
    saving: Schema.Boolean,
    notice: Notice,
    thresholdError: Schema.NullOr(Schema.String),
  }),
  message: AiTabMessage,
  queries: {
    settings: {
      query: GetAiSettings,
      args: ({ props }) => ({ params: { id: props.mailboxId } }),
    },
  },
  restore: (model) => ({ ...model, saving: false }),
}).make({
  init: () => ({
    draft: { instructions: null, threshold: null },
    saving: false,
    notice: null,
    thresholdError: null,
  }),
  update: {
    ClickedRetry: ($) => $.run(RetryAiSettings.make()),
    UpdatedInstructions: ($, { value }) =>
      $.evolve({
        draft: (draft) => ({ ...draft, instructions: value }),
        notice: null,
      }),
    UpdatedThreshold: ($, { value }) =>
      $.evolve({
        draft: (draft) => ({ ...draft, threshold: value }),
        notice: null,
        thresholdError: null,
      }),
    SubmittedAiSettings: ($) => {
      const saved = savedAi($.queries.settings);

      if (saved === null || $.model.saving) return $.model;

      const draft = shownAi(saved, $.model.draft);

      if (!changedAi(saved, draft)) return $.model;
      const threshold = Number(draft.threshold);

      if (!Number.isInteger(threshold) || threshold < 50 || threshold > 100) {
        return $.evolve({
          thresholdError: "Enter a whole number from 50 to 100",
        });
      }

      return $.evolve({ saving: true, notice: null }).run(
        SaveAiSettings.make({
          params: { id: $.props.mailboxId },
          payload: {
            instructions: draft.instructions,
            confidenceThreshold: threshold,
          },
        }).pipe(
          Command.match({
            onSuccess: () =>
              AiTabMessage.SucceededSaveAiSettings({
                instructions: draft.instructions,
                threshold: draft.threshold,
              }),
            onFailure: (error) =>
              AiTabMessage.FailedSaveAiSettings({
                message: failureText(error),
              }),
          })
        )
      );
    },
    SucceededSaveAiSettings: ($, saved) =>
      $.evolve({
        saving: false,
        // An edit made while it saved stays, to be saved next.
        draft: ({ instructions, threshold }) => ({
          instructions:
            instructions === saved.instructions ? null : instructions,
          threshold: threshold === saved.threshold ? null : threshold,
        }),
        notice: { text: "Mailbox AI rules updated", tone: "ok" },
      }),
    FailedSaveAiSettings: ($, { message }) =>
      $.evolve({ saving: false, notice: { text: message, tone: "error" } }),
  },
  view: (h, model) => {
    const loaded = (value: typeof MailboxAiSettings.Type) => {
      const { canOrganize, mailboxId } = h.props;

      const saved = aiFields(value);
      const shown = shownAi(saved, model.draft);
      const dirty = changedAi(saved, shown);

      return h.form
        .class("mx-tab-body")
        .attrs({ novalidate: "", "aria-label": "AI sorting" })
        .on("submit", AiTabMessage.SubmittedAiSettings())
        .children(
          !canOrganize &&
            h.p
              .class("help")
              .children(
                "Only people who manage teams change a shared inbox's AI sorting."
              ),
          h.div
            .class("mx-ai-status")
            .children(
              h.div.children(
                h.b("Processing status"),
                h.small(
                  "Set for the whole workspace in its configuration. Your settings are kept while it is off."
                )
              ),
              h.span
                .class("chip", value.globalEnabled ? "chip-ok" : "")
                .children(value.globalEnabled ? "Enabled" : "Off")
            ),
          h.div.class("f", model.thresholdError !== null && "bad").children(
            h.label
              .class("l")
              .attr("for", `ai-confidence-${mailboxId}`)
              .children("Minimum confidence"),
            h.span.class("suffix mx-ai-threshold").children(
              h.input
                .id(`ai-confidence-${mailboxId}`)
                .attrs({
                  type: "number",
                  min: "50",
                  max: "100",
                  step: "5",
                  inputmode: "numeric",
                  readonly: canOrganize ? undefined : "",
                })
                .value(shown.threshold)
                .on("input", ({ value: next }) =>
                  AiTabMessage.UpdatedThreshold({ value: next })
                ),
              h.em("%")
            ),
            model.thresholdError === null
              ? h.span
                  .class("help")
                  .children("Lower-confidence decisions stay in Inbox.")
              : h.span.class("err").children(model.thresholdError)
          ),
          h.div.class("f").children(
            h.label
              .class("l")
              .attr("for", `ai-instructions-${mailboxId}`)
              .children("Classification rules"),
            h.textarea
              .id(`ai-instructions-${mailboxId}`)
              .attrs({
                rows: "6",
                maxlength: "4000",
                readonly: canOrganize ? undefined : "",
                placeholder:
                  "For example: partnership requests go to Product. Treat newsletters as spam only when clearly unsolicited.",
              })
              .value(shown.instructions)
              .on("input", ({ value: next }) =>
                AiTabMessage.UpdatedInstructions({ value: next })
              ),
            h.span
              .class("help")
              .children(
                "Refer to custom folders by the names shown in navigation. If nothing matches, mail stays in Inbox."
              )
          ),
          InlineNotice(h, model.notice),
          canOrganize &&
            h.footer.class("mx-rule-actions").children(
              h.button
                .class("btn btn-primary")
                .attr("type", "submit")
                .disabled(model.saving || !dirty)
                .children(model.saving ? "Saving…" : "Save rules")
            )
        );
    };

    return AsyncResult.match(h.queries.settings, {
      onInitial: () =>
        h.div
          .class("mx-tab-body")
          .children(h.div.class("mx-skel"), h.div.class("mx-skel")),
      // A refresh that failed keeps the form, and what was typed in it.
      onFailure: (failure) =>
        Option.match(AsyncResult.value(failure), {
          onNone: () =>
            LoadFailed(h, "AI sorting", undefined, AiTabMessage.ClickedRetry()),
          onSome: ({ settings }) => loaded(settings),
        }),
      onSuccess: ({ value }) => loaded(value.settings),
    });
  },
});

type AiFields = { readonly instructions: string; readonly threshold: string };

const aiFields = (settings: {
  readonly configuration: {
    readonly instructions: string;
    readonly confidenceThreshold: number;
  };
}) => ({
  instructions: settings.configuration.instructions,
  threshold: String(settings.configuration.confidenceThreshold),
});

/** What is saved: the last answer, also kept by a refresh that failed (the form still shows). */
function savedAi(
  result: AsyncResult.AsyncResult<
    { readonly settings: Parameters<typeof aiFields>[0] },
    unknown
  >
) {
  return Option.match(AsyncResult.value(result), {
    onNone: () => null,
    onSome: ({ settings }) => aiFields(settings),
  });
}

/** The form: what is saved, with the fields edited here. */
const shownAi = (
  saved: AiFields,
  draft: { readonly [K in keyof AiFields]: string | null }
) => ({
  instructions: draft.instructions ?? saved.instructions,
  threshold: draft.threshold ?? saved.threshold,
});

const changedAi = (saved: AiFields, shown: AiFields) =>
  shown.instructions !== saved.instructions ||
  shown.threshold !== saved.threshold;

/* The dialog --------------------------------------------------------- */
