import { join, resolve } from "node:path";

import * as Cloudflare from "@alchemy.run/cloudflare";
import type { WorkspaceModuleInfra } from "@open-workspace/core/alchemy";
import { Random } from "alchemy/Random";
import { Effect } from "effect";

import {
  BOOKING_PATH,
  CALDAV_PATH,
  CALENDAR_MODULE,
  FEED_PATH,
  PROFILE_PATH,
  REMINDER_CRON,
} from "../shared/module.ts";

export type CalendarProps = {
  /**
   * A hostname of their own for the booking pages, in a zone of this
   * account, e.g. `"cal.example.com"`: they're at
   * `https://cal.example.com/<handle>/<slug>`, and links to /book on the
   * workspace's hostname lead there.
   */
  bookingHostname?: string;
};

const HOSTNAME =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/u;

function bookingHostnameOf(value: string | undefined) {
  if (value === undefined) return null;
  const hostname = value.trim().toLowerCase().replace(/\.$/u, "");

  if (!HOSTNAME.test(hostname)) {
    throw new Error(
      `Calendar({ bookingHostname }): “${value}” isn't a hostname, such as "cal.example.com"`
    );
  }

  return hostname;
}

/** The package root, one up from alchemy/. */
const packageDir = resolve(import.meta.dirname, "..");

/**
 * The calendar's part of `alchemy.run.ts`, listed after `Email()` when the
 * workspace has mail, which invitations go out and come in as:
 *
 *     modules: [Email(), Calendar()]
 *
 * Without mail (`modules: [Calendar()]`), there are no guests and booking
 * pages email no one; everything else works.
 *
 * Its data is in the workspace's D1 database. Reminders go out from a cron
 * that runs every minute. The deploy makes a Cloudflare Turnstile widget for
 * the booking form; `alchemy dev` has none.
 */
export function Calendar(props: CalendarProps = {}) {
  const bookingHostname = bookingHostnameOf(props.bookingHostname);

  return {
    name: CALENDAR_MODULE,
    server: { entry: join(packageDir, "index.ts") },
    migrations: join(packageDir, "migrations"),
    client: { entry: join(packageDir, "app", "client.ts") },
    routes: [BOOKING_PATH, FEED_PATH, CALDAV_PATH, PROFILE_PATH],
    // Calendar apps find CalDAV from an address (RFC 6764); booking pages
    // may have a hostname of their own.
    onDomains: () => ({
      paths: ["/.well-known/caldav"],
      hostnames: bookingHostname === null ? [] : [bookingHostname],
    }),
    env: ({ origin }) =>
      Effect.gen(function* () {
        // Encrypts the app password in a configuration profile's link;
        // minted once, kept in state.
        const linkKey = yield* Random("CalendarLinkKey", { bytes: 32 });
        const bindings = { CALENDAR_LINK_KEY: linkKey.text };

        // `alchemy dev` (http) attaches no hostnames, so the pages stay at
        // /book there, and creates nothing in the account.
        if (!origin.startsWith("https://")) {
          return { ...bindings, BOOKING_HOSTNAME: "" };
        }

        const widget = yield* Cloudflare.Turnstile.Widget("BookingForm", {
          domains: [
            new URL(origin).hostname,
            ...(bookingHostname === null ? [] : [bookingHostname]),
          ],
          mode: "managed",
        });

        return {
          ...bindings,
          BOOKING_HOSTNAME: bookingHostname ?? "",
          TURNSTILE_SITE_KEY: widget.sitekey,
          TURNSTILE_SECRET_KEY: widget.secret,
        };
      }),
    crons: [REMINDER_CRON],
    aiFeatures: {
      mail_events:
        "Finding appointments in incoming mail, to offer adding them to the calendar",
    },
  } satisfies WorkspaceModuleInfra;
}
