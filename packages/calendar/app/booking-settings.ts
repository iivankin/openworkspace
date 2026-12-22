import {
  addToast,
  ConfirmDialog,
  CopyButton,
  DashedPrompt,
  EmptyState,
  FormDialog,
  Icon,
  LoadFailed,
  LoadingRows,
  PageHeader,
  SelectField,
  StepDialog,
  TextField,
} from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Switch, ToastProvider } from "effect/ui/kit";
import { CalendarClock, ExternalLink, Plus } from "lucide";

import type {
  Booking,
  BookingType,
  BookingTypeInput,
  Calendar,
} from "../shared/api";
import {
  CalendarClient,
  CancelBooking,
  CreateBookingType,
  DeleteBookingType,
  failureMessage,
  GetBookings,
  GetBookingTypes,
  GetCalendars,
  calendarsArgs,
  GetSenders,
  SavePreferences,
  UpdateBookingType,
} from "./api";
import { durationText, formatTime, toWall, whenText } from "./dates";

const dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const durations = [15, 20, 30, 45, 60, 90, 120];

const notices: readonly (readonly [number, string])[] = [
  [0, "No notice"],
  [60, "1 hour"],
  [120, "2 hours"],
  [240, "4 hours"],
  [1440, "1 day"],
  [2880, "2 days"],
  [10_080, "1 week"],
];

const horizons: readonly (readonly [number, string])[] = [
  [7, "1 week"],
  [14, "2 weeks"],
  [30, "30 days"],
  [60, "60 days"],
  [90, "90 days"],
  [180, "6 months"],
];

const breaks = [0, 5, 10, 15, 30, 60];

const caps: readonly (readonly [string, string])[] = [
  ["none", "No limit"],
  ...[1, 2, 3, 4, 5, 6, 8, 10].map(
    (count) =>
      [String(count), count === 1 ? "1 a day" : `${count} a day`] as const
  ),
];

/** "00:00" to "24:00" in half hours, for the hours fields. */
const times = Array.from({ length: 49 }, (_, index) => {
  const hours = Math.floor(index / 2);
  const value = `${String(hours).padStart(2, "0")}:${index % 2 === 0 ? "00" : "30"}`;
  const [h = 0, m = 0] = value.split(":").map(Number);

  return [
    value,
    value === "24:00" ? "Midnight" : formatTime(Date.UTC(1970, 0, 1, h, m)),
  ] as const;
});

const Draft = Schema.Struct({
  title: Schema.String,
  slug: Schema.String,
  /** Whether the person typed the link name (else it follows the title). */
  slugTouched: Schema.Boolean,
  description: Schema.String,
  location: Schema.String,
  duration: Schema.Number,
  days: Schema.Array(Schema.Boolean),
  from: Schema.String,
  to: Schema.String,
  /** Whether the days or hours were changed (else per-day hours made elsewhere stay). */
  hoursTouched: Schema.Boolean,
  notice: Schema.Number,
  horizon: Schema.Number,
  bufferAfter: Schema.Number,
  dailyCap: Schema.String,
  calendarId: Schema.String,
  mailboxId: Schema.String,
});

type Draft = typeof Draft.Type;

const Errors = Schema.Struct({
  title: Schema.NullOr(Schema.String),
  slug: Schema.NullOr(Schema.String),
  hours: Schema.NullOr(Schema.String),
});

const Model = Schema.Struct({
  draft: Draft,
  errors: Errors,
  handle: Schema.String,
  handleError: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

type Model = typeof Model.Type;

const DraftField = Schema.Literals([
  "title",
  "slug",
  "description",
  "location",
  "from",
  "to",
  "calendarId",
  "mailboxId",
  "dailyCap",
]);

const NumberField = Schema.Literals([
  "duration",
  "notice",
  "horizon",
  "bufferAfter",
]);

export const BookingSettingsMessage = UiSchema.TaggedEnum({
  ClickedOpen: { dialog: Schema.String },
  RequestedClose: {},
  UpdatedHandle: { value: Schema.String },
  SubmittedHandle: {},
  ChangedDraft: { field: DraftField, value: Schema.String },
  ChangedNumber: { field: NumberField, value: Schema.Number },
  ToggledDay: { index: Schema.Number },
  SubmittedType: {},
  ToggledEnabled: { id: Schema.String, enabled: Schema.Boolean },
  ConfirmedDeleteType: {},
  ConfirmedCancelBooking: {},
  Succeeded: { message: Schema.String },
  Failed: { message: Schema.String },
  FailedQuietly: { message: Schema.String },
});

type Msg = typeof BookingSettingsMessage.Type;

const slugOf = (title: string) =>
  title
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[^\w\s-]/gu, "")
    .replaceAll(/[\s_]+/gu, "-")
    .replaceAll(/-+/gu, "-")
    .replaceAll(/^-|-$/gu, "")
    .slice(0, 40);

function emptyDraft(calendarId: string) {
  return {
    title: "",
    slug: "",
    slugTouched: false,
    description: "",
    location: "",
    duration: 30,
    days: [true, true, true, true, true, false, false],
    from: "09:00",
    to: "17:00",
    hoursTouched: true,
    notice: 240,
    horizon: 30,
    bufferAfter: 0,
    dailyCap: "none",
    calendarId,
    mailboxId: "",
  };
}

function draftOf(type: BookingType) {
  const first = type.weekly.find((day) => day.length > 0)?.[0];

  return {
    title: type.title,
    slug: type.slug,
    slugTouched: true,
    description: type.description,
    location: type.location,
    duration: type.duration,
    days: type.weekly.map((day) => day.length > 0),
    from: first?.start ?? "09:00",
    to: first?.end ?? "17:00",
    hoursTouched: false,
    notice: type.notice,
    horizon: type.horizon,
    bufferAfter: type.bufferAfter,
    dailyCap: type.dailyCap === null ? "none" : String(type.dailyCap),
    calendarId: type.calendarId,
    mailboxId: type.mailboxId ?? "",
  };
}

/** "Mon–Fri, 9:00 – 17:00", or "Hours vary by day". */
function hoursText(weekly: BookingType["weekly"]) {
  const open = weekly
    .map((day, index) => ({ day, index }))
    .filter(({ day }) => day.length > 0);

  if (open.length === 0) return "No hours set";
  const first = open[0]?.day;

  const same = open.every(
    ({ day }) =>
      day.length === 1 &&
      first?.length === 1 &&
      day[0]?.start === first[0]?.start &&
      day[0]?.end === first[0]?.end
  );

  if (!same) return "Hours vary by day";
  const indexes = open.map(({ index }) => index);

  const run = indexes.every(
    (value, position) =>
      position === 0 || value === (indexes[position - 1] ?? 0) + 1
  );

  const days =
    run && indexes.length > 2
      ? `${dayNames[indexes[0] ?? 0]}–${dayNames[indexes.at(-1) ?? 0]}`
      : indexes.map((index) => dayNames[index]).join(", ");

  const [start = "", end = ""] = [first?.[0]?.start, first?.[0]?.end];

  const label = (value: string) =>
    times.find(([time]) => time === value)?.[1] ?? value;

  return `${days}, ${label(start)} – ${label(end)}`;
}

function openOf(dialog: string | null) {
  if (dialog === null) return null;
  const [kind, id = ""] = dialog.split(":");

  return { kind: kind ?? "", id };
}

/**
 * Settings → Booking pages: the person's link, the kinds of meeting people
 * can book on it (how long, which hours, how far ahead), and what was booked.
 */
export const BookingSettingsNoDeps = Html.component({
  name: "BookingSettings",
  props: Schema.Struct({
    dialog: Schema.NullOr(Schema.String),
    now: Schema.Number,
  }),
  model: Model,
  message: BookingSettingsMessage,
  queries: {
    types: { query: GetBookingTypes, args: () => calendarsArgs },
    bookings: { query: GetBookings, args: () => ({}) },
    calendars: { query: GetCalendars, args: () => calendarsArgs },
    senders: { query: GetSenders, args: () => ({}) },
  },
  restore: false,
}).make({
  init: () => ({
    draft: emptyDraft(""),
    errors: { title: null, slug: null, hours: null },
    handle: "",
    handleError: null,
    busy: false,
    error: null,
  }),
  update: {
    ClickedOpen: ($, { dialog }) => {
      const open = openOf(dialog);

      const types = AsyncResult.isSuccess($.queries.types)
        ? $.queries.types.value
        : null;

      const calendars = AsyncResult.isSuccess($.queries.calendars)
        ? $.queries.calendars.value
        : null;

      const senders = AsyncResult.isSuccess($.queries.senders)
        ? $.queries.senders.value.senders
        : [];

      const type = types?.types.find((item) => item.id === open?.id);

      const calendarId =
        calendars?.preferences.defaultCalendarId ??
        calendars?.calendars[0]?.id ??
        "";

      const draft =
        type === undefined
          ? {
              ...emptyDraft(calendarId),
              mailboxId: senders[0]?.mailboxId ?? "",
            }
          : draftOf(type);

      return $.evolve({
        draft,
        errors: { title: null, slug: null, hours: null },
        handle: types?.handle ?? "",
        handleError: null,
        busy: false,
        error: null,
      }).run(StepDialog.make({ dialog }).pipe(Command.asNoop));
    },
    RequestedClose: ($) =>
      $.model.busy
        ? $.model
        : $.run(StepDialog.make({ dialog: null }).pipe(Command.asNoop)),
    UpdatedHandle: ($, { value }) =>
      $.evolve({ handle: value.toLowerCase(), handleError: null }),
    SubmittedHandle: ($) => {
      const handle = $.model.handle.trim();

      if ($.model.busy) return $.model;

      if (!/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/u.test(handle)) {
        return $.evolve({
          handleError:
            "Use 3 to 40 lowercase letters, digits and dashes, not starting or ending with a dash",
        });
      }

      return $.evolve({ busy: true, error: null }).run(
        SavePreferences.make({ payload: { handle } }).pipe(
          Command.match({
            onSuccess: () =>
              BookingSettingsMessage.Succeeded({
                message: "Your booking link is saved",
              }),
            onFailure: (error) =>
              BookingSettingsMessage.Failed({ message: failureMessage(error) }),
          })
        )
      );
    },
    ChangedDraft: ($, { field, value }) => {
      const { draft } = $.model;

      const next =
        field === "title" && !draft.slugTouched
          ? { ...draft, title: value, slug: slugOf(value) }
          : field === "slug"
            ? { ...draft, slug: value.toLowerCase(), slugTouched: true }
            : field === "from" || field === "to"
              ? { ...draft, [field]: value, hoursTouched: true }
              : { ...draft, [field]: value };

      return $.evolve({
        draft: next,
        errors: {
          title: field === "title" ? null : $.model.errors.title,
          slug:
            field === "slug" || field === "title" ? null : $.model.errors.slug,
          hours:
            field === "from" || field === "to" ? null : $.model.errors.hours,
        },
      });
    },
    ChangedNumber: ($, { field, value }) =>
      $.evolve({ draft: { ...$.model.draft, [field]: value } }),
    ToggledDay: ($, { index }) =>
      $.evolve({
        draft: {
          ...$.model.draft,
          days: $.model.draft.days.map((on, position) =>
            position === index ? !on : on
          ),
          hoursTouched: true,
        },
        errors: { ...$.model.errors, hours: null },
      }),
    SubmittedType: ($) => {
      if ($.model.busy) return $.model;
      const { draft } = $.model;

      const errors = {
        title: draft.title.trim() === "" ? "Give the page a title" : null,
        slug: /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/u.test(draft.slug)
          ? null
          : "Use lowercase letters, digits and dashes",
        hours: draft.days.some(Boolean)
          ? draft.to <= draft.from
            ? "The end of the day must be after its start"
            : null
          : "Pick at least one day",
      };

      if (
        errors.title !== null ||
        errors.slug !== null ||
        errors.hours !== null
      ) {
        return $.evolve({ errors });
      }

      const open = openOf($.props.dialog);

      const types = AsyncResult.isSuccess($.queries.types)
        ? $.queries.types.value.types
        : [];

      const existing = types.find((item) => item.id === open?.id);

      const timeZone = AsyncResult.isSuccess($.queries.calendars)
        ? $.queries.calendars.value.preferences.timeZone
        : "UTC";

      // With no address to send from any more (mail was taken out), the form
      // shows no choice of one: the page stops emailing guests.
      const noSenders =
        AsyncResult.isSuccess($.queries.senders) &&
        $.queries.senders.value.senders.length === 0;

      const input: BookingTypeInput = {
        slug: draft.slug,
        title: draft.title,
        description: draft.description,
        location: draft.location,
        duration: draft.duration,
        interval:
          existing !== undefined && existing.duration === draft.duration
            ? existing.interval
            : Math.min(draft.duration, 30),
        bufferBefore: existing?.bufferBefore ?? 0,
        bufferAfter: draft.bufferAfter,
        notice: draft.notice,
        horizon: draft.horizon,
        dailyCap: draft.dailyCap === "none" ? null : Number(draft.dailyCap),
        weekly:
          existing !== undefined && !draft.hoursTouched
            ? existing.weekly
            : draft.days.map((on) =>
                on ? [{ start: draft.from, end: draft.to }] : []
              ),
        overrides: existing?.overrides ?? {},
        timeZone: existing?.timeZone ?? timeZone,
        calendarId: draft.calendarId,
        mailboxId: noSenders || draft.mailboxId === "" ? null : draft.mailboxId,
        enabled: existing?.enabled ?? true,
      };

      const done = (message: string) =>
        Command.match({
          onSuccess: () => BookingSettingsMessage.Succeeded({ message }),
          onFailure: (error: Parameters<typeof failureMessage>[0]) =>
            BookingSettingsMessage.Failed({ message: failureMessage(error) }),
        });

      const busy = $.evolve({ errors, busy: true, error: null });

      return existing === undefined
        ? busy.run(
            CreateBookingType.make({ payload: input }).pipe(
              done(`${input.title} is ready to book`)
            )
          )
        : busy.run(
            UpdateBookingType.make({
              params: { id: existing.id },
              payload: input,
            }).pipe(done("Booking page saved"))
          );
    },
    ToggledEnabled: ($, { id, enabled }) => {
      const type = AsyncResult.isSuccess($.queries.types)
        ? $.queries.types.value.types.find((item) => item.id === id)
        : undefined;

      if (type === undefined) return $.model;
      const { id: _id, url: _url, ...input } = type;

      return $.run(
        UpdateBookingType.make({
          params: { id },
          payload: { ...input, enabled },
        }).pipe(
          Command.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              BookingSettingsMessage.FailedQuietly({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    ConfirmedDeleteType: ($) => {
      const open = openOf($.props.dialog);

      if (open?.kind !== "delete-type" || $.model.busy) return $.model;

      return $.evolve({ busy: true }).run(
        DeleteBookingType.make({ params: { id: open.id } }).pipe(
          Command.match({
            onSuccess: () =>
              BookingSettingsMessage.Succeeded({
                message: "Booking page deleted",
              }),
            onFailure: (error) =>
              BookingSettingsMessage.Failed({ message: failureMessage(error) }),
          })
        )
      );
    },
    ConfirmedCancelBooking: ($) => {
      const open = openOf($.props.dialog);

      if (open?.kind !== "cancel-booking" || $.model.busy) return $.model;

      return $.evolve({ busy: true }).run(
        CancelBooking.make({ params: { id: open.id } }).pipe(
          Command.match({
            onSuccess: () =>
              BookingSettingsMessage.Succeeded({
                message: "Booking cancelled. The guest was told.",
              }),
            onFailure: (error) =>
              BookingSettingsMessage.Failed({ message: failureMessage(error) }),
          })
        )
      );
    },
    Succeeded: ($, { message }) =>
      $.evolve({ busy: false, error: null })
        .send(ToastProvider, addToast("booking", message))
        .run(StepDialog.make({ dialog: null }).pipe(Command.asNoop)),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    FailedQuietly: ($, { message }) =>
      $.send(ToastProvider, addToast("booking", message, "error")),
  },
  view: (h, model) => {
    const { props } = h;

    return h.div.class("settings-section cal-settings").children(
      PageHeader(
        h,
        "Booking pages",
        "Pages where anyone can pick a free time with you, without a back-and-forth."
      ),
      AsyncResult.match(h.queries.types, {
        onInitial: () => LoadingRows(h, 3),
        onFailure: () => LoadFailed(h, "your booking pages"),
        onSuccess: ({ value }) => {
          const calendars = AsyncResult.isSuccess(h.queries.calendars)
            ? h.queries.calendars.value
            : null;

          const timeZone = calendars?.preferences.timeZone ?? "UTC";

          return [
            linkCard(h, value.handle, value.base),
            typesList(h, value.types, value.handle !== null),
            bookingsList(h, h.queries.bookings, timeZone, props.now),
            dialogs(
              h,
              model,
              props.dialog,
              value.types,
              calendars?.calendars ?? [],
              AsyncResult.isSuccess(h.queries.senders)
                ? h.queries.senders.value.senders
                : [],
              AsyncResult.isSuccess(h.queries.bookings)
                ? h.queries.bookings.value.bookings
                : [],
              timeZone,
              value.base
            ),
          ];
        },
      })
    );
  },
});

function linkCard(h: Html.H<Msg>, handle: string | null, base: string) {
  if (handle === null) {
    return DashedPrompt(h, {
      title: "Choose your link. ",
      detail:
        "People book you at an address with your name in it, which you can share anywhere.",
      action: h.button
        .class("btn btn-primary btn-sm")
        .attr("type", "button")
        .on("click", BookingSettingsMessage.ClickedOpen({ dialog: "handle" }))
        .children("Choose a link"),
    });
  }

  const url = `${base}/${handle}`;

  return h.section.class("card3 cal-link-card").children(
    h.div.class("cal-link").children(
      h.div.class("grow").children(h.small("Your booking link"), h.code(url)),
      CopyButton(h, {
        key: "booking-link",
        props: { text: url, label: "Copy link" },
      }),
      h.a
        .class("link")
        .attrs({
          href: url,
          target: "_blank",
          rel: "noopener",
          "aria-label": "Open your booking page",
        })
        .children(Icon(h, ExternalLink)),
      h.button
        .class("link")
        .attr("type", "button")
        .on("click", BookingSettingsMessage.ClickedOpen({ dialog: "handle" }))
        .children("Change")
    )
  );
}

function typesList(
  h: Html.H<Msg>,
  types: readonly BookingType[],
  hasHandle: boolean
) {
  return h.div.children(
    h.div.class("cal-settings-head").children(
      h.h2.class("subhead").children("Meetings people can book"),
      h.button
        .class("btn btn-sm")
        .attr("type", "button")
        .on("click", BookingSettingsMessage.ClickedOpen({ dialog: "new-type" }))
        .children(Icon(h, Plus), h.span("New"))
    ),
    types.length === 0
      ? h.div.class("group").children(
          EmptyState(h, {
            icon: CalendarClock,
            title: "No meetings to book yet",
            detail:
              "Add one, such as a 30-minute intro call on weekdays from 9 to 5. Guests see only the times you're free.",
          })
        )
      : h.ul
          .class("group cal-rows")
          .attr("aria-label", "Meetings people can book")
          .children(
            types.map((type) =>
              h.li
                .key(type.id)
                .class("row")
                .children(
                  h.div
                    .class("grow")
                    .children(
                      h.b(type.title),
                      h.small(
                        `${durationText(type.duration)} · ${hoursText(type.weekly)}${type.enabled ? "" : " · Off"}`
                      )
                    ),
                  h.div.class("row-trail").children(
                    hasHandle &&
                      type.url !== null &&
                      CopyButton(h, {
                        key: `copy-${type.id}`,
                        props: {
                          text: type.url,
                          label: `Copy link to ${type.title}`,
                        },
                      }),
                    h.button
                      .class("link")
                      .attrs({
                        type: "button",
                        "aria-label": `Edit ${type.title}`,
                      })
                      .on(
                        "click",
                        BookingSettingsMessage.ClickedOpen({
                          dialog: `type:${type.id}`,
                        })
                      )
                      .children("Edit"),
                    h.button
                      .class("link link-danger")
                      .attrs({
                        type: "button",
                        "aria-label": `Delete ${type.title}`,
                      })
                      .on(
                        "click",
                        BookingSettingsMessage.ClickedOpen({
                          dialog: `delete-type:${type.id}`,
                        })
                      )
                      .children("Delete"),
                    Switch(h, {
                      props: { checked: type.enabled, disabled: false },
                      onToggle: ({ checked }) =>
                        BookingSettingsMessage.ToggledEnabled({
                          id: type.id,
                          enabled: checked,
                        }),
                      view: (parts) =>
                        parts
                          .root(
                            h.button
                              .class("switch switch-sm")
                              .attr("aria-label", `Bookable: ${type.title}`)
                          )
                          .children(parts.thumb(h.span.class("thumb"))),
                    })
                  )
                )
            )
          )
  );
}

function bookingsList(
  h: Html.H<Msg>,
  result: AsyncResult.AsyncResult<
    { readonly bookings: readonly Booking[] },
    unknown
  >,
  timeZone: string,
  now: number
) {
  return h.div.children(
    h.h2.class("subhead").children("Coming up"),
    AsyncResult.match(result, {
      onInitial: () => LoadingRows(h, 2),
      onFailure: () => LoadFailed(h, "what was booked"),
      onSuccess: ({ value }) => {
        const upcoming = value.bookings.filter((booking) => booking.end > now);

        return upcoming.length === 0
          ? h.p
              .class("card-note cal-none")
              .children(
                "Nothing booked yet. What guests book shows here and on your calendar."
              )
          : h.ul
              .class("group cal-rows")
              .attr("aria-label", "Bookings coming up")
              .children(
                upcoming.map((booking) =>
                  h.li
                    .key(booking.id)
                    .class("row")
                    .children(
                      h.div.class("grow").children(
                        h.b(`${booking.guestName} · ${booking.typeTitle}`),
                        h.small(
                          whenText(
                            {
                              start: toWall(booking.start, timeZone),
                              end: toWall(booking.end, timeZone),
                            },
                            false
                          )
                        ),
                        booking.notes !== "" &&
                          h.small
                            .class("cal-booking-notes")
                            .children(`“${booking.notes}”`)
                      ),
                      h.div.class("row-trail").children(
                        h.a
                          .class("link")
                          .attr("href", `mailto:${booking.guestEmail}`)
                          .children("Email"),
                        h.button
                          .class("link link-danger")
                          .attrs({
                            type: "button",
                            "aria-label": `Cancel ${booking.guestName}'s booking`,
                          })
                          .on(
                            "click",
                            BookingSettingsMessage.ClickedOpen({
                              dialog: `cancel-booking:${booking.id}`,
                            })
                          )
                          .children("Cancel")
                      )
                    )
                )
              );
      },
    })
  );
}

function select<T extends string | number>(
  h: Html.H<Msg>,
  key: string,
  label: string,
  value: T,
  options: readonly (readonly [T, string])[],
  onPick: (value: T) => Msg,
  help?: string
) {
  return h.div.class("f").children(
    h.label.class("l").attr("for", h.id(key)).children(label),
    SelectField(h, {
      key,
      id: h.id(key),
      labelled: true,
      label,
      describedBy: help === undefined ? undefined : h.id(`${key}-help`),
      value: String(value),
      options: options.map(([option, text]) => [String(option), text] as const),
      onPick: (picked) => {
        const found = options.find(([option]) => String(option) === picked);

        return onPick(found === undefined ? value : found[0]);
      },
    }),
    help !== undefined &&
      h.span
        .class("help")
        .attr("id", h.id(`${key}-help`))
        .children(help)
  );
}

/** A heading over a few of the editor's fields, with a line on what they do. */
const section = (h: Html.H<Msg>, title: string, detail?: string) =>
  h.div
    .class("cal-form-head")
    .children(
      h.h3.children(title),
      detail !== undefined && h.p.class("help").children(detail)
    );

function dialogs(
  h: Html.H<Msg>,
  model: Model,
  dialog: string | null,
  types: readonly BookingType[],
  calendars: readonly Calendar[],
  senders: readonly { readonly mailboxId: string; readonly address: string }[],
  bookings: readonly Booking[],
  timeZone: string,
  base: string
) {
  const open = openOf(dialog);
  const type = types.find((item) => item.id === open?.id);
  const booking = bookings.find((item) => item.id === open?.id);
  const close = BookingSettingsMessage.RequestedClose();
  const { draft, errors } = model;
  const editing = open?.kind === "type" && type !== undefined;

  return h.div.class("cal-dialogs").children(
    FormDialog(h, {
      key: "handle",
      open: open?.kind === "handle",
      title: "Your booking link",
      detail: "Changing it breaks links you've already shared.",
      submit: model.busy ? "Saving…" : "Save link",
      busy: model.busy,
      error: model.error,
      onSubmit: BookingSettingsMessage.SubmittedHandle(),
      onCancel: close,
      fields: h.div.class("fields").children(
        TextField(h, {
          key: "handle",
          label: "Link",
          value: model.handle,
          error: model.handleError,
          help: `${base}/${model.handle || "your-name"}`,
          autocomplete: "off",
          onUpdate: (value) => BookingSettingsMessage.UpdatedHandle({ value }),
        })
      ),
    }),
    FormDialog(h, {
      key: "type",
      open: open?.kind === "new-type" || editing,
      title: editing ? "Edit booking page" : "New booking page",
      detail:
        "A page where guests pick a free time with you. Bookings land on your calendar.",
      submit: model.busy ? "Saving…" : editing ? "Save" : "Add",
      busy: model.busy,
      error: model.error,
      onSubmit: BookingSettingsMessage.SubmittedType(),
      onCancel: close,
      fields: h.div.class("fields cal-fields").children(
        section(h, "About this meeting"),
        TextField(h, {
          key: "title",
          label: "Title",
          value: draft.title,
          error: errors.title,
          placeholder: "Intro call",
          onUpdate: (value) =>
            BookingSettingsMessage.ChangedDraft({ field: "title", value }),
        }),
        h.div.class("f").children(
          h.label
            .class("l")
            .attr("for", h.id("description"))
            .children("Description"),
          h.textarea
            .attrs({
              id: h.id("description"),
              rows: "3",
              maxlength: "2000",
              placeholder: "What the meeting is for, and anything to prepare.",
              "aria-describedby": h.id("description-help"),
            })
            .value(draft.description)
            .on("input", ({ value }) =>
              BookingSettingsMessage.ChangedDraft({
                field: "description",
                value,
              })
            ),
          h.span
            .class("help")
            .attr("id", h.id("description-help"))
            .children("Shown on the booking page. Optional.")
        ),
        h.div.class("cal-two").children(
          select(
            h,
            "duration",
            "Duration",
            draft.duration,
            (durations.includes(draft.duration)
              ? durations
              : [...durations, draft.duration].sort((a, b) => a - b)
            ).map((minutes) => [minutes, durationText(minutes)] as const),
            (value) =>
              BookingSettingsMessage.ChangedNumber({ field: "duration", value })
          ),
          TextField(h, {
            key: "location",
            label: "Location",
            value: draft.location,
            placeholder: "Video link, phone or address",
            onUpdate: (value) =>
              BookingSettingsMessage.ChangedDraft({ field: "location", value }),
          })
        ),
        TextField(h, {
          key: "slug",
          label: "Page address",
          value: draft.slug,
          error: errors.slug,
          help: `${base}/${model.handle || "your-name"}/${draft.slug || "intro-call"}`,
          autocomplete: "off",
          onUpdate: (value) =>
            BookingSettingsMessage.ChangedDraft({ field: "slug", value }),
        }),
        section(
          h,
          "When guests can book",
          `Your hours, in ${(type?.timeZone ?? timeZone).replaceAll("_", " ")}. Guests see them in their own time zone, minus what's already on your calendar.`
        ),
        h.div.class("f", errors.hours !== null && "bad").children(
          h.span.class("l").attr("id", h.id("days")).children("Days"),
          h.div
            .class("cal-days-pick")
            .attrs({ role: "group", "aria-labelledby": h.id("days") })
            .children(
              dayNames.map((name, index) =>
                h.button
                  .key(name)
                  .attrs({
                    type: "button",
                    "aria-pressed":
                      draft.days[index] === true ? "true" : "false",
                  })
                  .on("click", BookingSettingsMessage.ToggledDay({ index }))
                  .children(name)
              )
            ),
          !draft.hoursTouched &&
            type !== undefined &&
            hoursText(type.weekly) === "Hours vary by day" &&
            h.span
              .class("help")
              .children(
                "Its hours differ by day. Changing the days or hours here sets the same hours for each."
              ),
          errors.hours !== null &&
            h.span.class("err").attr("role", "alert").children(errors.hours)
        ),
        h.div.class("cal-two").children(
          select(h, "from", "From", draft.from, times.slice(0, -1), (value) =>
            BookingSettingsMessage.ChangedDraft({ field: "from", value })
          ),
          select(h, "to", "To", draft.to, times.slice(1), (value) =>
            BookingSettingsMessage.ChangedDraft({ field: "to", value })
          )
        ),
        section(h, "Limits"),
        h.div.class("cal-two").children(
          select(
            h,
            "notice",
            "Minimum notice",
            draft.notice,
            withValue(notices, draft.notice, durationText),
            (value) =>
              BookingSettingsMessage.ChangedNumber({ field: "notice", value }),
            "No bookings sooner than this."
          ),
          select(
            h,
            "horizon",
            "How far ahead",
            draft.horizon,
            withValue(horizons, draft.horizon, (days) => `${days} days`),
            (value) =>
              BookingSettingsMessage.ChangedNumber({ field: "horizon", value }),
            "No bookings later than this."
          )
        ),
        h.div.class("cal-two").children(
          select(
            h,
            "buffer",
            "Break after",
            draft.bufferAfter,
            withValue(
              breaks.map(
                (minutes) =>
                  [
                    minutes,
                    minutes === 0 ? "No break" : durationText(minutes),
                  ] as const
              ),
              draft.bufferAfter,
              durationText
            ),
            (value) =>
              BookingSettingsMessage.ChangedNumber({
                field: "bufferAfter",
                value,
              }),
            "Kept free after each meeting."
          ),
          select(
            h,
            "cap",
            "Max per day",
            draft.dailyCap,
            withValue(caps, draft.dailyCap, (count) => `${count} a day`),
            (value) =>
              BookingSettingsMessage.ChangedDraft({ field: "dailyCap", value }),
            "Bookings from this page."
          )
        ),
        section(h, "After someone books"),
        select(
          h,
          "calendar",
          "Add to calendar",
          draft.calendarId,
          calendars.map((calendar) => [calendar.id, calendar.name] as const),
          (value) =>
            BookingSettingsMessage.ChangedDraft({ field: "calendarId", value })
        ),
        // Without an address to send from (no mail), guests get no email.
        senders.length > 0 &&
          select(
            h,
            "sender",
            "Send emails from",
            draft.mailboxId,
            [
              ["", "Don't email guests"],
              ...senders.map(
                (sender) => [sender.mailboxId, sender.address] as const
              ),
            ],
            (value) =>
              BookingSettingsMessage.ChangedDraft({
                field: "mailboxId",
                value,
              }),
            "Guests get the invitation, and any change or cancellation, from this address."
          )
      ),
    }),
    ConfirmDialog(h, {
      key: "delete-type",
      open: open?.kind === "delete-type" && type !== undefined,
      title: `Delete “${type?.title ?? "booking page"}”?`,
      detail:
        "Its link stops working. Past bookings stay on your calendar; upcoming ones must be cancelled or moved first.",
      confirm: "Delete page",
      danger: true,
      busy: model.busy,
      error: model.error,
      onConfirm: BookingSettingsMessage.ConfirmedDeleteType(),
      onCancel: close,
    }),
    ConfirmDialog(h, {
      key: "cancel-booking",
      open: open?.kind === "cancel-booking" && booking !== undefined,
      title: `Cancel ${booking?.guestName ?? "the"}'s booking?`,
      detail:
        "It leaves your calendar. A guest who was emailed the invitation is emailed that it's cancelled.",
      confirm: "Cancel booking",
      danger: true,
      busy: model.busy,
      error: model.error,
      onConfirm: BookingSettingsMessage.ConfirmedCancelBooking(),
      onCancel: close,
    })
  );
}

/** A select's choices with the current value among them, made elsewhere or not. */
function withValue<T extends string | number>(
  options: readonly (readonly [T, string])[],
  value: T,
  label: (value: T) => string
) {
  return options.some(([option]) => option === value)
    ? options
    : [...options, [value, label(value)] as const];
}

export const BookingSettings = BookingSettingsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetBookingTypes.layer,
      GetBookings.layer,
      GetCalendars.layer,
      GetSenders.layer,
      SavePreferences.layer,
      CreateBookingType.layer,
      UpdateBookingType.layer,
      DeleteBookingType.layer,
      CancelBooking.layer
    ).pipe(
      Layer.provideMerge(CalendarClient.layer),
      Layer.merge(StepDialog.layer)
    )
  )
);
