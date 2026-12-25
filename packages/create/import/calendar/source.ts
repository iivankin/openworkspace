import type { SourceCalendar } from "./ics.ts";

/** Someone with calendars at the source. */
export type Account = { id: string; address: string };

/** Where calendars come from: whose they are, and each one's. */
export type Source = {
  accounts: () => Promise<Account[]>;
  calendars: (account: Account) => Promise<SourceCalendar[]>;
};

/** The account has no calendar service (no license, no mailbox): nothing to import, and no failure. */
export class NoCalendars extends Error {}
