import {
  DateTimeField,
  FormDialog,
  SelectField,
  TextField,
} from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Switch } from "effect/ui/kit";

import { Calendar, Occurrence } from "../shared/api";
import type { EventInput } from "../shared/api";
import {
  defaultBusy,
  defaultReminders,
  keptReminders,
  MAX_DESCRIPTION,
} from "../shared/module";
import { DAY_MS, isoDate, parseIsoDate } from "../shared/time";
import {
  CalendarClient,
  CreateEvent,
  failureMessage,
  GetSenders,
  UpdateEvent,
} from "./api";
import {
  dayOf,
  fromWall,
  localValue,
  parseLocal,
  reminderText,
  toWall,
  wallOf,
} from "./dates";
import { presetFrom, presetOf, repeatOptions, ruleOf } from "./repeat";
import { scopeOptions, scopesFor } from "./scopes";

const reminderChoices = [0, 5, 10, 15, 30, 60, 1440] as const;

/** Reminders as the form's choice: the first of them. */
const reminderValue = ([first]: readonly number[]) => String(first ?? "none");

const Values = Schema.Struct({
  title: Schema.String,
  /** "2026-12-24T09:00" in the person's zone; an all-day event's end is its last day. */
  start: Schema.String,
  end: Schema.String,
  allDay: Schema.Boolean,
  repeat: Schema.String,
  calendarId: Schema.String,
  location: Schema.String,
  guests: Schema.String,
  /** "none", or minutes before. */
  reminder: Schema.String,
  description: Schema.String,
  busy: Schema.Boolean,
  mailboxId: Schema.String,
  scope: Schema.Literals(["this", "following", "all"]),
  notify: Schema.Boolean,
});

type Values = typeof Values.Type;

const Errors = Schema.Struct({
  title: Schema.NullOr(Schema.String),
  end: Schema.NullOr(Schema.String),
  guests: Schema.NullOr(Schema.String),
});

const EditorModel = Schema.Struct({
  values: Values,
  /** The times a timed event had before "All day": into its day, and how long. */
  clock: Schema.Struct({ at: Schema.Number, length: Schema.Number }),
  errors: Errors,
  saving: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

const Field = Schema.Literals([
  "title",
  "start",
  "end",
  "repeat",
  "calendarId",
  "location",
  "guests",
  "reminder",
  "description",
  "mailboxId",
  "scope",
]);

export const EventEditorMessage = UiSchema.TaggedEnum({
  Changed: { field: Field, value: Schema.String },
  ToggledAllDay: { checked: Schema.Boolean },
  ToggledBusy: { checked: Schema.Boolean },
  ToggledNotify: { checked: Schema.Boolean },
  Submitted: {},
  Cancelled: {},
  SucceededSave: {},
  FailedSave: { message: Schema.String },
});

type Msg = typeof EventEditorMessage.Type;

export const EventEditorEvents = UiSchema.TaggedEnum({
  Saved: { message: Schema.String },
  RequestedClose: {},
});

const EventEditorProps = Schema.Struct({
  open: Schema.Boolean,
  /** The occurrence being changed; null for a new event. */
  occurrence: Schema.NullOr(Occurrence),
  /** A new event's start (a wall number) and whether it is all day. */
  start: Schema.Number,
  allDay: Schema.Boolean,
  timeZone: Schema.String,
  calendars: Schema.Array(Calendar),
  defaultCalendarId: Schema.NullOr(Schema.String),
  weekStart: Schema.Literals(["monday", "sunday"]),
});

type Props = typeof EventEditorProps.Type;

const HOUR_MS = 3_600_000;

const isoDay = (value: string) => value.slice(0, 10);

function initialValues(props: Props) {
  const { occurrence } = props;

  const calendarId =
    occurrence?.calendarId ??
    props.defaultCalendarId ??
    props.calendars[0]?.id ??
    "";

  if (occurrence === null) {
    const end = props.allDay ? props.start : props.start + HOUR_MS;

    return {
      title: "",
      start: localValue(props.start),
      end: localValue(end),
      allDay: props.allDay,
      repeat: "none",
      calendarId,
      location: "",
      guests: "",
      reminder: reminderValue(defaultReminders(props.allDay)),
      description: "",
      busy: defaultBusy(props.allDay),
      mailboxId: "",
      scope: "this",
      notify: true,
    } satisfies Values;
  }

  const wall = wallOf(occurrence, props.timeZone);

  return {
    title: occurrence.title,
    start: localValue(wall.start),
    end: localValue(occurrence.allDay ? wall.end - DAY_MS : wall.end),
    allDay: occurrence.allDay,
    repeat: presetOf(occurrence.rrule, dayOf(wall.start)),
    calendarId,
    location: occurrence.location,
    guests: occurrence.attendees.map((guest) => guest.address).join(", "),
    reminder: reminderValue(occurrence.reminders),
    description: occurrence.description,
    busy: occurrence.busy,
    mailboxId: occurrence.organizer?.mailboxId ?? "",
    scope: occurrence.occurrence === null ? "all" : "this",
    notify: true,
  } satisfies Values;
}

const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

const guestList = (value: string) =>
  value
    .split(/[\s,;]+/u)
    .map((part) => part.trim().replaceAll(/^<|>$/gu, ""))
    .filter((part) => part !== "");

/** Someone else's invitation: only where it sits and how it reminds can change. */
const isInvitation = (occurrence: Occurrence | null) =>
  occurrence !== null && occurrence.answer !== null;

/**
 * What a save of `occurrence` can change, as the scope picked says, and
 * the scope it sends. The form and the save both read it: a field the
 * save won't take is never one the form lets the person change.
 */
function reachOf(occurrence: Occurrence | null, scope: Values["scope"]) {
  // Someone else's invitation: only where it sits and how it reminds, all of it.
  if (isInvitation(occurrence)) {
    return {
      scope: "all",
      picksScope: false,
      details: false,
      repeat: false,
      calendar: true,
    } as const;
  }

  if (scopesFor(occurrence, "change").length === 0) {
    return {
      scope: "all",
      picksScope: false,
      details: true,
      repeat: true,
      calendar: true,
    } as const;
  }

  // One occurrence never repeats, and stays on its series' calendar.
  const one = scope === "this";

  return {
    scope,
    picksScope: true,
    details: true,
    repeat: !one,
    calendar: !one,
  } as const;
}

/** The values the form shows and a save sends: what can't change keeps what it had. */
function effectiveValues(values: Values, props: Props) {
  const reach = reachOf(props.occurrence, values.scope);

  if (reach.repeat && reach.calendar) return values;
  const before = initialValues(props);

  return {
    ...values,
    repeat: reach.repeat ? values.repeat : before.repeat,
    calendarId: reach.calendar ? values.calendarId : before.calendarId,
  };
}

/** The times the values say, as instants, or why they don't add up. */
function timesOf(values: Values, timeZone: string) {
  if (values.allDay) {
    const first = parseIsoDate(isoDay(values.start));
    const last = parseIsoDate(isoDay(values.end));

    if (first === null) return { error: "Choose the day it starts" } as const;

    if (last === null) return { error: "Choose the day it ends" } as const;

    if (last < first) {
      return { error: "The last day can't be before the first" } as const;
    }

    return { start: first, end: last + DAY_MS, day: first } as const;
  }

  const start = parseLocal(values.start);
  const end = parseLocal(values.end);

  if (start === null) return { error: "Choose when it starts" } as const;

  if (end === null) return { error: "Choose when it ends" } as const;

  if (end <= start) {
    return { error: "The end must be after the start" } as const;
  }

  return {
    start: fromWall(start, timeZone),
    end: fromWall(end, timeZone),
    day: dayOf(start),
  } as const;
}

function check(values: Values, props: Props) {
  const times = timesOf(values, props.timeZone);

  // An invitation's guests aren't the person's to correct.
  const bad = isInvitation(props.occurrence)
    ? undefined
    : guestList(values.guests).find((address) => !ADDRESS.test(address));

  return {
    title:
      values.title.trim() === "" && !isInvitation(props.occurrence)
        ? "Give the event a title"
        : null,
    end: "error" in times ? times.error : null,
    guests: bad === undefined ? null : `“${bad}” isn't an email address`,
  };
}

/** Moving the start keeps the length the event had. */
function movedStart(values: Values, value: string) {
  if (values.allDay) {
    const before = parseIsoDate(isoDay(values.start));
    const after = parseIsoDate(isoDay(value));
    const end = parseIsoDate(isoDay(values.end));

    if (before === null || after === null || end === null) {
      return { ...values, start: value };
    }

    return {
      ...values,
      start: value,
      end: `${isoDate(end + (after - before))}T00:00`,
    };
  }

  const before = parseLocal(values.start);
  const after = parseLocal(value);
  const end = parseLocal(values.end);

  if (before === null || after === null || end === null) {
    return { ...values, start: value };
  }

  return { ...values, start: value, end: localValue(end + (after - before)) };
}

function inputOf(
  values: Values,
  props: Props,
  times: { start: number; end: number; day: number },
  /** Where invitations go out from when none was picked: the first address the person sends from. */
  sender: string | null
) {
  const { occurrence } = props;

  // An event keeps the zone it repeats in (one made abroad, or brought by an
  // app): the form shows the person's times, which are the same instants.
  // Picking another repeat makes the rule the person's, in their zone.
  const initialRepeat =
    occurrence === null
      ? null
      : presetOf(
          occurrence.rrule,
          dayOf(wallOf(occurrence, props.timeZone).start)
        );

  const timeZone =
    occurrence !== null && !values.allDay && values.repeat === initialRepeat
      ? occurrence.timeZone
      : props.timeZone;

  // The start's day where it repeats: "every week on Monday" there.
  const day = values.allDay ? times.day : dayOf(toWall(times.start, timeZone));

  const known = new Map(
    (occurrence?.attendees ?? []).map((guest) => [
      guest.address.toLowerCase(),
      guest.name,
    ])
  );

  const guests = guestList(values.guests).map((address) => ({
    address,
    name: known.get(address.toLowerCase()) ?? null,
  }));

  const original = occurrence?.reminders ?? [];
  // Someone else's: its words and guests stay the organizer's, and may be
  // more than the person's own events take.
  const own = !isInvitation(occurrence);

  const reminders =
    values.reminder === "none"
      ? []
      : // Unchanged keeps every reminder it had (an imported event's several).
        occurrence !== null && String(original[0]) === values.reminder
        ? original
        : [Number(values.reminder)];

  return {
    calendarId: values.calendarId,
    title: values.title,
    description: own ? values.description : undefined,
    location: own ? values.location : undefined,
    start: times.start,
    end: times.end,
    allDay: values.allDay,
    timeZone,
    rrule: ruleOf(presetFrom(values.repeat), day, occurrence?.rrule ?? null),
    busy: values.busy,
    reminders,
    guests: own ? guests : undefined,
    mailboxId:
      guests.length === 0 || !own
        ? null
        : values.mailboxId === ""
          ? sender
          : values.mailboxId,
  } satisfies EventInput;
}

/**
 * The event form, in a dialog: a new event, or changes to one (with which
 * occurrences of a series they apply to). Saves it and tells the page.
 */
export const EventEditorNoDeps = Html.component({
  name: "EventEditor",
  props: EventEditorProps,
  model: EditorModel,
  message: EventEditorMessage,
  events: EventEditorEvents,
  queries: { senders: { query: GetSenders, args: () => ({}) } },
  restore: false,
}).make({
  init: ({ props }) => ({
    values: initialValues(props),
    // One made or opened all-day: 9 to 10, once it isn't.
    clock: { at: 9 * HOUR_MS, length: HOUR_MS },
    errors: { title: null, end: null, guests: null },
    saving: false,
    error: null,
  }),
  update: {
    Changed: ($, { field, value }) => {
      const values =
        field === "start"
          ? movedStart($.model.values, value)
          : { ...$.model.values, [field]: value };

      return $.evolve({
        values,
        // A fixed field loses its error as it's fixed; new ones wait for Save.
        errors: {
          title: field === "title" ? null : $.model.errors.title,
          end: field === "start" || field === "end" ? null : $.model.errors.end,
          guests: field === "guests" ? null : $.model.errors.guests,
        },
      });
    },
    ToggledAllDay: ($, { checked }) => {
      const { values } = $.model;
      const start = isoDay(values.start);
      const starts = parseLocal(values.start);
      const ends = parseLocal(values.end);

      const clock =
        checked && !values.allDay && starts !== null && ends !== null
          ? { at: starts - dayOf(starts), length: ends - starts }
          : $.model.clock;

      // The times it had, on the day it's on now.
      const timed = (parseIsoDate(start) ?? dayOf($.props.start)) + clock.at;

      // One until midnight is over by the next day.
      const end =
        ends === null || values.allDay || isoDay(values.end) === start
          ? isoDay(values.end)
          : isoDay(localValue(ends - 60_000));

      return $.evolve({
        clock,
        values: {
          ...values,
          allDay: checked,
          start: checked ? `${start}T00:00` : localValue(timed),
          end: checked ? `${end}T00:00` : localValue(timed + clock.length),
          busy: defaultBusy(checked),
          reminder: reminderValue(
            keptReminders(checked, {
              allDay: values.allDay,
              reminders:
                values.reminder === "none" ? [] : [Number(values.reminder)],
            })
          ),
        },
        errors: { ...$.model.errors, end: null },
      });
    },
    ToggledBusy: ($, { checked }) =>
      $.evolve({ values: { ...$.model.values, busy: checked } }),
    ToggledNotify: ($, { checked }) =>
      $.evolve({ values: { ...$.model.values, notify: checked } }),
    Cancelled: ($) =>
      $.model.saving ? $.model : $.emit(EventEditorEvents.RequestedClose()),
    Submitted: ($) => {
      if ($.model.saving) return $.model;
      const { values } = $.model;
      const errors = check(values, $.props);

      if (
        errors.title !== null ||
        errors.end !== null ||
        errors.guests !== null
      ) {
        return $.evolve({ errors });
      }

      const times = timesOf(values, $.props.timeZone);

      if ("error" in times) return $.evolve({ errors });

      const sender = AsyncResult.match($.queries.senders, {
        onInitial: () => null,
        onFailure: () => null,
        onSuccess: ({ value }) => value.senders[0]?.mailboxId ?? null,
      });

      const input = inputOf(
        effectiveValues(values, $.props),
        $.props,
        times,
        sender
      );

      const { occurrence } = $.props;
      const { notify } = values;

      const outcome = Command.match({
        onSuccess: () => EventEditorMessage.SucceededSave(),
        onFailure: (error: Parameters<typeof failureMessage>[0]) =>
          EventEditorMessage.FailedSave({ message: failureMessage(error) }),
      });

      const saving = $.evolve({ errors, saving: true, error: null });

      return occurrence === null
        ? saving.run(
            CreateEvent.make({ payload: { ...input, notify } }).pipe(outcome)
          )
        : saving.run(
            UpdateEvent.make({
              params: { id: occurrence.eventId },
              payload: {
                ...input,
                scope: reachOf(occurrence, values.scope).scope,
                occurrence: occurrence.occurrence,
                notify,
              },
            }).pipe(outcome)
          );
    },
    SucceededSave: ($) =>
      $.evolve({ saving: false }).emit(
        EventEditorEvents.Saved({
          message: $.props.occurrence === null ? "Event added" : "Event saved",
        })
      ),
    FailedSave: ($, { message }) => $.evolve({ saving: false, error: message }),
  },
  view: (h, model) => {
    const { props } = h;
    const { errors } = model;
    const reach = reachOf(props.occurrence, model.values.scope);
    const values = effectiveValues(model.values, props);
    const invitation = !reach.details;
    const guests = guestList(values.guests);
    const hadGuests = (props.occurrence?.attendees.length ?? 0) > 0;
    const day = parseIsoDate(isoDay(values.start)) ?? dayOf(props.start);

    const senders = AsyncResult.match(h.queries.senders, {
      onInitial: () => [],
      onFailure: () => [],
      onSuccess: ({ value }) => value.senders,
    });

    // Guests are invited by mail: without an address to send from (a
    // workspace without mail), only an event that has some shows them.
    const canInvite =
      hadGuests ||
      !AsyncResult.isSuccess(h.queries.senders) ||
      senders.length > 0;

    // Changes go out from the address the event has, or the first one there is.
    const canEmail =
      senders.length > 0 ||
      (props.occurrence?.organizer?.mailboxId ?? null) !== null;

    return FormDialog(h, {
      key: "event-editor",
      open: props.open,
      title: props.occurrence === null ? "New event" : "Edit event",
      detail: invitation
        ? "Only the organizer can change its time, place and guests."
        : undefined,
      submit: model.saving
        ? "Saving…"
        : props.occurrence === null
          ? guests.length > 0
            ? "Add and invite"
            : "Add event"
          : "Save",
      busy: model.saving,
      error: model.error,
      onSubmit: EventEditorMessage.Submitted(),
      onCancel: EventEditorMessage.Cancelled(),
      fields: h.div.class("fields cal-fields").children(
        // First, as it says which of the fields below can change.
        reach.picksScope &&
          select(
            h,
            "scope",
            "Apply the changes to",
            values.scope,
            scopeOptions(props.occurrence, "change"),
            "scope"
          ),
        !invitation &&
          TextField(h, {
            key: "title",
            label: "Title",
            value: values.title,
            error: errors.title,
            onUpdate: (value) =>
              EventEditorMessage.Changed({ field: "title", value }),
          }),
        !invitation &&
          h.div.class("cal-form-when").children(
            h.div.class("f", errors.end !== null && "bad").children(
              h.label
                .class("l")
                .attr("for", h.id("start"))
                .children(values.allDay ? "First day" : "Starts"),
              DateTimeField(h, {
                key: "start",
                id: h.id("start"),
                label: values.allDay ? "First day" : "Start",
                value: values.start,
                dateOnly: values.allDay,
                required: true,
                weekStart: props.weekStart,
                onChange: (value) =>
                  EventEditorMessage.Changed({ field: "start", value }),
              })
            ),
            h.div.class("f", errors.end !== null && "bad").children(
              h.label
                .class("l")
                .attr("for", h.id("end"))
                .children(values.allDay ? "Last day" : "Ends"),
              DateTimeField(h, {
                key: "end",
                id: h.id("end"),
                label: values.allDay ? "Last day" : "End",
                value: values.end,
                dateOnly: values.allDay,
                required: true,
                weekStart: props.weekStart,
                invalid: errors.end !== null,
                describedBy: h.id("end-error"),
                onChange: (value) =>
                  EventEditorMessage.Changed({ field: "end", value }),
              }),
              errors.end !== null &&
                h.span
                  .class("err")
                  .attr("id", h.id("end-error"))
                  .children(errors.end)
            ),
            toggle(h, "all-day", "All day", values.allDay, (checked) =>
              EventEditorMessage.ToggledAllDay({ checked })
            )
          ),
        reach.details &&
          select(
            h,
            "repeat",
            "Repeat",
            values.repeat,
            repeatOptions(day, props.occurrence?.rrule ?? null),
            "repeat",
            !reach.repeat
          ),
        select(
          h,
          "calendar",
          "Calendar",
          values.calendarId,
          props.calendars.map(
            (calendar) => [calendar.id, calendar.name] as const
          ),
          "calendarId",
          !reach.calendar
        ),
        !invitation &&
          TextField(h, {
            key: "location",
            label: "Location",
            value: values.location,
            placeholder: "A room, an address, or a video call link",
            onUpdate: (value) =>
              EventEditorMessage.Changed({ field: "location", value }),
          }),
        !invitation &&
          canInvite &&
          TextField(h, {
            key: "guests",
            label: "Guests",
            value: values.guests,
            type: "email",
            error: errors.guests,
            placeholder: "Email addresses, separated by commas",
            help:
              guests.length > 0
                ? "They get an invitation by email and can answer from any calendar."
                : undefined,
            onUpdate: (value) =>
              EventEditorMessage.Changed({ field: "guests", value }),
          }),
        !invitation &&
          guests.length > 0 &&
          senders.length > 1 &&
          select(
            h,
            "sender",
            "Send invitations from",
            values.mailboxId === ""
              ? (senders[0]?.mailboxId ?? "")
              : values.mailboxId,
            senders.map(
              (sender) => [sender.mailboxId, sender.address] as const
            ),
            "mailboxId"
          ),
        select(
          h,
          "reminder",
          "Reminder",
          values.reminder,
          [
            ["none", "No reminder"],
            ...reminderChoices.map(
              (minutes) => [String(minutes), reminderText(minutes)] as const
            ),
            ...(reminderChoices.some(
              (minutes) => String(minutes) === values.reminder
            ) || values.reminder === "none"
              ? []
              : [
                  [
                    values.reminder,
                    reminderText(Number(values.reminder)),
                  ] as const,
                ]),
          ],
          "reminder"
        ),
        toggle(h, "busy", "Show me as busy", values.busy, (checked) =>
          EventEditorMessage.ToggledBusy({ checked })
        ),
        !invitation &&
          h.div.class("f").children(
            h.label
              .class("l")
              .attr("for", h.id("description"))
              .children("Description"),
            h.textarea
              .attrs({
                id: h.id("description"),
                rows: "3",
                maxlength: String(MAX_DESCRIPTION),
              })
              .value(values.description)
              .on("input", ({ value }) =>
                EventEditorMessage.Changed({ field: "description", value })
              )
          ),
        !invitation &&
          (guests.length > 0 || hadGuests) &&
          canEmail &&
          toggle(
            h,
            "notify",
            props.occurrence === null
              ? "Email the invitations"
              : "Email the guests about the changes",
            values.notify,
            (checked) => EventEditorMessage.ToggledNotify({ checked })
          )
      ),
    });
  },
});

function select(
  h: Html.H<Msg>,
  key: string,
  label: string,
  value: string,
  options: readonly (readonly [string, string])[],
  field: typeof Field.Type,
  disabled = false
) {
  return h.div.class("f").children(
    h.label.class("l").attr("for", h.id(key)).children(label),
    SelectField(h, {
      key,
      id: h.id(key),
      labelled: true,
      label,
      value,
      options,
      disabled,
      onPick: (picked) => EventEditorMessage.Changed({ field, value: picked }),
    })
  );
}

function toggle(
  h: Html.H<Msg>,
  key: string,
  label: string,
  checked: boolean,
  onToggle: (checked: boolean) => Msg
) {
  return Switch(h, {
    props: { checked, disabled: false },
    onToggle: ({ checked: next }) => onToggle(next),
    view: (parts) =>
      h.label
        .key(key)
        .class("cal-toggle")
        .children(
          parts
            .root(h.button.class("switch switch-sm").attr("aria-label", label))
            .children(parts.thumb(h.span.class("thumb"))),
          h.span(label)
        ),
  });
}

export const EventEditor = EventEditorNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetSenders.layer, CreateEvent.layer, UpdateEvent.layer).pipe(
      Layer.provideMerge(CalendarClient.layer)
    )
  )
);
