import {
  addToast,
  ConfirmDialog,
  CopyButton,
  FormDialog,
  Icon,
  SelectField,
  StepDialog,
  TextField,
} from "@open-workspace/core/ui";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Download, Upload } from "lucide";

import { Calendar } from "../shared/api";
import { calendarColors } from "../shared/module";
import {
  CalendarClient,
  CalendarTag,
  CreateCalendar,
  DeleteCalendar,
  failureMessage,
  StartFeed,
  StartProfile,
  StopFeed,
  UpdateCalendar,
} from "./api";
import { ColorChoices } from "./color-choices";
import { QrCode } from "./qr-code";

const ImportResult = Schema.Struct({
  added: Schema.Number,
  updated: Schema.Number,
  skipped: Schema.Array(
    Schema.Struct({ title: Schema.String, reason: Schema.String })
  ),
});

export const CalendarDialogMessage = UiSchema.TaggedEnum({
  RequestedClose: {},
  UpdatedName: { value: Schema.String },
  PickedColor: { value: Schema.Literals(calendarColors) },
  SubmittedCalendar: {},
  SucceededCalendar: { message: Schema.String },
  FailedCalendar: { message: Schema.String },
  ConfirmedDelete: {},
  ClickedStartFeed: { id: Schema.String },
  SucceededStartFeed: { url: Schema.String },
  ClickedStopFeed: { id: Schema.String },
  SucceededStopFeed: {},
  ClickedStartProfile: {},
  SucceededStartProfile: { url: Schema.String },
  ChangedInstalled: { installed: Schema.Boolean },
  PickedImportCalendar: { value: Schema.String },
  ChoseFile: { files: Schema.Array(Schema.instanceOf(File)) },
  SubmittedImport: {},
  SucceededImport: { result: ImportResult },
  FailedImport: { message: Schema.String },
});

type Msg = typeof CalendarDialogMessage.Type;

/** Reads an .ics file and adds its events to a calendar. */
export class ImportFile extends Command.Service<ImportFile>()(
  "calendar/ImportFile",
  {
    args: { calendarId: Schema.String, file: Schema.instanceOf(File) },
    success: CalendarDialogMessage,
    invalidates: () => [CalendarTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* CalendarClient;

      return ({ calendarId, file }) =>
        Effect.gen(function* () {
          if (file.size > 2_000_000) {
            return CalendarDialogMessage.FailedImport({
              message:
                "The file is over 2 MB. Export a shorter range of events and try again.",
            });
          }

          const text = yield* Effect.tryPromise(() => file.text()).pipe(
            Effect.option
          );

          if (text._tag === "None") {
            return CalendarDialogMessage.FailedImport({
              message: "The file couldn't be read.",
            });
          }

          return yield* client.calendars
            .import({
              params: { id: calendarId },
              payload: { ics: text.value },
            })
            .pipe(
              Effect.match({
                onSuccess: (result) =>
                  CalendarDialogMessage.SucceededImport({
                    result: {
                      added: result.added,
                      updated: result.updated,
                      skipped: result.skipped,
                    },
                  }),
                onFailure: (error) =>
                  CalendarDialogMessage.FailedImport({
                    message: failureMessage(error),
                  }),
              })
            );
        });
    })
  );
}

/** Opened from a phone's or tablet's Home Screen, not in its browser. */
export const homeScreenQuery =
  "(display-mode: standalone) and (any-pointer: coarse)";

const Model = Schema.Struct({
  name: Schema.String,
  color: Schema.Literals(calendarColors),
  nameError: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /** A subscription link just made: shown once, as only its hash is kept. */
  feedUrl: Schema.NullOr(Schema.String),
  /** The link to a configuration profile just made. */
  profileUrl: Schema.NullOr(Schema.String),
  /** Whether `homeScreenQuery` matches. */
  installed: Schema.Boolean,
  importCalendarId: Schema.String,
  importFile: Schema.NullOr(Schema.instanceOf(File)),
  imported: Schema.NullOr(ImportResult),
});

function openOf(dialog: string) {
  const [kind, id = ""] = dialog.split(":");

  return { kind, id };
}

/**
 * The dialog of Settings → Calendar the address names. The page mounts one
 * per `?dialog=` (its key), once the calendars are loaded: its form begins
 * from the props and goes with it.
 */
export const CalendarDialogNoDeps = Html.component({
  name: "CalendarDialog",
  props: Schema.Struct({
    /** `new-calendar`, `calendar:<id>`, `delete-calendar:<id>`, `feed:<id>`, `import` or `profile`. */
    dialog: Schema.String,
    calendars: Schema.Array(Calendar),
  }),
  model: Model,
  message: CalendarDialogMessage,
  restore: false,
}).make({
  init: ({ props: { dialog, calendars } }) => {
    const { id } = openOf(dialog);
    const calendar = calendars.find((item) => item.id === id);

    const unused =
      calendarColors.find(
        (color) => !calendars.some((item) => item.color === color)
      ) ?? "c1";

    return {
      name: calendar?.name ?? "",
      color: calendar?.color ?? unused,
      nameError: null,
      busy: false,
      error: null,
      feedUrl: null,
      profileUrl: null,
      installed: false,
      importCalendarId:
        calendars.find((item) => item.isDefault)?.id ?? calendars[0]?.id ?? "",
      importFile: null,
      imported: null,
    };
  },
  update: {
    RequestedClose: ($) =>
      $.model.busy
        ? $.model
        : $.run(StepDialog.make({ dialog: null }).pipe(Command.asNoop)),
    UpdatedName: ($, { value }) => $.evolve({ name: value, nameError: null }),
    PickedColor: ($, { value }) => $.evolve({ color: value }),
    SubmittedCalendar: ($) => {
      if ($.model.busy) return $.model;
      const name = $.model.name.trim();

      if (name === "") {
        return $.evolve({ nameError: "Give the calendar a name" });
      }

      const open = openOf($.props.dialog);

      const done = (message: string) =>
        Command.match({
          onSuccess: () => CalendarDialogMessage.SucceededCalendar({ message }),
          onFailure: (error: Parameters<typeof failureMessage>[0]) =>
            CalendarDialogMessage.FailedCalendar({
              message: failureMessage(error),
            }),
        });

      const busy = $.evolve({ busy: true, error: null });

      return open.kind === "calendar"
        ? busy.run(
            UpdateCalendar.make({
              params: { id: open.id },
              payload: { name, color: $.model.color },
            }).pipe(done("Calendar saved"))
          )
        : busy.run(
            CreateCalendar.make({
              payload: { name, color: $.model.color },
            }).pipe(done(`${name} added`))
          );
    },
    SucceededCalendar: ($, { message }) =>
      $.evolve({ busy: false, error: null })
        .send(ToastProvider, addToast("calendar-settings", message))
        .run(StepDialog.make({ dialog: null }).pipe(Command.asNoop)),
    FailedCalendar: ($, { message }) =>
      $.evolve({ busy: false, error: message }),
    ConfirmedDelete: ($) => {
      const open = openOf($.props.dialog);

      if (open.kind !== "delete-calendar" || $.model.busy) return $.model;

      return $.evolve({ busy: true }).run(
        DeleteCalendar.make({ params: { id: open.id } }).pipe(
          Command.match({
            onSuccess: () =>
              CalendarDialogMessage.SucceededCalendar({
                message: "Calendar deleted",
              }),
            onFailure: (error) =>
              CalendarDialogMessage.FailedCalendar({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    ClickedStartFeed: ($, { id }) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            StartFeed.make({ params: { id } }).pipe(
              Command.match({
                onSuccess: ({ url }) =>
                  CalendarDialogMessage.SucceededStartFeed({ url }),
                onFailure: (error) =>
                  CalendarDialogMessage.FailedCalendar({
                    message: failureMessage(error),
                  }),
              })
            )
          ),
    SucceededStartFeed: ($, { url }) => $.evolve({ busy: false, feedUrl: url }),
    ClickedStopFeed: ($, { id }) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            StopFeed.make({ params: { id } }).pipe(
              Command.match({
                onSuccess: () => CalendarDialogMessage.SucceededStopFeed(),
                onFailure: (error) =>
                  CalendarDialogMessage.FailedCalendar({
                    message: failureMessage(error),
                  }),
              })
            )
          ),
    SucceededStopFeed: ($) =>
      $.evolve({ busy: false, feedUrl: null }).send(
        ToastProvider,
        addToast(
          "calendar-settings",
          "The link is off. Apps that used it stop updating."
        )
      ),
    ClickedStartProfile: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            StartProfile.make({}).pipe(
              Command.match({
                onSuccess: ({ url }) =>
                  CalendarDialogMessage.SucceededStartProfile({ url }),
                onFailure: (error) =>
                  CalendarDialogMessage.FailedCalendar({
                    message: failureMessage(error),
                  }),
              })
            )
          ),
    SucceededStartProfile: ($, { url }) =>
      $.evolve({ busy: false, profileUrl: url }),
    ChangedInstalled: ($, { installed }) => $.evolve({ installed }),
    PickedImportCalendar: ($, { value }) =>
      $.evolve({ importCalendarId: value }),
    ChoseFile: ($, { files }) => {
      const [file] = files;

      return file === undefined || $.model.busy
        ? $.model
        : $.evolve({ importFile: file, error: null, imported: null });
    },
    SubmittedImport: ($) => {
      const { busy, importCalendarId, importFile } = $.model;

      if (busy || importCalendarId === "") return $.model;

      return importFile === null
        ? $.evolve({ error: "Choose an .ics file first." })
        : $.evolve({ busy: true, error: null }).run(
            ImportFile.make({ calendarId: importCalendarId, file: importFile })
          );
    },
    SucceededImport: ($, { result }) =>
      $.evolve({ busy: false, imported: result }),
    FailedImport: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery(homeScreenQuery, (installed) =>
      CalendarDialogMessage.ChangedInstalled({ installed })
    ),
  ],
  view: (h, model) => {
    const { dialog, calendars } = h.props;
    const open = openOf(dialog);
    const calendar = calendars.find((item) => item.id === open.id);
    const close = CalendarDialogMessage.RequestedClose();

    return h.div.class("cal-dialogs").children(
      FormDialog(h, {
        key: "calendar",
        open:
          open.kind === "new-calendar" ||
          (open.kind === "calendar" && calendar !== undefined),
        title: open.kind === "calendar" ? "Edit calendar" : "New calendar",
        submit: model.busy
          ? "Saving…"
          : open.kind === "calendar"
            ? "Save"
            : "Add calendar",
        busy: model.busy,
        error: model.error,
        onSubmit: CalendarDialogMessage.SubmittedCalendar(),
        onCancel: close,
        fields: h.div.class("fields").children(
          TextField(h, {
            key: "name",
            label: "Name",
            value: model.name,
            error: model.nameError,
            onUpdate: (value) => CalendarDialogMessage.UpdatedName({ value }),
          }),
          h.div.class("f").children(
            h.span.class("l").attr("id", h.id("color")).children("Color"),
            ColorChoices(h, {
              labelledBy: h.id("color"),
              value: model.color,
              onPick: (value) => CalendarDialogMessage.PickedColor({ value }),
            })
          )
        ),
      }),
      ConfirmDialog(h, {
        key: "delete-calendar",
        open: open.kind === "delete-calendar" && calendar !== undefined,
        title: `Delete “${calendar?.name ?? "calendar"}”?`,
        detail:
          "Its events are deleted with it. Guests of those still to come are told they're cancelled, and invitations are declined.",
        confirm: "Delete calendar",
        danger: true,
        busy: model.busy,
        error: model.error,
        onConfirm: CalendarDialogMessage.ConfirmedDelete(),
        onCancel: close,
      }),
      FormDialog(h, {
        key: "feed",
        open: open.kind === "feed" && calendar !== undefined,
        title: `Subscribe to ${calendar?.name ?? "the calendar"}`,
        detail:
          "A private link phones and other calendar apps can subscribe to. They see your events' times, titles and places, not the guests. Anyone with the link can too.",
        submit:
          model.feedUrl === null
            ? calendar?.feed
              ? "Make a new link"
              : "Make a link"
            : "Done",
        cancel: model.feedUrl === null,
        busy: model.busy,
        error: model.error,
        onSubmit:
          model.feedUrl === null
            ? CalendarDialogMessage.ClickedStartFeed({
                id: calendar?.id ?? "",
              })
            : close,
        onCancel: close,
        fields: h.div.class("fields").children(
          model.feedUrl === null
            ? calendar?.feed === true &&
                h.div.class("cal-feed").children(
                  // The dialog opens on what it says: the first button turns the link off.
                  h.small
                    .attrs({ tabindex: "-1", autofocus: "" })
                    .children(
                      "A link is on. Making a new one turns the old one off, so apps using it stop updating."
                    ),
                  h.button
                    .class("link link-danger")
                    .attr("type", "button")
                    .on(
                      "click",
                      CalendarDialogMessage.ClickedStopFeed({ id: calendar.id })
                    )
                    .children("Turn the link off")
                )
            : h.div.class("cal-feed").children(
                h.code.children(model.feedUrl),
                CopyButton(h, {
                  key: "feed-url",
                  props: { text: model.feedUrl, label: "Copy link" },
                }),
                h.small.children(
                  "Copy it now: it's shown only once. You can always make a new one."
                )
              )
        ),
      }),
      FormDialog(h, {
        key: "profile",
        open: open.kind === "profile",
        title: "Add to iPhone, iPad or Mac",
        detail:
          "A profile is a small file that sets up the account for you: there's nothing to type.",
        submit: model.busy
          ? "Making…"
          : model.profileUrl === null
            ? "Make a profile"
            : "Done",
        cancel: model.profileUrl === null,
        busy: model.busy,
        error: model.error,
        onSubmit:
          model.profileUrl === null
            ? CalendarDialogMessage.ClickedStartProfile()
            : close,
        onCancel: close,
        fields: h.div
          .class("fields")
          .children(
            model.profileUrl !== null &&
              profileSteps(h, model.profileUrl, model.installed)
          ),
      }),
      FormDialog(h, {
        key: "import",
        open: open.kind === "import",
        title: "Import events",
        detail:
          "Add the events of an .ics file, exported from another calendar. Importing the same file again updates them.",
        submit: model.busy
          ? "Importing…"
          : model.imported === null
            ? "Import"
            : "Done",
        cancel: model.imported === null,
        busy: model.busy,
        error: model.error,
        onSubmit:
          model.imported === null
            ? CalendarDialogMessage.SubmittedImport()
            : close,
        onCancel: close,
        fields: h.div.class("fields").children(
          h.div.class("f").children(
            h.label.class("l").attr("for", h.id("import-to")).children("Into"),
            SelectField(h, {
              key: "import-to",
              id: h.id("import-to"),
              labelled: true,
              label: "Into",
              value: model.importCalendarId,
              options: calendars.map((item) => [item.id, item.name] as const),
              onPick: (value) =>
                CalendarDialogMessage.PickedImportCalendar({ value }),
            })
          ),
          h.label.class("btn btn-quiet cal-file").children(
            Icon(h, Upload),
            h.span(model.importFile?.name ?? "Choose an .ics file"),
            h.input
              .class("visually-hidden")
              .attrs({ type: "file", accept: ".ics,text/calendar" })
              .disabled(model.busy)
              .value("")
              .on("change", ({ files }) =>
                CalendarDialogMessage.ChoseFile({ files: [...files] })
              )
          ),
          model.imported !== null && importSummary(h, model.imported)
        ),
      })
    );
  },
});

/** A new profile's link, for the phone's camera and for this device, and what to do with it. */
function profileSteps(h: Html.H<Msg>, url: string, installed: boolean) {
  return h.div.class("cal-profile").children(
    h.div
      .class("cal-profile-scan")
      .children(
        QrCode(h, url, "QR code with the profile's link"),
        h.p.children("Point the camera of your iPhone or iPad at the code.")
      ),
    h.a
      .class("btn btn-quiet")
      // The app stays, and Safari takes the file. A Home Screen app's own
      // window for links shows a blank page for a profile, so there the link
      // names Safari.
      .attrs({
        href: installed ? url.replace(/^https:/u, "x-safari-https:") : url,
        target: "_blank",
        rel: "noopener",
      })
      .children(Icon(h, Download), h.span("Download on this device")),
    h.p.children("Then install it:"),
    h.dl.children(
      h.div.children(
        h.dt("iPhone, iPad"),
        h.dd("Settings → Profile Downloaded → Install")
      ),
      h.div.children(
        h.dt("Mac"),
        h.dd("System Settings → General → Device Management")
      )
    ),
    h.small.children(
      "It's marked “Not Signed” because it comes from your own workspace. The link works once, for 10 minutes."
    )
  );
}

function importSummary(h: Html.H<Msg>, result: typeof ImportResult.Type) {
  const { added, updated, skipped } = result;

  const counts = [
    added > 0 || updated > 0 ? `${added} added` : "Nothing was added",
    updated > 0 && `${updated} updated`,
    skipped.length > 0 && `${skipped.length} skipped`,
  ].filter(Boolean);

  return h.div
    .class("cal-import-result")
    .attr("role", "status")
    .children(
      h.b(
        added + updated + skipped.length === 0
          ? "There are no events in this file"
          : counts.join(", ")
      ),
      skipped.length > 0 &&
        h.ul.children(
          skipped
            .slice(0, 10)
            .map((item, index) =>
              h.li
                .key(`s${index}`)
                .children(
                  h.span(item.title || "Untitled"),
                  h.small(` — ${item.reason}`)
                )
            )
        )
    );
}

export const CalendarDialog = CalendarDialogNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      CreateCalendar.layer,
      UpdateCalendar.layer,
      DeleteCalendar.layer,
      StartFeed.layer,
      StartProfile.layer,
      StopFeed.layer,
      ImportFile.layer
    ).pipe(
      Layer.provideMerge(CalendarClient.layer),
      Layer.merge(StepDialog.layer)
    )
  )
);
