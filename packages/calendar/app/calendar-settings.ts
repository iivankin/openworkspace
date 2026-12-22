import {
  addToast,
  ConfirmDialog,
  CopyButton,
  FormDialog,
  Icon,
  LoadFailed,
  LoadingRows,
  PageHeader,
  SelectField,
  StepDialog,
  TextField,
} from "@open-workspace/core/ui";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Switch, ToastProvider } from "effect/ui/kit";
import { Plus, Upload } from "lucide";

import type { Calendar, Preferences } from "../shared/api";
import { calendarColors } from "../shared/module";
import type { CalendarColor } from "../shared/module";
import {
  CalendarClient,
  CalendarTag,
  CreateCalendar,
  DeleteCalendar,
  failureMessage,
  GetCalendars,
  calendarsArgs,
  SavePreferences,
  StartFeed,
  StopFeed,
  UpdateCalendar,
} from "./api";

const colorNames: Record<CalendarColor, string> = {
  c1: "Blue",
  c2: "Orange",
  c3: "Green",
  c4: "Purple",
  c5: "Grey",
  c6: "Yellow",
  c7: "Red",
  c8: "Teal",
};

/** Every zone the browser knows, for the time zone field. */
const zones = (() => {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return ["UTC"];
  }
})();

const ImportResult = Schema.Struct({
  added: Schema.Number,
  updated: Schema.Number,
  skipped: Schema.Array(
    Schema.Struct({ title: Schema.String, reason: Schema.String })
  ),
});

export const CalendarSettingsMessage = UiSchema.TaggedEnum({
  PickedZone: { value: Schema.String },
  ClickedUseDeviceZone: { zone: Schema.String },
  PickedWeekStart: { value: Schema.Literals(["monday", "sunday"]) },
  PickedDefault: { value: Schema.String },
  ToggledMailEvents: { checked: Schema.Boolean },
  SucceededSavePreferences: { message: Schema.String },
  Failed: { message: Schema.String },
  ClickedOpen: { dialog: Schema.String },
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
  PickedImportCalendar: { value: Schema.String },
  ChoseFile: { files: Schema.Array(Schema.instanceOf(File)) },
  SucceededImport: { result: ImportResult },
  FailedImport: { message: Schema.String },
});

type Msg = typeof CalendarSettingsMessage.Type;

/** Reads an .ics file and adds its events to a calendar. */
export class ImportFile extends Command.Service<ImportFile>()(
  "calendar/ImportFile",
  {
    args: { calendarId: Schema.String, file: Schema.instanceOf(File) },
    success: CalendarSettingsMessage,
    invalidates: () => [CalendarTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* CalendarClient;

      return ({ calendarId, file }) =>
        Effect.gen(function* () {
          if (file.size > 2_000_000) {
            return CalendarSettingsMessage.FailedImport({
              message:
                "The file is over 2 MB. Export a shorter range of events and try again.",
            });
          }

          const text = yield* Effect.tryPromise(() => file.text()).pipe(
            Effect.option
          );

          if (text._tag === "None") {
            return CalendarSettingsMessage.FailedImport({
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
                  CalendarSettingsMessage.SucceededImport({
                    result: {
                      added: result.added,
                      updated: result.updated,
                      skipped: result.skipped,
                    },
                  }),
                onFailure: (error) =>
                  CalendarSettingsMessage.FailedImport({
                    message: failureMessage(error),
                  }),
              })
            );
        });
    })
  );
}

const Model = Schema.Struct({
  name: Schema.String,
  color: Schema.Literals(calendarColors),
  nameError: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /** A subscription link just made: shown once, as only its hash is kept. */
  feedUrl: Schema.NullOr(Schema.String),
  importCalendarId: Schema.String,
  imported: Schema.NullOr(ImportResult),
});

type Model = typeof Model.Type;

/** `?dialog=`: `new-calendar`, `calendar:<id>`, `delete-calendar:<id>`, `feed:<id>` or `import`. */
function openOf(dialog: string | null) {
  if (dialog === null) return null;
  const [kind, id = ""] = dialog.split(":");

  return { kind: kind ?? "", id };
}

const fresh = (model: Model) => ({
  ...model,
  nameError: null,
  busy: false,
  error: null,
  feedUrl: null,
  imported: null,
});

/**
 * Settings → Calendar: the time zone and week the calendar shows, where new
 * events go, the calendars themselves, links other calendar apps
 * subscribe to, and importing and exporting .ics files.
 */
export const CalendarSettingsNoDeps = Html.component({
  name: "CalendarSettings",
  props: Schema.Struct({ dialog: Schema.NullOr(Schema.String) }),
  model: Model,
  message: CalendarSettingsMessage,
  queries: { calendars: { query: GetCalendars, args: () => calendarsArgs } },
  restore: false,
}).make({
  init: () => ({
    name: "",
    color: "c1",
    nameError: null,
    busy: false,
    error: null,
    feedUrl: null,
    importCalendarId: "",
    imported: null,
  }),
  update: {
    PickedZone: ($, { value }) =>
      $.run(
        savePreferences({ timeZone: value }, `Times are shown in ${value}`)
      ),
    ClickedUseDeviceZone: ($, { zone }) =>
      $.run(savePreferences({ timeZone: zone }, `Times are shown in ${zone}`)),
    PickedWeekStart: ($, { value }) =>
      $.run(
        savePreferences(
          { weekStart: value },
          value === "monday" ? "Weeks start on Monday" : "Weeks start on Sunday"
        )
      ),
    PickedDefault: ($, { value }) =>
      $.run(
        savePreferences(
          { defaultCalendarId: value },
          "New events go to this calendar"
        )
      ),
    ToggledMailEvents: ($, { checked }) =>
      $.run(
        savePreferences(
          { mailEvents: checked },
          checked
            ? "Messages offer the appointments in them"
            : "Messages no longer offer appointments"
        )
      ),
    SucceededSavePreferences: ($, { message }) =>
      $.send(ToastProvider, addToast("calendar-settings", message)),
    Failed: ($, { message }) =>
      $.send(ToastProvider, addToast("calendar-settings", message, "error")),
    ClickedOpen: ($, { dialog }) => {
      const calendars = calendarsOf($.queries.calendars);
      const open = openOf(dialog);
      const calendar = calendars.find((item) => item.id === open?.id);

      const unused =
        calendarColors.find(
          (color) => !calendars.some((item) => item.color === color)
        ) ?? "c1";

      return $.evolve({
        ...fresh($.model),
        name: calendar?.name ?? "",
        color: calendar?.color ?? unused,
        importCalendarId:
          calendars.find((item) => item.isDefault)?.id ??
          calendars[0]?.id ??
          "",
      }).run(StepDialog.make({ dialog }).pipe(Command.asNoop));
    },
    RequestedClose: ($) =>
      $.model.busy
        ? $.model
        : $.evolve(fresh($.model)).run(
            StepDialog.make({ dialog: null }).pipe(Command.asNoop)
          ),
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
          onSuccess: () =>
            CalendarSettingsMessage.SucceededCalendar({ message }),
          onFailure: (error: Parameters<typeof failureMessage>[0]) =>
            CalendarSettingsMessage.FailedCalendar({
              message: failureMessage(error),
            }),
        });

      const busy = $.evolve({ busy: true, error: null });

      return open?.kind === "calendar"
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
      $.evolve(fresh($.model))
        .send(ToastProvider, addToast("calendar-settings", message))
        .run(StepDialog.make({ dialog: null }).pipe(Command.asNoop)),
    FailedCalendar: ($, { message }) =>
      $.evolve({ busy: false, error: message }),
    ConfirmedDelete: ($) => {
      const open = openOf($.props.dialog);

      if (open?.kind !== "delete-calendar" || $.model.busy) return $.model;

      return $.evolve({ busy: true }).run(
        DeleteCalendar.make({ params: { id: open.id } }).pipe(
          Command.match({
            onSuccess: () =>
              CalendarSettingsMessage.SucceededCalendar({
                message: "Calendar deleted",
              }),
            onFailure: (error) =>
              CalendarSettingsMessage.FailedCalendar({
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
                  CalendarSettingsMessage.SucceededStartFeed({ url }),
                onFailure: (error) =>
                  CalendarSettingsMessage.FailedCalendar({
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
                onSuccess: () => CalendarSettingsMessage.SucceededStopFeed(),
                onFailure: (error) =>
                  CalendarSettingsMessage.FailedCalendar({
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
    PickedImportCalendar: ($, { value }) =>
      $.evolve({ importCalendarId: value }),
    ChoseFile: ($, { files }) => {
      const [file] = files;

      if (
        file === undefined ||
        $.model.busy ||
        $.model.importCalendarId === ""
      ) {
        return $.model;
      }

      return $.evolve({ busy: true, error: null, imported: null }).run(
        ImportFile.make({ calendarId: $.model.importCalendarId, file })
      );
    },
    SucceededImport: ($, { result }) =>
      $.evolve({ busy: false, imported: result }),
    FailedImport: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) =>
    h.div.class("settings-section cal-settings").children(
      PageHeader(
        h,
        "Calendar",
        "How your calendar shows time, and the calendars in it."
      ),
      AsyncResult.match(h.queries.calendars, {
        onInitial: () => LoadingRows(h, 3),
        onFailure: () => LoadFailed(h, "your calendar settings"),
        onSuccess: ({ value }) => [
          preferencesCard(h, value.preferences, value.calendars),
          calendarsList(h, value.calendars),
          dialogs(h, model, value.calendars, h.props.dialog),
        ],
      })
    ),
});

function savePreferences(
  payload: {
    timeZone?: string;
    weekStart?: "monday" | "sunday";
    defaultCalendarId?: string;
    mailEvents?: boolean;
  },
  message: string
) {
  return SavePreferences.make({ payload }).pipe(
    Command.match({
      onSuccess: () =>
        CalendarSettingsMessage.SucceededSavePreferences({ message }),
      onFailure: (error) =>
        CalendarSettingsMessage.Failed({ message: failureMessage(error) }),
    })
  );
}

const calendarsOf = (
  result: AsyncResult.AsyncResult<
    { readonly calendars: readonly Calendar[] },
    unknown
  >
) => (AsyncResult.isSuccess(result) ? result.value.calendars : []);

function preferencesCard(
  h: Html.H<Msg>,
  preferences: Preferences,
  calendars: readonly Calendar[]
) {
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return h.section.class("card3 cal-prefs").children(
    h.div.class("cal-pref").children(
      h.div.class("f").children(
        h.label.class("l").attr("for", h.id("zone")).children("Time zone"),
        SelectField(h, {
          key: "zone",
          id: h.id("zone"),
          labelled: true,
          label: "Time zone",
          value: preferences.timeZone,
          options: (zones.includes(preferences.timeZone)
            ? zones
            : [preferences.timeZone, ...zones]
          ).map((zone) => [zone, zone.replaceAll("_", " ")] as const),
          onPick: (value) => CalendarSettingsMessage.PickedZone({ value }),
        })
      ),
      device !== preferences.timeZone &&
        h.p.class("card-note cal-zone-note").children(
          `This device is in ${device.replaceAll("_", " ")}. `,
          h.button
            .class("link")
            .attr("type", "button")
            .on(
              "click",
              CalendarSettingsMessage.ClickedUseDeviceZone({ zone: device })
            )
            .children("Use it")
        )
    ),
    h.div.class("cal-pref").children(
      h.span.class("l").attr("id", h.id("week")).children("Weeks start on"),
      h.div
        .class("segm")
        .attrs({ role: "group", "aria-labelledby": h.id("week") })
        .children(
          (["monday", "sunday"] as const).map((value) =>
            h.button
              .key(value)
              .attrs({
                type: "button",
                "aria-pressed":
                  preferences.weekStart === value ? "true" : "false",
              })
              .on("click", CalendarSettingsMessage.PickedWeekStart({ value }))
              .children(value === "monday" ? "Monday" : "Sunday")
          )
        )
    ),
    h.div.class("cal-pref f").children(
      h.label
        .class("l")
        .attr("for", h.id("default"))
        .children("New events go to"),
      SelectField(h, {
        key: "default",
        id: h.id("default"),
        labelled: true,
        label: "New events go to",
        value: preferences.defaultCalendarId ?? "",
        options: calendars.map(
          (calendar) => [calendar.id, calendar.name] as const
        ),
        onPick: (value) => CalendarSettingsMessage.PickedDefault({ value }),
      })
    ),
    preferences.mailEvents !== null &&
      Switch(h, {
        props: { checked: preferences.mailEvents },
        onToggle: ({ checked }) =>
          CalendarSettingsMessage.ToggledMailEvents({ checked }),
        view: (parts) =>
          h.div
            .class("cal-pref cal-pref-switch")
            .children(
              h.span
                .class("grow")
                .children(
                  h.b.id(h.id("mail-events")).children("Appointments in mail"),
                  h.small(
                    "Show “Add to calendar” above messages that give a time: bookings, visits, flights. Read from the message's markup, and by AI when your workspace turns it on."
                  )
                ),
              parts
                .root(
                  h.button
                    .class("switch")
                    .attr("aria-labelledby", h.id("mail-events"))
                )
                .children(parts.thumb(h.span.class("thumb")))
            ),
      })
  );
}

function calendarsList(h: Html.H<Msg>, calendars: readonly Calendar[]) {
  return h.div.children(
    h.div.class("cal-settings-head").children(
      h.h2.class("subhead").children("Calendars"),
      h.div.class("cal-settings-actions").children(
        h.button
          .class("btn btn-quiet btn-sm")
          .attr("type", "button")
          .on(
            "click",
            CalendarSettingsMessage.ClickedOpen({ dialog: "import" })
          )
          .children(Icon(h, Upload), h.span("Import"))
      ),
      h.button
        .class("btn btn-sm")
        .attr("type", "button")
        .on(
          "click",
          CalendarSettingsMessage.ClickedOpen({ dialog: "new-calendar" })
        )
        .children(Icon(h, Plus), h.span("New calendar"))
    ),
    h.ul
      .class("group cal-rows")
      .attr("aria-label", "Your calendars")
      .children(
        calendars.map((calendar) =>
          h.li
            .key(calendar.id)
            .class("row")
            .children(
              h.i.class("cal-swatch cal-swatch-lg", calendar.color),
              h.div
                .class("grow")
                .children(
                  h.b(calendar.name),
                  h.small(
                    [
                      calendar.isDefault ? "New events go here" : null,
                      calendar.hidden ? "Hidden" : null,
                      calendar.feed ? "Subscription link on" : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "\u00A0"
                  )
                ),
              h.div.class("row-trail").children(
                h.button
                  .class("link")
                  .attrs({
                    type: "button",
                    "aria-label": `Subscription link for ${calendar.name}`,
                  })
                  .on(
                    "click",
                    CalendarSettingsMessage.ClickedOpen({
                      dialog: `feed:${calendar.id}`,
                    })
                  )
                  .children("Link"),
                h.a
                  .class("link")
                  .attrs({
                    href: `/api/calendar/calendars/${encodeURIComponent(calendar.id)}/export`,
                    download: "",
                    "aria-label": `Export ${calendar.name} as an .ics file`,
                  })
                  .children("Export"),
                h.button
                  .class("link")
                  .attrs({
                    type: "button",
                    "aria-label": `Edit ${calendar.name}`,
                  })
                  .on(
                    "click",
                    CalendarSettingsMessage.ClickedOpen({
                      dialog: `calendar:${calendar.id}`,
                    })
                  )
                  .children("Edit"),
                !calendar.isDefault &&
                  h.button
                    .class("link link-danger")
                    .attrs({
                      type: "button",
                      "aria-label": `Delete ${calendar.name}`,
                    })
                    .on(
                      "click",
                      CalendarSettingsMessage.ClickedOpen({
                        dialog: `delete-calendar:${calendar.id}`,
                      })
                    )
                    .children("Delete")
              )
            )
        )
      )
  );
}

function dialogs(
  h: Html.H<Msg>,
  model: Model,
  calendars: readonly Calendar[],
  dialog: string | null
) {
  const open = openOf(dialog);
  const calendar = calendars.find((item) => item.id === open?.id);
  const close = CalendarSettingsMessage.RequestedClose();

  return h.div.class("cal-dialogs").children(
    FormDialog(h, {
      key: "calendar",
      open:
        open?.kind === "new-calendar" ||
        (open?.kind === "calendar" && calendar !== undefined),
      title: open?.kind === "calendar" ? "Edit calendar" : "New calendar",
      submit: model.busy
        ? "Saving…"
        : open?.kind === "calendar"
          ? "Save"
          : "Add calendar",
      busy: model.busy,
      error: model.error,
      onSubmit: CalendarSettingsMessage.SubmittedCalendar(),
      onCancel: close,
      fields: h.div.class("fields").children(
        TextField(h, {
          key: "name",
          label: "Name",
          value: model.name,
          error: model.nameError,
          onUpdate: (value) => CalendarSettingsMessage.UpdatedName({ value }),
        }),
        h.div.class("f").children(
          h.span.class("l").attr("id", h.id("color")).children("Color"),
          h.div
            .class("cal-colors")
            .attrs({ role: "radiogroup", "aria-labelledby": h.id("color") })
            .children(
              calendarColors.map((color) =>
                h.button
                  .key(color)
                  .class("cal-color", color)
                  .attrs({
                    type: "button",
                    role: "radio",
                    "aria-checked": model.color === color ? "true" : "false",
                    "aria-label": colorNames[color],
                  })
                  .on(
                    "click",
                    CalendarSettingsMessage.PickedColor({ value: color })
                  )
              )
            )
        )
      ),
    }),
    ConfirmDialog(h, {
      key: "delete-calendar",
      open: open?.kind === "delete-calendar" && calendar !== undefined,
      title: `Delete “${calendar?.name ?? "calendar"}”?`,
      detail:
        "Its events are deleted with it, and guests you invited aren't told.",
      confirm: "Delete calendar",
      danger: true,
      busy: model.busy,
      error: model.error,
      onConfirm: CalendarSettingsMessage.ConfirmedDelete(),
      onCancel: close,
    }),
    FormDialog(h, {
      key: "feed",
      open: open?.kind === "feed" && calendar !== undefined,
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
          ? CalendarSettingsMessage.ClickedStartFeed({
              id: calendar?.id ?? "",
            })
          : close,
      onCancel: close,
      fields: h.div.class("fields").children(
        model.feedUrl === null
          ? calendar?.feed === true &&
              h.div.class("cal-feed").children(
                h.small.children(
                  "A link is on. Making a new one turns the old one off, so apps using it stop updating."
                ),
                h.button
                  .class("link link-danger")
                  .attr("type", "button")
                  .on(
                    "click",
                    CalendarSettingsMessage.ClickedStopFeed({ id: calendar.id })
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
      key: "import",
      open: open?.kind === "import",
      title: "Import events",
      detail:
        "Add the events of an .ics file, exported from another calendar. Importing the same file again updates them.",
      submit: "Done",
      cancel: model.imported === null,
      busy: model.busy,
      error: model.error,
      onSubmit: close,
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
              CalendarSettingsMessage.PickedImportCalendar({ value }),
          })
        ),
        h.label.class("btn cal-file").children(
          Icon(h, Upload),
          h.span(model.busy ? "Importing…" : "Choose an .ics file"),
          h.input
            .class("visually-hidden")
            .attrs({ type: "file", accept: ".ics,text/calendar" })
            .disabled(model.busy)
            .value("")
            .on("change", ({ files }) =>
              CalendarSettingsMessage.ChoseFile({ files: [...files] })
            )
        ),
        model.imported !== null && importSummary(h, model.imported)
      ),
    })
  );
}

function importSummary(h: Html.H<Msg>, result: typeof ImportResult.Type) {
  return h.div
    .class("cal-import-result")
    .attr("role", "status")
    .children(
      h.b(
        `${result.added} added${result.updated > 0 ? `, ${result.updated} updated` : ""}${
          result.skipped.length > 0 ? `, ${result.skipped.length} skipped` : ""
        }`
      ),
      result.skipped.length > 0 &&
        h.ul.children(
          result.skipped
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

export const CalendarSettings = CalendarSettingsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetCalendars.layer,
      SavePreferences.layer,
      CreateCalendar.layer,
      UpdateCalendar.layer,
      DeleteCalendar.layer,
      StartFeed.layer,
      StopFeed.layer,
      ImportFile.layer
    ).pipe(
      Layer.provideMerge(CalendarClient.layer),
      Layer.merge(StepDialog.layer)
    )
  )
);
