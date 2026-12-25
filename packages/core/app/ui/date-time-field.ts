import { DateTime, Effect, Schema } from "effect";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { DatePicker, TimeField, TimeOfDay } from "effect/ui/kit";
import { CalendarDays, ChevronLeft, ChevronRight, X } from "lucide";

import { Icon } from "../components/icon.ts";
import { dateLocale } from "./date-locale.ts";
import { parseShortDate } from "./short-date.ts";
import { parseShortTime } from "./short-time.ts";

/**
 * A wall-clock date and time in this browser's time zone, spelled as
 * `<input type="datetime-local">` spells it: "2026-12-24T09:00". "" is none.
 */
export type LocalDateTime = string;

const LOCAL = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/u;

const pad = (n: number) => String(n).padStart(2, "0");

/** The calendar day of a local date, as the kit's calendar takes it (midnight UTC). */
const dayOf = (ymd: string) => DateTime.makeUnsafe(`${ymd}T00:00:00Z`);

const firstOfMonth = (day: DateTime.Utc) =>
  dayOf(`${DateTime.formatIsoDateUtc(day).slice(0, 7)}-01`);

const todayHere = () => {
  const now = new Date();

  return dayOf(
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  );
};

/** A local value's day and time, or null for none (or a value that isn't one). */
export function splitLocal(value: LocalDateTime) {
  const match = LOCAL.exec(value);

  if (match === null) return null;

  return { day: match[1] ?? "", time: match[2] ?? "" };
}

/**
 * The tap or click that brings focus selects the whole time: what's typed
 * next replaces it, with nothing to erase first. The next one puts the caret.
 */
const SelectOnFirstClick = Mount.make(
  "ui/SelectOnFirstClick",
  { args: {} },
  (input: HTMLInputElement) =>
    Effect.sync(() => {
      let entered = false;

      input.addEventListener("focus", () => {
        entered = true;
      });
      input.addEventListener("blur", () => {
        entered = false;
      });
      input.addEventListener("input", () => {
        entered = false;
      });
      input.addEventListener("click", () => {
        if (entered && input.selectionStart === input.selectionEnd) {
          input.select();
        }

        entered = false;
      });
    }).pipe(Effect.as(Component.noop))
);

/** The kit's number for the first day of the week. */
const weekStarts = { sunday: 0, monday: 1 } as const;

const DateTimeFieldProps = Schema.Struct({
  /** The date input's id, for the form's `<label for>`. */
  id: Schema.String,
  /** What it's for ("Start"): names the popup, the time and Clear. */
  label: Schema.String,
  value: Schema.String,
  /** The date input's text while there's no date. */
  placeholder: Schema.optional(Schema.String),
  /** The time a newly picked day gets when none is set yet. */
  defaultTime: Schema.optional(Schema.String),
  describedBy: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  invalid: Schema.optional(Schema.Boolean),
  /** Just the day (an all-day event's): the time input is left out and the time kept. */
  dateOnly: Schema.optional(Schema.Boolean),
  /** It always has a date and time: no Clear. */
  required: Schema.optional(Schema.Boolean),
  /** The first day of its weeks; the locale's when left out. */
  weekStart: Schema.optional(Schema.Literals(["monday", "sunday"])),
});

/** Whether dates here have the day before the month. */
const dayFirst = (() => {
  const parts = new Intl.DateTimeFormat(dateLocale)
    .formatToParts(0)
    .map(({ type }) => type);

  return parts.indexOf("day") < parts.indexOf("month");
})();

/** Whether `text` spells just these numbers (a day typed again as it was). */
const spells = (text: string, ...numbers: readonly (readonly number[])[]) => {
  const typed = (text.match(/\d+/gu) ?? []).map(Number);

  return (
    typed.length === numbers.length &&
    numbers.every((spellings) => spellings.some((n) => typed.includes(n)))
  );
};

const spellsDay = (text: string, day: string) => {
  const [year = 0, month = 0, date = 0] = day.split("-").map(Number);

  return spells(text, [year, year % 100], [month], [date]);
};

const spellsTime = (text: string, time: string) => {
  const [hour = 0, minutes = 0] = time.split(":").map(Number);

  return spells(text, [hour, hour % 12 || 12], [minutes]);
};

const DateTimeFieldMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  RequestedMonth: { month: Schema.DateTimeUtc },
  PickedDate: { date: Schema.NullOr(Schema.DateTimeUtc) },
  TypedDate: { text: Schema.String },
  /** Left the date, or pressed Enter in it. */
  FinishedDate: {},
  TypedTime: { text: Schema.String },
  /** Left the time, or pressed Enter in it. */
  FinishedTime: {},
  CommittedTime: { time: Schema.NullOr(TimeOfDay) },
  ClickedClear: {},
});

const DateTimeFieldEvents = UiSchema.TaggedEnum({
  Changed: { value: Schema.String },
});

const DateTimeFieldComponent = Html.component({
  name: "DateTimeField",
  props: DateTimeFieldProps,
  model: Schema.Struct({
    open: Schema.Boolean,
    month: Schema.DateTimeUtc,
    today: Schema.DateTimeUtc,
    /** What was typed as the date and the time since they were last taken. */
    dateText: Schema.String,
    timeText: Schema.String,
    /**
     * While a required value is "" because the date or the time typed can't
     * be read: the other half, which stays as it was.
     */
    half: Schema.Struct({
      day: Schema.NullOr(Schema.String),
      time: Schema.NullOr(Schema.String),
    }),
  }),
  message: DateTimeFieldMessage,
  events: DateTimeFieldEvents,
}).make({
  init: ({ props }) => {
    const today = todayHere();
    const parts = splitLocal(props.value);

    return {
      open: false,
      dateText: "",
      timeText: "",
      half: { day: null, time: null },
      today,
      month: firstOfMonth(parts === null ? today : dayOf(parts.day)),
    };
  },
  update: {
    // It opens on the month of the date it holds, else this month.
    RequestedOpen: ($) => {
      const parts = splitLocal($.props.value);

      return $.evolve({
        open: true,
        month: firstOfMonth(parts === null ? $.model.today : dayOf(parts.day)),
      });
    },
    RequestedClose: ($) => $.evolve({ open: false }),
    RequestedMonth: ($, { month }) => $.evolve({ month }),
    PickedDate: ($, { date }) => {
      const parts = splitLocal($.props.value) ?? $.model.half;

      if (date === null) {
        const cleared = $.evolve({
          dateText: "",
          half: { day: null, time: parts.time },
        });

        return $.props.value === ""
          ? cleared
          : cleared.emit(DateTimeFieldEvents.Changed({ value: "" }));
      }

      // A newly picked day keeps the time already chosen.
      const time = parts.time ?? $.props.defaultTime ?? "09:00";

      return $.evolve({ dateText: "" }).emit(
        DateTimeFieldEvents.Changed({
          value: `${DateTime.formatIsoDateUtc(date)}T${time}`,
        })
      );
    },
    TypedDate: ($, { text }) => $.evolve({ dateText: text }),
    // What the kit's field reads, it picks; "5/6" and "May 6" are read here.
    // The kit puts the old date back over what it can't read: a required field says it has none instead, or the
    // form would be saved with a date nobody typed.
    FinishedDate: ($) => {
      const text = $.model.dateText.trim();
      const parts = splitLocal($.props.value);

      const day = parseShortDate(text, {
        dayFirst,
        today: DateTime.formatIsoDateUtc($.model.today),
      });

      if (day !== null) {
        const time =
          (parts ?? $.model.half).time ?? $.props.defaultTime ?? "09:00";

        return $.evolve({ dateText: "" }).emit(
          DateTimeFieldEvents.Changed({ value: `${day}T${time}` })
        );
      }

      if (
        text === "" ||
        parts === null ||
        $.props.required !== true ||
        spellsDay(text, parts.day)
      ) {
        return $.evolve({ dateText: "" });
      }

      return $.evolve({
        dateText: "",
        half: { day: null, time: parts.time },
      }).emit(DateTimeFieldEvents.Changed({ value: "" }));
    },
    TypedTime: ($, { text }) => $.evolve({ timeText: text }),
    // "3pm" or "1530": what the kit's field reads itself, it commits.
    // What neither reads is as an unreadable date.
    FinishedTime: ($) => {
      const text = $.model.timeText.trim();
      const { day, time: had } = splitLocal($.props.value) ?? $.model.half;
      const time = parseShortTime(text);
      const done = $.evolve({ timeText: "" });

      if (day === null || text === "") return done;

      if (time !== null) {
        return done.emit(
          DateTimeFieldEvents.Changed({ value: `${day}T${time}` })
        );
      }

      return had === null || $.props.required !== true || spellsTime(text, had)
        ? done
        : $.evolve({ timeText: "", half: { day, time: null } }).emit(
            DateTimeFieldEvents.Changed({ value: "" })
          );
    },
    CommittedTime: ($, { time }) => {
      const parts = splitLocal($.props.value) ?? $.model.half;

      // A cleared time keeps the one it had: the day needs a time.
      if (parts.day === null || time === null) return $.model;

      return $.evolve({ timeText: "" }).emit(
        DateTimeFieldEvents.Changed({
          value: `${parts.day}T${time.slice(0, 5)}`,
        })
      );
    },
    ClickedClear: ($) => $.emit(DateTimeFieldEvents.Changed({ value: "" })),
  },
  view: (h, model) => {
    const { props } = h;
    const parts = splitLocal(props.value);
    const shown = parts ?? model.half;
    const disabled = props.disabled === true;
    const name = props.label.toLowerCase();

    return h.div.class("dt-field", props.invalid === true && "bad").children(
      DatePicker(h, {
        props: {
          locale: dateLocale,
          value: shown.day === null ? null : dayOf(shown.day),
          open: model.open,
          month: model.month,
          today: model.today,
          disabled,
          firstDayOfWeek:
            props.weekStart === undefined
              ? undefined
              : weekStarts[props.weekStart],
        },
        onEmit: {
          Picked: ({ date }) => DateTimeFieldMessage.PickedDate({ date }),
          RequestedOpen: () => DateTimeFieldMessage.RequestedOpen(),
          RequestedClose: () => DateTimeFieldMessage.RequestedClose(),
          RequestedMonth: ({ month }) =>
            DateTimeFieldMessage.RequestedMonth({ month }),
        },
        view: (picker) =>
          h.div.class("dt-date").children(
            picker
              .input(
                h.input
                  .class("dt-date-input")
                  .on("input", ({ value }) =>
                    DateTimeFieldMessage.TypedDate({ text: value })
                  )
                  .on("blur", DateTimeFieldMessage.FinishedDate())
                  .on("keydown", ({ key }) =>
                    key === "Enter"
                      ? DateTimeFieldMessage.FinishedDate()
                      : undefined
                  )
              )
              .id(props.id)
              .attrs({
                placeholder: props.placeholder ?? picker.pattern,
                "aria-describedby": props.describedBy,
                "aria-invalid": props.invalid === true ? "true" : undefined,
              }),
            picker
              .trigger(
                h.button.class("dt-trigger").attrs({
                  type: "button",
                  "aria-label": `Choose the ${name} date`,
                })
              )
              .children(Icon(h, CalendarDays)),
            picker.positioner(h.div.class("pop")).children(
              picker
                .popup(
                  h.div.class("menu dt-pop").attr("aria-label", props.label)
                )
                .children(
                  picker.root(h.div.class("cal")).children(
                    picker.months.map((month) =>
                      h.div.key(month.title).children(
                        h.div
                          .class("dt-head")
                          .children(
                            picker
                              .previous(
                                h.button
                                  .class("dt-step")
                                  .attr("aria-label", "Previous month")
                              )
                              .children(Icon(h, ChevronLeft)),
                            month
                              .heading(h.div.class("dt-title"))
                              .children(month.title),
                            picker
                              .next(
                                h.button
                                  .class("dt-step")
                                  .attr("aria-label", "Next month")
                              )
                              .children(Icon(h, ChevronRight))
                          ),
                        month.grid(h.table.class("dt-grid")).children(
                          h.thead.children(
                            h.tr.children(
                              picker.weekdays.map((day, index) =>
                                picker
                                  .weekday({
                                    element: h.th.key(day.long),
                                    index,
                                  })
                                  .attr("abbr", day.long)
                                  .children(day.short.slice(0, 2))
                              )
                            )
                          ),
                          h.tbody.children(
                            month.weeks.map((week, index) =>
                              h.tr.key(`week-${index}`).children(
                                week.map((date) =>
                                  month
                                    .cell({
                                      element: h.td.key(
                                        DateTime.formatIsoDateUtc(date)
                                      ),
                                      date,
                                    })
                                    .children(
                                      month
                                        .day({
                                          element: h.button.class("dt-day"),
                                          date,
                                        })
                                        .children(
                                          String(
                                            DateTime.getPartUtc(date, "day")
                                          )
                                        )
                                    )
                                )
                              )
                            )
                          )
                        )
                      )
                    )
                  )
                )
            )
          ),
      }),
      props.dateOnly !== true &&
        TimeField(h, {
          props: {
            locale: dateLocale,
            value: shown.time === null ? null : TimeOfDay.make(shown.time),
            // No day, no time: a time alone means nothing.
            disabled: disabled || shown.day === null,
          },
          onEmit: {
            Committed: ({ time }) =>
              DateTimeFieldMessage.CommittedTime({ time }),
          },
          view: (field) =>
            field
              .input(
                h.input
                  .class("dt-time-input")
                  .onMount(SelectOnFirstClick({}))
                  .on("input", ({ value }) =>
                    DateTimeFieldMessage.TypedTime({ text: value })
                  )
                  .on("blur", DateTimeFieldMessage.FinishedTime())
                  .on("keydown", ({ key }) =>
                    key === "Enter"
                      ? DateTimeFieldMessage.FinishedTime()
                      : undefined
                  )
              )
              .attrs({
                "aria-label": `${props.label} time`,
                placeholder: field.pattern,
              }),
        }),
      parts !== null &&
        props.dateOnly !== true &&
        props.required !== true &&
        h.button
          .class("dt-clear")
          .attrs({ type: "button", "aria-label": `Clear the ${name}` })
          .disabled(disabled)
          .on("click", DateTimeFieldMessage.ClickedClear())
          .children(Icon(h, X))
    );
  },
});

/**
 * A date and a time: the date typed or picked from a calendar popover, the
 * time typed (in the locale's spelling), both in this browser's time zone.
 * Empty shows `placeholder`, never a made-up date, and a set value can be
 * cleared unless it's `required`. The value is a `LocalDateTime` ("" for none); a newly picked day
 * keeps the time already chosen, else `defaultTime` (09:00).
 */
export const DateTimeField = <M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly id: string;
    readonly label: string;
    readonly value: LocalDateTime;
    readonly onChange: (value: LocalDateTime) => M;
    readonly placeholder?: string | undefined;
    readonly defaultTime?: string | undefined;
    readonly describedBy?: string | undefined;
    readonly disabled?: boolean | undefined;
    readonly invalid?: boolean | undefined;
    readonly dateOnly?: boolean | undefined;
    readonly required?: boolean | undefined;
    readonly weekStart?: "monday" | "sunday" | undefined;
  }
) =>
  DateTimeFieldComponent(h, {
    key: options.key,
    props: {
      id: options.id,
      label: options.label,
      value: options.value,
      placeholder: options.placeholder,
      defaultTime: options.defaultTime,
      describedBy: options.describedBy,
      disabled: options.disabled,
      invalid: options.invalid,
      dateOnly: options.dateOnly,
      required: options.required,
      weekStart: options.weekStart,
    },
    onEmit: {
      Changed: ({ value }) => options.onChange(value),
    },
  });
