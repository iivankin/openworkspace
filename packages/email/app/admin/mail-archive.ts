import {
  addToast,
  Facts,
  Group,
  Icon,
  keepLoaded,
  LoadFailed,
  LoadingRows,
  PageHeader,
  RefetchQuery,
  Row,
} from "@open-workspace/core/ui";
import { dateLocale } from "@open-workspace/core/ui/date-locale";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Play } from "lucide";

import { MailClient } from "../mail/api.ts";
import { failureText, GetArchive, RunArchive } from "../settings/queries.ts";

import "../styles/mail-settings.css";

const timeFormat = new Intl.DateTimeFormat(dateLocale, {
  dateStyle: "medium",
  timeStyle: "short",
});

const count = new Intl.NumberFormat("en");

export const MailArchiveMessage = UiSchema.TaggedEnum({
  ClickedArchiveNow: {},
  ClickedRetry: {},
  SucceededRunArchive: {},
  FailedRunArchive: { message: Schema.String },
});

/** Asks for the archive's status again after it failed to load. */
const RetryArchiveStatus = RefetchQuery(
  "mail-admin/RetryArchiveStatus",
  GetArchive
);

/** Administration → Mail archive: counts, messages not archived yet, and Archive now. */
export const MailArchiveNoDeps = Html.component({
  name: "MailArchive",
  model: Schema.Null,
  message: MailArchiveMessage,
  queries: { status: { query: GetArchive, args: () => ({}) } },
}).make({
  init: () => null,
  update: {
    ClickedRetry: ($) => $.run(RetryArchiveStatus.make()),
    ClickedArchiveNow: ($) =>
      $.run(
        RunArchive.make({}).pipe(
          Command.match({
            onSuccess: () => MailArchiveMessage.SucceededRunArchive(),
            onFailure: (error) =>
              MailArchiveMessage.FailedRunArchive({
                message: failureText(error),
              }),
          })
        )
      ),
    SucceededRunArchive: ($) =>
      $.send(
        ToastProvider,
        addToast("mail-archive", "Archiving the open messages")
      ),
    FailedRunArchive: ($, { message }) =>
      $.send(ToastProvider, addToast("mail-archive", message, "error")),
  },
  view: (h) => {
    const busy = h.isRunning(RunArchive);

    return h.div.class("section-body mail-settings").children(
      PageHeader(
        h,
        "Mail archive",
        "A write-once copy of every received and sent message, in a bucket of its own."
      ),
      AsyncResult.match(keepLoaded(h.queries.status), {
        onInitial: () => LoadingRows(h, 2),
        onFailure: () =>
          LoadFailed(
            h,
            "the mail archive status",
            undefined,
            MailArchiveMessage.ClickedRetry()
          ),
        onSuccess: ({ value: data }) =>
          data.enabled
            ? h.div.class("mail-cards").children(
                h.section.class("card3").children(
                  Facts(h, [
                    ...(data.years
                      ? [
                          {
                            label: "Locked for",
                            value:
                              data.years === 1
                                ? "1 year"
                                : `${data.years} years`,
                          },
                        ]
                      : []),
                    {
                      label: "Archived",
                      value: count.format(data.archived),
                      half: true,
                    },
                    {
                      label: "Waiting",
                      value: count.format(data.pending),
                      half: true,
                    },
                    {
                      label: "Failed",
                      value: count.format(data.failed),
                      half: true,
                    },
                    {
                      label: "Not archived",
                      value: count.format(data.abandoned),
                      half: true,
                    },
                  ]),
                  h.footer.class("card-foot").children(
                    h.button
                      .class("btn btn-quiet btn-sm")
                      .attr("type", "button")
                      .disabled(busy)
                      .on("click", MailArchiveMessage.ClickedArchiveNow())
                      .children(
                        Icon(h, Play),
                        busy ? "Archiving…" : "Archive now"
                      )
                  )
                ),
                data.open.length > 0 &&
                  Group(h)
                    .attr("aria-label", "Messages not archived")
                    .children(
                      data.open.map((entry) =>
                        Row(h, {
                          key: entry.id,
                          title: `${entry.mailbox ?? "Deleted address"}, ${entry.direction === "incoming" ? "received" : "sent"} ${timeFormat.format(new Date(entry.createdAt))}${entry.status === "abandoned" ? ", not archived, no longer retried" : ""}`,
                          detail: `${entry.lastError ?? "Waiting for its first copy"}${entry.attempts ? `, ${entry.attempts} tries` : ""}`,
                        })
                      )
                    )
              )
            : h.div
                .class("dashed")
                .children(
                  h.p.children(
                    h.b("The mail archive is off"),
                    "Deploy with ",
                    h.code("Email({ archive: { years: 10 } })"),
                    " to keep a write-once copy of every message."
                  )
                ),
      })
    );
  },
});

export const MailArchive = MailArchiveNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetArchive.layer, RunArchive.layer).pipe(
      Layer.provide(MailClient.layer)
    )
  )
);
