import { CoreApi } from "@open-workspace/core/shared/api";
import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiHttpApi, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import type { BackupStatus } from "../../shared/api/groups/admin-workspace.ts";
import { CoreClient } from "../services/core-client.ts";
import { ActionFailed } from "../ui/action-failed.ts";
import {
  Banner,
  Chip,
  Facts,
  LoadFailed,
  LoadingRows,
  PageHeader,
} from "../ui/blocks.ts";
import { CopyButton } from "../ui/copy-button.ts";
import { keepLoaded } from "../ui/keep-loaded.ts";
import { RefetchQuery } from "../ui/refetch-query.ts";
import { addToast } from "../ui/toast.ts";
import { BackupsTag, GetBackups } from "./admin-queries.ts";
import { failureMessage, formatDateTime } from "./context.ts";

/** POST /api/admin/backups/run: starts today's snapshot now; the hourly job finishes what's left. */
export class RunBackup extends UiHttpApi.CommandService<RunBackup>()(
  "admin/RunBackup",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminWorkspace",
    endpoint: "runBackup",
    invalidates: () => [BackupsTag],
  }
) {}

export const BackupsMessage = UiSchema.TaggedEnum({
  ClickedRunNow: {},
  SucceededRunBackup: {},
  FailedRunBackup: { message: Schema.String },
  ClickedRetry: {},
});

/** Asks for the backup status again after it couldn't be loaded. */
const RetryBackups = RefetchQuery("admin/RetryBackups", GetBackups);

/** How a backup's status shows as a chip. */
type StatusChip = {
  readonly label: string;
  readonly tone: "ok" | "warn" | "blue" | "quiet";
};

const statusChip = new Map<string, StatusChip>([
  ["running", { label: "Running", tone: "blue" }],
  ["completed", { label: "Completed", tone: "ok" }],
  ["partial", { label: "Partial", tone: "warn" }],
  ["failed", { label: "Failed", tone: "warn" }],
]);

function size(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;

  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Administration → Backups: the latest daily snapshot, how long they're kept, and Run now. */
export const BackupsSectionNoDeps = Html.component({
  name: "BackupsSection",
  props: Schema.Struct({}),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: BackupsMessage,
  queries: { backups: { query: GetBackups, args: () => ({}) } },
}).make({
  init: () => ({ error: null }),
  update: {
    ClickedRunNow: ($) =>
      $.evolve({ error: null }).run(
        RunBackup.make({}).pipe(
          Command.match({
            onSuccess: () => BackupsMessage.SucceededRunBackup(),
            onFailure: (error) =>
              BackupsMessage.FailedRunBackup({
                message: failureMessage(error),
              }),
          })
        )
      ),
    SucceededRunBackup: ($) =>
      $.send(ToastProvider, addToast("backup-started", "Backup started")),
    FailedRunBackup: ($, { message }) => $.evolve({ error: message }),
    ClickedRetry: ($) => $.run(RetryBackups.make({})),
  },
  view: (h, model) =>
    h.div.class("section-body").children(
      PageHeader(
        h,
        "Backups",
        "Daily copies of the workspace and each app's data, in a bucket of their own."
      ),
      model.error !== null &&
        ActionFailed(h, {
          title: "The backup didn't start",
          message: model.error,
        }),
      AsyncResult.match(keepLoaded(h.queries.backups), {
        onInitial: () => LoadingRows(h, 2),
        onFailure: (failure) =>
          LoadFailed(
            h,
            "the backup status",
            Option.match(AsyncResult.error(failure), {
              onNone: () => undefined,
              onSome: failureMessage,
            }),
            BackupsMessage.ClickedRetry()
          ),
        onSuccess: ({ value }) =>
          value.enabled
            ? backupsView(h, value, h.isRunning(RunBackup))
            : off(h),
      })
    ),
});

const off = (h: Html.H<typeof BackupsMessage.Type>) =>
  h.div
    .class("dashed")
    .children(
      h.p.children(
        h.b("Backups are off"),
        "Deploy with ",
        h.code("OpenWorkspace({ backups: {} })"),
        " to keep a daily snapshot in a bucket of its own."
      )
    );

const RESTORE_COMMAND = "bunx @open-workspace/create import backup";

function backupsView(
  h: Html.H<typeof BackupsMessage.Type>,
  status: BackupStatus,
  starting: boolean
) {
  const { latest } = status;
  const running = latest?.status === "running";

  const chip = latest
    ? (statusChip.get(latest.status) ?? {
        label: latest.status,
        tone: "quiet" as const,
      })
    : null;

  return h.div.class("backups").children(
    latest !== null &&
      latest.errors.length > 0 &&
      Banner(h, {
        title:
          latest.status === "failed"
            ? "The last backup failed"
            : "The last backup is missing some data",
        detail: latest.errors.slice(0, 3).join(" "),
      }),
    h.section.class("card3").children(
      h.header.children(
        h.div
          .class("grow")
          .children(
            h.b("Daily backups"),
            h.small(
              "A snapshot of the workspace and each app's data, once a day."
            )
          ),
        chip !== null && Chip(h, chip.label, chip.tone),
        h.button
          .class("btn btn-quiet btn-sm")
          .attr("type", "button")
          .disabled(starting || running)
          .on("click", BackupsMessage.ClickedRunNow())
          .children(running ? "Running…" : starting ? "Starting…" : "Run now")
      ),
      latest === null
        ? h.p
            .class("card-empty")
            .children(
              "No backup has run yet. The first runs tonight, or now with Run now."
            )
        : Facts(h, [
            {
              label: "Started",
              value: formatDateTime(latest.startedAt),
              half: true,
            },
            {
              label: "Finished",
              value:
                latest.finishedAt === null
                  ? "Not yet"
                  : formatDateTime(latest.finishedAt),
              half: true,
            },
            {
              label: "Items",
              value: `${latest.itemCount} (${latest.newObjectCount} new, ${size(latest.newObjectBytes)})`,
              half: true,
            },
            ...(running && latest.module !== null
              ? [
                  {
                    label: "Now copying",
                    value:
                      latest.module === "core"
                        ? "profile photos"
                        : latest.module,
                    half: true,
                  },
                ]
              : []),
          ]),
      (status.keepDays !== null || status.keepWeeks !== null) &&
        h.p
          .class("help card-note")
          .children(
            `Snapshots are kept for ${status.keepDays ?? 0} days and ${status.keepWeeks ?? 0} weeks. The last complete snapshot is always kept.`
          )
    ),
    latest !== null &&
      h.section.class("card3").children(
        h.header.children(
          h.div
            .class("grow")
            .children(
              h.b("Restoring"),
              h.small(
                "Puts back what the workspace is missing. Nothing that's here is changed or removed."
              )
            )
        ),
        Facts(h, [
          {
            label: "Run in the workspace's project folder",
            value: RESTORE_COMMAND,
            mono: true,
            trail: CopyButton(h, {
              key: "copy-restore",
              props: { text: RESTORE_COMMAND, label: "Copy the command" },
            }),
          },
        ]),
        h.p.class("help card-note").children(
          "It asks which snapshot, then signs you in. ",
          h.a
            .attrs({
              href: "https://openworkspace.dev/docs/configuration#restore",
              target: "_blank",
              rel: "noreferrer",
            })
            .children("How to restore, also after losing the workspace")
        )
      )
  );
}

export const BackupsSection = BackupsSectionNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetBackups.layer, RunBackup.layer).pipe(
      Layer.provide(CoreClient.layer)
    )
  )
);
