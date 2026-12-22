import { worker } from "@open-workspace/core/testing";

import { HOUR, ORIGIN } from "./helpers.ts";

/** iCalendar's UTC form of a time: "20270503T090000Z". */
export const stamp = (ms: number) =>
  new Date(ms).toISOString().replaceAll(/[-:]/gu, "").replace(/\.\d+/u, "");

/** A calendar app's request, as Apple and DAVx⁵ send them; `authorization` null sends none. */
export async function davRequest(
  method: string,
  path: string,
  init: {
    body?: string;
    headers?: Record<string, string>;
    authorization: string | null;
  }
) {
  const headers = new Headers(init.headers);

  if (init.authorization !== null) {
    headers.set("authorization", init.authorization);
  }

  if (init.body !== undefined && !headers.has("content-type")) {
    headers.set(
      "content-type",
      init.body.startsWith("BEGIN:")
        ? "text/calendar; charset=utf-8"
        : "application/xml; charset=utf-8"
    );
  }

  const response = await worker.fetch(`${ORIGIN}${path}`, {
    method,
    headers,
    body: init.body ?? null,
    redirect: "manual",
  });

  return {
    status: response.status,
    headers: response.headers,
    text: await response.text(),
  };
}

export const propfind = (props: string) =>
  `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:ic="http://apple.com/ns/ical/"><d:prop>${props}</d:prop></d:propfind>`;

/** The hrefs of a multistatus's responses, in order. */
export const hrefs = (xml: string) =>
  [...xml.matchAll(/<d:response><d:href>([^<]+)<\/d:href>/gu)].map(
    (match) => match[1]
  );

/** One element's text in a multistatus, e.g. `cs:getctag`. */
export const textOf = (xml: string, name: string) =>
  new RegExp(`<${name}>([^<]*)</${name}>`, "u").exec(xml)?.[1];

/** An event file as a calendar app writes it. */
export function vevent(input: {
  uid: string;
  title: string;
  start: number;
  extra?: string[];
}) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Apple Inc.//macOS 15//EN",
    "BEGIN:VEVENT",
    `UID:${input.uid}`,
    `DTSTAMP:${stamp(Date.UTC(2027, 0, 1))}`,
    `DTSTART:${stamp(input.start)}`,
    `DTEND:${stamp(input.start + HOUR)}`,
    `SUMMARY:${input.title}`,
    ...(input.extra ?? []),
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}
