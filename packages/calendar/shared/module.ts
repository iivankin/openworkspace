import type {
  PermissionDefinition,
  WebhookEventDeclaration,
} from "@open-workspace/core/shared";

/**
 * The calendar's id, repeated by its three parts: `Calendar()` (its
 * migrations are recorded under it, so it never changes), the Worker's
 * `WorkspaceModule.name` and the browser's `ClientModule.name`.
 */
export const CALENDAR_MODULE = "calendar";

/** Where the app lives in the browser. */
export const CALENDAR_PATH = "/calendar";

/** Public booking pages, served by the Worker without the app. */
export const BOOKING_PATH = "/book";

/** What a team's booking page emails its guests from, in place of a mailbox: the host's own address. */
export const HOST_ADDRESS = "host";

/** Subscription feeds (`/calendar-feeds/<token>.ics`), read by phones and other calendars. */
export const FEED_PATH = "/calendar-feeds";

/** CalDAV (RFC 4791): calendars for apps that sync, found from /.well-known/caldav. */
export const CALDAV_PATH = "/caldav";

/** Configuration profiles (`/calendar-profile/<token>`) that set CalDAV up on an iPhone, iPad or Mac. */
export const PROFILE_PATH = "/calendar-profile";

/** Every minute: reminders go out on time. */
export const REMINDER_CRON = "* * * * *";

/** Lets a member set up teams' calendars and booking pages and delete someone's calendar data, on the team's and the person's page in Administration, and import calendars for others (the `import` CLI). */
export const MANAGE_CALENDARS = "manage_calendars";

/** The OAuth scope that hands an app MANAGE_CALENDARS. */
export const MANAGE_CALENDARS_SCOPE = "admin.calendars";

export const calendarPermissions: PermissionDefinition[] = [
  {
    id: MANAGE_CALENDARS,
    label: "Manage calendars",
    description:
      "Set up a team's calendar and booking pages, import calendars for others, and delete someone's calendar data.",
    scope: MANAGE_CALENDARS_SCOPE,
  },
];

export const CALENDAR_READ_SCOPE = "calendar.read";
export const CALENDAR_WRITE_SCOPE = "calendar.write";

/** What an app (an MCP client) may do with the person's calendar. */
export const calendarOauthScopes = {
  group: "calendar",
  title: "Calendar",
  scopes: [
    {
      id: CALENDAR_READ_SCOPE,
      label: "See your calendars and events",
      byDefault: true,
    },
    { id: CALENDAR_WRITE_SCOPE, label: "Add and change events as you" },
  ],
};

export const EVENT_CREATED_EVENT = "calendar.event_created";
export const BOOKING_CREATED_EVENT = "calendar.booking_created";
export const BOOKING_CANCELLED_EVENT = "calendar.booking_cancelled";

export const calendarWebhookEvents = {
  [EVENT_CREATED_EVENT]: {
    label: "Event added",
    description:
      "When someone adds an event to their calendar or their team's, with its time and guests.",
  },
  [BOOKING_CREATED_EVENT]: {
    label: "Time booked",
    description:
      "When a guest books time on someone's or a team's booking page, with the guest, the hosts and the time.",
  },
  [BOOKING_CANCELLED_EVENT]: {
    label: "Booking cancelled",
    description: "When a guest or their host cancels a booking.",
  },
} satisfies Record<string, WebhookEventDeclaration>;

/** Colors a calendar can have, by the class the app draws it with. */
export const calendarColors = [
  "c1",
  "c2",
  "c3",
  "c4",
  "c5",
  "c6",
  "c7",
  "c8",
] as const;

export type CalendarColor = (typeof calendarColors)[number];

export const eventStatuses = ["confirmed", "tentative", "cancelled"] as const;

export type EventStatus = (typeof eventStatuses)[number];

/** How a change to one occurrence of a series applies. */
export const editScopes = ["this", "following", "all"] as const;

export type EditScope = (typeof editScopes)[number];

/** A guest's answer, as iTIP spells it. */
export const attendeeStatuses = [
  "NEEDS-ACTION",
  "ACCEPTED",
  "TENTATIVE",
  "DECLINED",
] as const;

export type AttendeeStatus = (typeof attendeeStatuses)[number];

/** A guest's status as a file or a row has it; anything unknown is "NEEDS-ACTION". */
export const attendeeStatusOf = (value: string | null | undefined) =>
  attendeeStatuses.find((status) => status === value) ?? "NEEDS-ACTION";

/** What an invitee can answer from an invitation. */
export const invitationAnswers = ["ACCEPTED", "TENTATIVE", "DECLINED"] as const;

export type InvitationAnswer = (typeof invitationAnswers)[number];

export const MAX_CALENDARS = 30;
export const MAX_TITLE = 200;
export const MAX_DESCRIPTION = 8000;
export const MAX_LOCATION = 500;
export const MAX_GUESTS = 50;
export const MAX_REMINDERS = 5;

/** Four weeks: the furthest ahead a reminder can be. */
export const MAX_REMINDER_MINUTES = 40_320;

/** The latest a reminder of an all-day event comes, as minutes before its midnight: 23:59 on the day. */
export const MIN_REMINDER_MINUTES = -1439;

/** Whether an event makes the person busy unless told: an all-day one (a birthday, a holiday) leaves the day bookable. */
export const defaultBusy = (allDay: boolean) => !allDay;

/** What an event reminds of unless told: ten minutes before; an all-day one nothing, as that's late the evening before. */
export const defaultReminders = (allDay: boolean) => (allDay ? [] : [10]);

/** The reminders an event can have: after its start only an all-day one's ("on the day at 9:00"). */
export const fittingReminders = (
  allDay: boolean,
  reminders: readonly number[]
) => reminders.filter((minutes) => allDay || minutes >= 0);

/**
 * The reminders of an event that's changed with no word of them. One made
 * all-day or timed starts over if it had what such an event starts with, or
 * one only an all-day event has; any other was picked, and stays.
 */
export function keptReminders(
  allDay: boolean,
  was: { readonly allDay: boolean; readonly reminders: readonly number[] }
) {
  if (allDay === was.allDay) return was.reminders;
  const [first] = was.reminders;

  const unpicked =
    was.reminders.length <= 1 && first === defaultReminders(was.allDay)[0];

  return unpicked || (first ?? 0) < 0
    ? defaultReminders(allDay)
    : was.reminders;
}

/** The longest range one read of events may cover. */
export const MAX_RANGE_DAYS = 400;
export const MAX_BOOKING_TYPES = 20;
