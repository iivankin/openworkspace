import { Layer, Schema } from "effect";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { CalendarClient, calendarsArgs, GetCalendars } from "./api";

/**
 * Holds the calendars and preferences for as long as the app is open: the
 * calendar opens with its days drawn, and asks for the events alone.
 */
export const CalendarBackground = Html.component({
  name: "CalendarBackground",
  model: Schema.Null,
  message: Schema.Never,
  queries: { calendars: { query: GetCalendars, args: () => calendarsArgs } },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => h.span.attr("hidden", ""),
  })
  .pipe(
    Component.provide(
      GetCalendars.layer.pipe(Layer.provide(CalendarClient.layer))
    )
  );
