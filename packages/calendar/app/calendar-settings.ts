import {
  addToast,
  Icon,
  keepLoaded,
  LoadFailed,
  LoadingRows,
  PageHeader,
  RefetchQuery,
  SelectField,
  StepDialog,
} from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Switch, ToastProvider } from "effect/ui/kit";
import { Plus, Upload } from "lucide";

import type { Calendar, Preferences } from "../shared/api";
import {
  CalendarClient,
  failureMessage,
  GetCalendars,
  ownOf,
  calendarsArgs,
  SavePreferences,
} from "./api";
import { CalendarDialog } from "./calendar-dialogs";
import { zoneOptions, zoneText } from "./zones";

const RetryCalendarSettings = RefetchQuery(
  "calendar/RetryCalendarSettings",
  GetCalendars
);

export const CalendarSettingsMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
  PickedZone: { value: Schema.String },
  ClickedUseDeviceZone: { zone: Schema.String },
  PickedWeekStart: { value: Schema.Literals(["monday", "sunday"]) },
  PickedDefault: { value: Schema.String },
  ToggledMailEvents: { checked: Schema.Boolean },
  SucceededSavePreferences: { message: Schema.String },
  Failed: { message: Schema.String },
  ClickedOpen: { dialog: Schema.String },
});

type Msg = typeof CalendarSettingsMessage.Type;

/**
 * Settings → Calendar: the time zone and week the calendar shows, where new
 * events go, the calendars themselves, links other calendar apps
 * subscribe to, importing and exporting .ics files, and how to add the
 * calendars to a phone.
 */
export const CalendarSettingsNoDeps = Html.component({
  name: "CalendarSettings",
  props: Schema.Struct({ dialog: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({}),
  message: CalendarSettingsMessage,
  queries: { calendars: { query: GetCalendars, args: () => calendarsArgs } },
  restore: false,
}).make({
  init: () => ({}),
  update: {
    ClickedRetry: ($) => $.run(RetryCalendarSettings.make({})),
    PickedZone: ($, { value }) =>
      $.run(
        savePreferences(
          { timeZone: value },
          `Times are shown in ${zoneText(value)}`
        )
      ),
    ClickedUseDeviceZone: ($, { zone }) =>
      $.run(
        savePreferences(
          { timeZone: zone },
          `Times are shown in ${zoneText(zone)}`
        )
      ),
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
    ClickedOpen: ($, { dialog }) =>
      $.run(StepDialog.make({ dialog }).pipe(Command.asNoop)),
  },
  view: (h) =>
    h.div.class("settings-section cal-settings").children(
      PageHeader(
        h,
        "Calendar",
        "How your calendar shows time, and the calendars in it."
      ),
      AsyncResult.match(keepLoaded(h.queries.calendars), {
        onInitial: () => LoadingRows(h, 3),
        onFailure: () =>
          LoadFailed(
            h,
            "your calendar settings",
            undefined,
            CalendarSettingsMessage.ClickedRetry()
          ),
        onSuccess: ({ value }) => [
          preferencesCard(h, value.preferences, ownOf(value.calendars)),
          calendarsList(h, ownOf(value.calendars)),
          otherApps(h),
          h.props.dialog !== null &&
            CalendarDialog(h, {
              key: h.props.dialog,
              props: {
                dialog: h.props.dialog,
                calendars: ownOf(value.calendars),
              },
            }),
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
          options: zoneOptions(preferences.timeZone),
          onPick: (value) => CalendarSettingsMessage.PickedZone({ value }),
        })
      ),
      device !== preferences.timeZone &&
        h.p.class("card-note cal-zone-note").children(
          `This device is in ${zoneText(device)}. `,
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
    h.div.class("cal-pref f").children(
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
                    "Show “Add to calendar” above messages that give a time: bookings, visits, flights. Read from the message's calendar file or markup, and by AI when your workspace turns it on."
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
        .class("btn btn-quiet btn-sm")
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
        calendars.map((calendar) => {
          const about = [
            calendar.isDefault ? "New events go here" : null,
            calendar.hidden ? "Hidden" : null,
            calendar.feed ? "Subscription link on" : null,
          ]
            .filter(Boolean)
            .join(" · ");

          return h.li
            .key(calendar.id)
            .class("row")
            .children(
              h.i.class("cal-swatch cal-swatch-lg", calendar.color),
              h.div
                .class("grow")
                .children(h.b(calendar.name), about !== "" && h.small(about)),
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
            );
        })
      )
  );
}

/** How the calendars get to a device's own calendar app, over CalDAV. */
function otherApps(h: Html.H<Msg>) {
  return h.section.attr("aria-labelledby", h.id("apps")).children(
    h.div
      .class("cal-settings-head")
      .children(
        h.h2
          .class("subhead")
          .id(h.id("apps"))
          .children("On your phone and computer")
      ),
    h.p
      .class("cal-apps-lede")
      .children(
        "See your calendars and your teams' in the device's own calendar app. Changes sync both ways."
      ),
    h.ul
      .class("group cal-rows")
      .attr("aria-labelledby", h.id("apps"))
      .children(
        h.li.class("row").children(
          h.div
            .class("grow")
            .children(
              h.b("iPhone, iPad or Mac"),
              h.small("Scan a code or download a profile, then install it.")
            ),
          h.div.class("row-trail").children(
            h.button
              .class("btn btn-quiet btn-sm")
              .attr("type", "button")
              .on(
                "click",
                CalendarSettingsMessage.ClickedOpen({ dialog: "profile" })
              )
              .children("Add calendars")
          )
        ),
        h.li
          .class("row")
          .children(
            h.div
              .class("grow")
              .children(
                h.b("Android and other apps"),
                h.small(
                  "In DAVx⁵ or another CalDAV app, add an account with the server, user name and password of a new app password."
                )
              ),
            h.div
              .class("row-trail")
              .children(
                h.a
                  .class("btn btn-quiet btn-sm")
                  .attr("href", "/settings/app-passwords?dialog=new")
                  .children("New app password")
              )
          )
      )
  );
}

export const CalendarSettings = CalendarSettingsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetCalendars.layer, SavePreferences.layer).pipe(
      Layer.provideMerge(CalendarClient.layer),
      Layer.merge(StepDialog.layer)
    )
  )
);
