/** Folders & AI sorting → Blocked: the mailbox's blocked senders. */
import {
  Icon,
  keepLoaded,
  LoadFailed,
  RefetchQuery,
  verbatim,
} from "@open-workspace/core/ui";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Building2, ShieldBan } from "lucide";

import { normalizeBlockPattern } from "../../../shared/mail-feedback.ts";
import { failureText } from "../../settings/queries.ts";
import {
  BlockSender,
  GetBlockedSenders,
  UnblockSender,
} from "../organize-api.ts";
import { dateFormat, InlineNotice, Notice } from "./notice.ts";

export const BlockedTabMessage = UiSchema.TaggedEnum({
  UpdatedPattern: { value: Schema.String },
  SubmittedBlock: {},
  SucceededBlock: { pattern: Schema.String },
  ClickedUnblock: { pattern: Schema.String },
  SucceededUnblock: { pattern: Schema.String },
  FailedBlockChange: { message: Schema.String },
  ClickedRetry: {},
});

const RetryBlocked = RefetchQuery("mail/RetryBlocked", GetBlockedSenders);

/** Blocked tab: this mailbox's blocks with Unblock, and the administrator's, read-only. */
export const BlockedTabNoDeps = Html.component({
  name: "BlockedTab",
  props: Schema.Struct({
    mailboxId: Schema.String,
    canOrganize: Schema.Boolean,
  }),
  model: Schema.Struct({
    value: Schema.String,
    busy: Schema.Boolean,
    notice: Notice,
  }),
  message: BlockedTabMessage,
  queries: {
    blocked: {
      query: GetBlockedSenders,
      args: ({ props }) => ({ params: { id: props.mailboxId } }),
    },
  },
  restore: (model) => ({ ...model, busy: false }),
}).make({
  init: () => ({ value: "", busy: false, notice: null }),
  update: {
    ClickedRetry: ($) => $.run(RetryBlocked.make()),
    UpdatedPattern: ($, { value }) => $.evolve({ value }),
    SubmittedBlock: ($) => {
      const pattern = normalizeBlockPattern($.model.value);

      if (!pattern || $.model.busy) return $.model;

      return $.evolve({ busy: true, notice: null }).run(
        BlockSender.make({
          params: { id: $.props.mailboxId },
          payload: { pattern, moveExisting: false },
        }).pipe(
          Command.match({
            onSuccess: ({ block }) =>
              BlockedTabMessage.SucceededBlock({ pattern: block.pattern }),
            onFailure: (error) =>
              BlockedTabMessage.FailedBlockChange({
                message: failureText(error),
              }),
          })
        )
      );
    },
    SucceededBlock: ($, { pattern }) =>
      $.evolve({
        busy: false,
        value: "",
        notice: { text: `Blocked ${pattern}`, tone: "ok" },
      }),
    ClickedUnblock: ($, { pattern }) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, notice: null }).run(
            UnblockSender.make({
              params: { id: $.props.mailboxId },
              query: { pattern },
            }).pipe(
              Command.match({
                onSuccess: () =>
                  BlockedTabMessage.SucceededUnblock({ pattern }),
                onFailure: (error) =>
                  BlockedTabMessage.FailedBlockChange({
                    message: failureText(error),
                  }),
              })
            )
          ),
    SucceededUnblock: ($, { pattern }) =>
      $.evolve({
        busy: false,
        notice: { text: `Unblocked ${pattern}`, tone: "ok" },
      }),
    FailedBlockChange: ($, { message }) =>
      $.evolve({ busy: false, notice: { text: message, tone: "error" } }),
  },
  view: (h, model) => {
    const { canOrganize } = h.props;
    const pattern = normalizeBlockPattern(model.value);

    return h.div.class("mx-tab-body").children(
      canOrganize &&
        h.form
          .class("mx-org-add")
          .attr("novalidate", "")
          .on("submit", BlockedTabMessage.SubmittedBlock())
          .children(
            h.input
              .class("input")
              .attrs({
                type: "text",
                placeholder: "Address or domain",
                "aria-label": "Address or domain to block",
                autocomplete: "off",
                inputmode: "email",
                ...verbatim,
              })
              .value(model.value)
              .on("input", ({ value }) =>
                BlockedTabMessage.UpdatedPattern({ value })
              ),
            h.button
              .class("btn btn-quiet btn-sm")
              .attr("type", "submit")
              .disabled(!pattern || model.busy)
              .children(Icon(h, ShieldBan), "Block")
          ),
      InlineNotice(h, model.notice),
      AsyncResult.match(keepLoaded(h.queries.blocked), {
        onInitial: () => h.div.class("mx-skel"),
        onFailure: () =>
          LoadFailed(
            h,
            "blocked senders",
            undefined,
            BlockedTabMessage.ClickedRetry()
          ),
        onSuccess: ({ value }) =>
          value.blocked.length === 0 && value.workspace.length === 0
            ? h.p.class("mx-org-empty").children("No blocked senders.")
            : h.ul
                .class("mx-org-list")
                .attr("aria-label", "Blocked senders")
                .children(
                  value.blocked.map((item) =>
                    h.li
                      .key(item.pattern)
                      .class("mx-org-row")
                      .children(
                        h.span
                          .class("mx-org-glyph")
                          .children(Icon(h, ShieldBan)),
                        h.div
                          .class("grow")
                          .children(
                            h.b(item.pattern),
                            h.small(
                              `${item.scope === "domain" ? "Whole domain" : "Address"} · blocked ${dateFormat.format(new Date(item.blockedAt))}`
                            )
                          ),
                        canOrganize &&
                          h.button
                            .class("btn btn-quiet btn-sm")
                            .attrs({
                              type: "button",
                              "aria-label": `Unblock ${item.pattern}`,
                            })
                            .disabled(model.busy)
                            .on(
                              "click",
                              BlockedTabMessage.ClickedUnblock({
                                pattern: item.pattern,
                              })
                            )
                            .children("Unblock")
                      )
                  ),
                  value.workspace.map((item) =>
                    h.li
                      .key(`workspace-${item.pattern}`)
                      .class("mx-org-row")
                      .children(
                        h.span
                          .class("mx-org-glyph")
                          .children(Icon(h, Building2)),
                        h.div
                          .class("grow")
                          .children(
                            h.b(item.pattern),
                            h.small("Blocked for everyone by an administrator")
                          )
                      )
                  )
                ),
      })
    );
  },
});

/* AI sorting --------------------------------------------------------- */
