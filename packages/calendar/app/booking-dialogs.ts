import {
  addToast,
  ConfirmDialog,
  FormDialog,
  SelectField,
  StepDialog,
  TextField,
} from "@open-workspace/core/ui";
import { Layer, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { RadioGroup, ToastProvider } from "effect/ui/kit";

import {
  Booking,
  BookingType,
  Calendar,
  Hosting,
  TeamBookingType,
} from "../shared/api";
import { HOST_ADDRESS } from "../shared/module";
import {
  CalendarClient,
  CancelBooking,
  CreateBookingType,
  CreateTeamBookingType,
  DeleteBookingType,
  DeleteTeamBookingType,
  failureMessage,
  UpdateBookingType,
  UpdateTeamBookingType,
} from "./api";
import { durationText, formatTime } from "./dates";
import { zoneOptions } from "./zones";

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

/** Who takes a meeting on a team's page, as its form and its list say it. */
export const hostingChoices: readonly {
  readonly value: Hosting;
  readonly label: string;
  readonly detail: string;
}[] = [
  {
    value: "any",
    label: "Whoever is free",
    detail:
      "Guests see every time at least one host is free. The meeting goes on that host's calendar, and hosts get an equal share.",
  },
  {
    value: "all",
    label: "Everyone together",
    detail:
      "Guests see only the times all hosts are free. The meeting goes on the team's calendar.",
  },
];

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
  /** The zone the hours are in. */
  timeZone: Schema.String,
  notice: Schema.Number,
  horizon: Schema.Number,
  bufferAfter: Schema.Number,
  dailyCap: Schema.String,
  /** A person's page: the calendar its meetings go on. */
  calendarId: Schema.String,
  mailboxId: Schema.String,
  /** A team's page: who takes the meeting, and its hosts (null: everyone). */
  hosting: Hosting,
  hostIds: Schema.NullOr(Schema.Array(Schema.String)),
});

type Draft = typeof Draft.Type;

const Errors = Schema.Struct({
  title: Schema.NullOr(Schema.String),
  slug: Schema.NullOr(Schema.String),
  hours: Schema.NullOr(Schema.String),
  hosts: Schema.NullOr(Schema.String),
});

const Model = Schema.Struct({
  draft: Draft,
  /** What it opened with. */
  opened: Draft,
  errors: Errors,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

const DraftField = Schema.Literals([
  "title",
  "slug",
  "description",
  "location",
  "from",
  "to",
  "timeZone",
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

const BookingDialogMessage = UiSchema.TaggedEnum({
  RequestedClose: {},
  ChangedDraft: { field: DraftField, value: Schema.String },
  ChangedNumber: { field: NumberField, value: Schema.Number },
  ToggledDay: { index: Schema.Number },
  PickedHosting: { hosting: Hosting },
  ToggledHost: { userId: Schema.String, on: Schema.Boolean },
  SubmittedType: {},
  ConfirmedDeleteType: {},
  ConfirmedCancelBooking: {},
  Succeeded: { message: Schema.String },
  Failed: { message: Schema.String },
});

type Msg = typeof BookingDialogMessage.Type;

const Props = Schema.Struct({
  /** `new-type`, `type:<id>`, `delete-type:<id>` or `cancel-booking:<id>`. */
  dialog: Schema.String,
  /** Whose pages: the person's own, or a team's. */
  owner: Schema.Union([
    Schema.Struct({
      kind: Schema.tag("person"),
      types: Schema.Array(BookingType),
      calendars: Schema.Array(Calendar),
      defaultCalendarId: Schema.NullOr(Schema.String),
      bookings: Schema.Array(Booking),
    }),
    Schema.Struct({
      kind: Schema.tag("team"),
      teamId: Schema.String,
      types: Schema.Array(TeamBookingType),
      /** Who can host. */
      people: Schema.Array(
        Schema.Struct({ id: Schema.String, name: Schema.String })
      ),
    }),
  ]),
  handle: Schema.String,
  base: Schema.String,
  /** The zone a new page's hours are in. */
  timeZone: Schema.String,
  /** The addresses its emails can go out from; null when they couldn't be loaded, or there's no mail. */
  senders: Schema.NullOr(
    Schema.Array(
      Schema.Struct({ mailboxId: Schema.String, address: Schema.String })
    )
  ),
});

type Props = typeof Props.Type;

const slugOf = (title: string) =>
  title
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[^\w\s-]/gu, "")
    .replaceAll(/[\s_]+/gu, "-")
    .replaceAll(/-+/gu, "-")
    .replace(/^-/u, "")
    .slice(0, 40)
    .replace(/-$/u, "");

function emptyDraft(calendarId: string, timeZone: string) {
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
    timeZone,
    notice: 240,
    horizon: 30,
    bufferAfter: 0,
    dailyCap: "none",
    calendarId,
    mailboxId: "",
    hosting: "any" as const,
    hostIds: null,
  };
}

function draftOf(type: BookingType | TeamBookingType) {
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
    timeZone: type.timeZone,
    notice: type.notice,
    horizon: type.horizon,
    bufferAfter: type.bufferAfter,
    dailyCap: type.dailyCap === null ? "none" : String(type.dailyCap),
    calendarId: "calendarId" in type ? type.calendarId : "",
    mailboxId: type.mailboxId ?? "",
    hosting: "hosting" in type ? type.hosting : ("any" as const),
    hostIds: "hostIds" in type ? type.hostIds : null,
  };
}

/** "Mon–Fri, 9:00 – 17:00", or "Hours vary by day". */
export function hoursText(weekly: BookingType["weekly"]) {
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

const breaksLinks = "Changing it breaks links you've already shared.";

function openOf(dialog: string) {
  const [kind, id = ""] = dialog.split(":");

  return { kind, id };
}

/** The page a dialog is about, if there is one. */
function typeOf({ dialog, owner }: Props) {
  const { id } = openOf(dialog);

  return owner.kind === "team"
    ? owner.types.find((item) => item.id === id)
    : owner.types.find((item) => item.id === id);
}

/** What the editor starts from: the page it's for, or a new one. */
function initialDraft(props: Props) {
  const { owner, senders, timeZone } = props;
  const type = typeOf(props);

  if (type !== undefined) return draftOf(type);
  const first = senders?.[0]?.mailboxId;

  return owner.kind === "team"
    ? {
        ...emptyDraft("", timeZone),
        // A team with no address of its own: from whoever hosts.
        mailboxId: senders === null ? "" : (first ?? HOST_ADDRESS),
      }
    : {
        ...emptyDraft(
          owner.defaultCalendarId ?? owner.calendars[0]?.id ?? "",
          timeZone
        ),
        mailboxId: first ?? "",
      };
}

/**
 * The dialog the address names, of Settings → Booking pages or a team's page
 * in Administration. The page mounts one per `?dialog=` (its key), once what
 * it starts from is loaded: its form begins from the props and goes with it.
 */
export const BookingDialogNoDeps = Html.component({
  name: "BookingDialog",
  props: Props,
  model: Model,
  message: BookingDialogMessage,
  restore: false,
}).make({
  init: ({ props }) => ({
    draft: initialDraft(props),
    opened: initialDraft(props),
    errors: { title: null, slug: null, hours: null, hosts: null },
    busy: false,
    error: null,
  }),
  update: {
    RequestedClose: ($) =>
      $.model.busy
        ? $.model
        : $.run(StepDialog.make({ dialog: null }).pipe(Command.asNoop)),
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
          hosts: $.model.errors.hosts,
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
    PickedHosting: ($, { hosting }) =>
      $.evolve({ draft: { ...$.model.draft, hosting } }),
    ToggledHost: ($, { userId, on }) => {
      const { owner } = $.props;

      if (owner.kind !== "team") return $.model;
      const { hostIds } = $.model.draft;

      const picked = owner.people.flatMap(({ id }) =>
        (id === userId ? on : (hostIds?.includes(id) ?? true)) ? [id] : []
      );

      return $.evolve({
        draft: {
          ...$.model.draft,
          // All of them is everyone, whoever joins later too.
          hostIds: picked.length === owner.people.length ? null : picked,
        },
        errors: { ...$.model.errors, hosts: null },
      });
    },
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
        hosts: draft.hostIds?.length === 0 ? "Pick at least one person" : null,
      };

      if (Object.values(errors).some((error) => error !== null)) {
        return $.evolve({ errors });
      }

      const { owner } = $.props;
      const existing = typeOf($.props);

      // With no address to send from any more (mail was taken out), the form
      // shows no choice of one: the page stops emailing guests.
      const noSenders =
        owner.kind === "person" && $.props.senders?.length === 0;

      const rules = {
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
        timeZone: draft.timeZone,
        mailboxId: noSenders || draft.mailboxId === "" ? null : draft.mailboxId,
        enabled: existing?.enabled ?? true,
      };

      const done = (message: string) =>
        Command.match({
          onSuccess: () => BookingDialogMessage.Succeeded({ message }),
          onFailure: (error: Parameters<typeof failureMessage>[0]) =>
            BookingDialogMessage.Failed({ message: failureMessage(error) }),
        });

      const busy = $.evolve({ errors, busy: true, error: null });

      const ready = `${rules.title} is ready to book`;

      if (owner.kind === "team") {
        const { teamId } = owner;

        const payload = {
          ...rules,
          hosting: draft.hosting,
          hostIds: draft.hostIds,
        };

        return existing === undefined
          ? busy.run(
              CreateTeamBookingType.make({ params: { teamId }, payload }).pipe(
                done(ready)
              )
            )
          : busy.run(
              UpdateTeamBookingType.make({
                params: { teamId, id: existing.id },
                payload,
              }).pipe(done("Booking page saved"))
            );
      }

      const input = { ...rules, calendarId: draft.calendarId };

      return existing === undefined
        ? busy.run(CreateBookingType.make({ payload: input }).pipe(done(ready)))
        : busy.run(
            UpdateBookingType.make({
              params: { id: existing.id },
              payload: input,
            }).pipe(done("Booking page saved"))
          );
    },
    ConfirmedDeleteType: ($) => {
      const open = openOf($.props.dialog);

      if (open.kind !== "delete-type" || $.model.busy) return $.model;

      const { owner } = $.props;
      const busy = $.evolve({ busy: true });

      const deleted = Command.match({
        onSuccess: () =>
          BookingDialogMessage.Succeeded({ message: "Booking page deleted" }),
        onFailure: (error: Parameters<typeof failureMessage>[0]) =>
          BookingDialogMessage.Failed({ message: failureMessage(error) }),
      });

      return owner.kind === "team"
        ? busy.run(
            DeleteTeamBookingType.make({
              params: { teamId: owner.teamId, id: open.id },
            }).pipe(deleted)
          )
        : busy.run(
            DeleteBookingType.make({ params: { id: open.id } }).pipe(deleted)
          );
    },
    ConfirmedCancelBooking: ($) => {
      const open = openOf($.props.dialog);

      if (open.kind !== "cancel-booking" || $.model.busy) return $.model;

      return $.evolve({ busy: true }).run(
        CancelBooking.make({ params: { id: open.id } }).pipe(
          Command.match({
            onSuccess: () =>
              BookingDialogMessage.Succeeded({
                message: "Booking cancelled",
              }),
            onFailure: (error) =>
              BookingDialogMessage.Failed({ message: failureMessage(error) }),
          })
        )
      );
    },
    Succeeded: ($, { message }) =>
      $.evolve({ busy: false, error: null })
        .send(ToastProvider, addToast("booking", message))
        .run(StepDialog.make({ dialog: null }).pipe(Command.asNoop)),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) => {
    const { dialog, owner, base, handle } = h.props;
    const open = openOf(dialog);
    const type = typeOf(h.props);
    const team = owner.kind === "team";

    const booking = team
      ? undefined
      : owner.bookings.find((item) => item.id === open.id);

    const senders = [
      ...(h.props.senders ?? []).map(
        (sender) => [sender.mailboxId, sender.address] as const
      ),
      ...(team && h.props.senders !== null
        ? [[HOST_ADDRESS, "The host's own address"] as const]
        : []),
    ];

    const close = BookingDialogMessage.RequestedClose();
    const { draft, errors } = model;
    const editing = open.kind === "type" && type !== undefined;

    return h.div.class("cal-dialogs").children(
      FormDialog(h, {
        key: "type",
        open: open.kind === "new-type" || editing,
        title: editing ? "Edit booking page" : "New booking page",
        detail: team
          ? "A page where guests pick a free time with the team."
          : "A page where guests pick a free time with you. Bookings land on your calendar.",
        submit: model.busy ? "Saving…" : editing ? "Save" : "Add",
        busy: model.busy,
        unsaved: JSON.stringify(draft) !== JSON.stringify(model.opened),
        error: model.error,
        onSubmit: BookingDialogMessage.SubmittedType(),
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
              BookingDialogMessage.ChangedDraft({ field: "title", value }),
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
                placeholder:
                  "What the meeting is for, and anything to prepare.",
                "aria-describedby": h.id("description-help"),
              })
              .value(draft.description)
              .on("input", ({ value }) =>
                BookingDialogMessage.ChangedDraft({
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
                BookingDialogMessage.ChangedNumber({ field: "duration", value })
            ),
            TextField(h, {
              key: "location",
              label: "Location",
              value: draft.location,
              placeholder: "Video link, phone or address",
              onUpdate: (value) =>
                BookingDialogMessage.ChangedDraft({ field: "location", value }),
            })
          ),
          TextField(h, {
            key: "slug",
            label: "Page link",
            value: draft.slug,
            error: errors.slug,
            prefix: `${base.replace(/^https?:\/\//u, "")}/${handle}/`,
            placeholder: "intro-call",
            help:
              type !== undefined && draft.slug !== type.slug
                ? breaksLinks
                : undefined,
            autocomplete: "off",
            verbatim: true,
            onUpdate: (value) =>
              BookingDialogMessage.ChangedDraft({ field: "slug", value }),
          }),
          owner.kind === "team" && hostFields(h, model, owner.people),
          section(
            h,
            "When guests can book",
            team
              ? "The team's hours. Guests see them in their own time zone, minus what's already on the hosts' calendars."
              : "Your hours. Guests see them in their own time zone, minus what's already on your calendar."
          ),
          h.div.class("f", errors.hours !== null && "bad").children(
            h.span.class("l").attr("id", h.id("days")).children("Days"),
            h.div
              .class("cal-days-pick")
              .attrs({
                role: "group",
                "aria-labelledby": h.id("days"),
                // Where Save goes on an error, also the hours' beside it.
                "aria-invalid": errors.hours === null ? undefined : "true",
                "aria-describedby": h.id("hours-error"),
              })
              .children(
                dayNames.map((name, index) =>
                  h.button
                    .key(name)
                    .attrs({
                      type: "button",
                      "aria-pressed":
                        draft.days[index] === true ? "true" : "false",
                    })
                    .on("click", BookingDialogMessage.ToggledDay({ index }))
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
              h.span
                .class("err")
                .attrs({ id: h.id("hours-error"), role: "alert" })
                .children(errors.hours)
          ),
          h.div.class("cal-two").children(
            select(h, "from", "From", draft.from, times.slice(0, -1), (value) =>
              BookingDialogMessage.ChangedDraft({ field: "from", value })
            ),
            select(h, "to", "To", draft.to, times.slice(1), (value) =>
              BookingDialogMessage.ChangedDraft({ field: "to", value })
            )
          ),
          select(
            h,
            "zone",
            "Time zone",
            draft.timeZone,
            zoneOptions(draft.timeZone),
            (value) =>
              BookingDialogMessage.ChangedDraft({ field: "timeZone", value })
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
                BookingDialogMessage.ChangedNumber({ field: "notice", value }),
              "No bookings sooner than this."
            ),
            select(
              h,
              "horizon",
              "How far ahead",
              draft.horizon,
              withValue(horizons, draft.horizon, (days) => `${days} days`),
              (value) =>
                BookingDialogMessage.ChangedNumber({ field: "horizon", value }),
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
                BookingDialogMessage.ChangedNumber({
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
                BookingDialogMessage.ChangedDraft({ field: "dailyCap", value }),
              "Bookings from this page."
            )
          ),
          (!team || senders.length > 0) && section(h, "After someone books"),
          owner.kind === "person" &&
            select(
              h,
              "calendar",
              "Add to calendar",
              draft.calendarId,
              owner.calendars.map(
                (calendar) => [calendar.id, calendar.name] as const
              ),
              (value) =>
                BookingDialogMessage.ChangedDraft({
                  field: "calendarId",
                  value,
                })
            ),
          // Without an address to send from (no mail), guests get no email.
          senders.length > 0 &&
            select(
              h,
              "sender",
              "Send emails from",
              draft.mailboxId,
              [["", "Don't email guests"], ...senders],
              (value) =>
                BookingDialogMessage.ChangedDraft({
                  field: "mailboxId",
                  value,
                }),
              "Guests get the invitation, and any change or cancellation, from this address."
            )
        ),
      }),
      ConfirmDialog(h, {
        key: "delete-type",
        open: open.kind === "delete-type" && type !== undefined,
        title: `Delete “${type?.title ?? "booking page"}”?`,
        detail: `Its link stops working. Past bookings stay on ${team ? "the calendar they're on" : "your calendar"}; upcoming ones must be cancelled or moved first.`,
        confirm: "Delete page",
        danger: true,
        busy: model.busy,
        error: model.error,
        onConfirm: BookingDialogMessage.ConfirmedDeleteType(),
        onCancel: close,
      }),
      ConfirmDialog(h, {
        key: "cancel-booking",
        open: open.kind === "cancel-booking" && booking !== undefined,
        title: `Cancel ${booking?.guestName ?? "the"}'s booking?`,
        detail:
          "It leaves your calendar. A guest who was emailed the invitation is emailed that it's cancelled.",
        confirm: "Cancel booking",
        cancel: "Keep booking",
        danger: true,
        busy: model.busy,
        error: model.error,
        onConfirm: BookingDialogMessage.ConfirmedCancelBooking(),
        onCancel: close,
      })
    );
  },
});

/** A team's page: who takes the meeting, and which of its people. */
function hostFields(
  h: Html.H<Msg>,
  { draft, errors, busy }: typeof Model.Type,
  people: readonly { readonly id: string; readonly name: string }[]
) {
  return [
    section(h, "Who takes the meeting").id(h.id("hosting")),
    RadioGroup(h, {
      key: "hosting",
      props: {
        value: draft.hosting,
        items: hostingChoices.map(({ value }) => ({ value })),
        disabled: busy,
      },
      onEmit: {
        Picked: ({ value }) =>
          BookingDialogMessage.PickedHosting({
            hosting: value === "all" ? "all" : "any",
          }),
      },
      view: (group) =>
        group
          .root(
            h.div.class("radio-cards").attr("aria-labelledby", h.id("hosting"))
          )
          .children(
            hostingChoices.map((item) =>
              group
                .radio({
                  element: h.button.key(item.value).class("radio-card"),
                  value: item.value,
                })
                .children(h.b(item.label), h.small(item.detail))
            )
          ),
    }),
    h.div.class("f", errors.hosts !== null && "bad").children(
      h.span.class("l").id(h.id("hosts")).children("Hosts"),
      people.length > 0 &&
        h.div
          .class("group cal-hosts")
          .attrs({
            role: "group",
            "aria-labelledby": h.id("hosts"),
            // Where Save goes on an error.
            "aria-invalid": errors.hosts === null ? undefined : "true",
            "aria-describedby": h.id("hosts-help"),
          })
          .children(
            people.map((person) =>
              h.label
                .key(person.id)
                .class("cal-host")
                .children(
                  h.input
                    .attrs({ type: "checkbox" })
                    .checked(draft.hostIds?.includes(person.id) ?? true)
                    .on("change", ({ checked }) =>
                      BookingDialogMessage.ToggledHost({
                        userId: person.id,
                        on: checked,
                      })
                    ),
                  h.span(person.name)
                )
            )
          ),
      errors.hosts === null
        ? h.span
            .class("help")
            .id(h.id("hosts-help"))
            .children(
              people.length === 0
                ? "No one on the team has an active account yet, so guests see no times."
                : draft.hostIds === null
                  ? "Everyone on the team, and whoever joins it."
                  : "Only the people you picked."
            )
        : h.span
            .class("err")
            .attrs({ id: h.id("hosts-help"), role: "alert" })
            .children(errors.hosts)
    ),
  ];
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

export const BookingDialog = BookingDialogNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      CreateBookingType.layer,
      UpdateBookingType.layer,
      DeleteBookingType.layer,
      CancelBooking.layer,
      CreateTeamBookingType.layer,
      UpdateTeamBookingType.layer,
      DeleteTeamBookingType.layer
    ).pipe(
      Layer.provideMerge(CalendarClient.layer),
      Layer.merge(StepDialog.layer)
    )
  )
);
