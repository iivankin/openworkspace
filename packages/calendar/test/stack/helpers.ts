import { expect } from "bun:test";

import { required } from "@open-workspace/core/shared";
import { poll, worker } from "@open-workspace/core/testing";

export const ORIGIN = "http://example.test";

/** Signs up the first administrator; their session cookie. */
export async function signIn(email = "admin@example.test", name = "Admin") {
  const response = await worker.fetch(`${ORIGIN}/api/auth/mock/bootstrap`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, email }),
  });

  expect(response.status).toBe(200);
  await response.arrayBuffer();

  const [cookie] = required(
    response.headers.get("set-cookie"),
    "bootstrap sets a cookie"
  ).split(";", 1);

  return required(cookie, "the cookie has a name=value");
}

/** A JSON call to the Worker as the signed-in person: its status and body. */
export async function call<T = { ok: boolean }>(
  cookie: string,
  path: string,
  init: { method?: string; body?: object } = {}
) {
  const headers = new Headers({ cookie, origin: ORIGIN });
  const request: RequestInit = { method: init.method ?? "GET", headers };

  if (init.body !== undefined) {
    headers.set("content-type", "application/json");
    request.body = JSON.stringify(init.body);
  }

  const response = await worker.fetch(`${ORIGIN}${path}`, request);

  const text = await response.text();

  // SAFETY: the test states what the endpoint answers; its assertions check it.
  return {
    status: response.status,
    body: (text === "" ? null : JSON.parse(text)) as T,
  };
}

/** The person's default calendar's id. */
export async function defaultCalendar(cookie: string) {
  const { body } = await call<{
    calendars: { id: string; isDefault: boolean }[];
  }>(cookie, "/api/calendar/calendars?zone=UTC");

  return required(
    body.calendars.find((calendar) => calendar.isDefault),
    "everyone has a default calendar"
  ).id;
}

/** The person's first mailbox and its address. */
export async function ownMailbox(cookie: string) {
  const { body } = await call<{
    senders: { mailboxId: string; address: string }[];
  }>(cookie, "/api/calendar/senders");

  return required(body.senders[0], "the person has a mailbox");
}

export type Occurrence = {
  key: string;
  eventId: string;
  calendarId: string;
  occurrence: number | null;
  title: string;
  location: string;
  start: number;
  end: number;
  busy: boolean;
  rrule: string | null;
  status: string;
  reminders: number[];
  answer: string | null;
  attendees: { address: string; status: string }[];
  booking: { id: string } | null;
  removal: Record<
    "this" | "all",
    { hears: "organizer" | "guests" | null; until: number | null }
  >;
};

/** The occurrences between two times, earliest first. */
export async function occurrences(cookie: string, from: number, to: number) {
  const { status, body } = await call<{ occurrences: Occurrence[] }>(
    cookie,
    `/api/calendar/events?from=${from}&to=${to}`
  );

  expect(status).toBe(200);

  return body.occurrences;
}

/** Waits until `attempt` gives a truthy value (work the stack does on its own: alarms, queues). */
export async function eventually<T>(
  attempt: () => Promise<T>,
  failure: string
) {
  const value = await poll(attempt, Boolean, {
    timeout: 15_000,
    interval: 100,
  });

  if (!value) throw new Error(failure);

  return value;
}

export const HOUR = 3_600_000;

export const DAY = 24 * HOUR;

/** The subjects of a mailbox's Sent, newest first (what the calendar mailed goes there). */
export async function sentSubjects(cookie: string, mailboxId: string) {
  const { status, body } = await call<{ conversations: { subject: string }[] }>(
    cookie,
    `/api/mail/conversations?mailboxId=${encodeURIComponent(mailboxId)}&folder=sent`
  );

  expect(status).toBe(200);

  return body.conversations.map((conversation) => conversation.subject);
}
