/**
 * Point-in-time facts about the server that delivered an inbound message,
 * gathered over DNS-over-HTTPS at ingestion (or lazily on first view) by
 * `worker/mail/sender-intel.ts`. Every lookup fails open with its own status.
 */

import type { SecurityWarning } from "./api/sender-schemas.ts";

export {
  LookupStatus,
  SpamhausZone,
  SpamhausListing,
  SpamhausCheck,
  SpamhausResult,
  BimiStatus,
  BimiResult,
  SenderIntel,
  SecurityWarning,
} from "./api/sender-schemas.ts";

/** Who a message was written for and how it reached this mailbox, recorded at ingestion. */
export type DeliveryFacts = {
  /** The RCPT TO this mailbox received the message at. */
  deliveredTo: string | null;
  /** First To/Cc address when none of them is this mailbox or a workspace address. */
  addressedTo: string | null;
  /** Mail to that address reached this mailbox from several senders before (the person's own forwarding). */
  knownAddressee: boolean;
  /** Organization that relayed the message after the author's server, when forwarding is evident. */
  forwardedVia: string | null;
};

export type SecurityWarningKind = SecurityWarning["kind"];

/** Country flag emoji from an ISO 3166-1 alpha-2 code. */
export function countryFlag(code: string | null | undefined) {
  if (!code || !/^[A-Z]{2}$/u.test(code)) return null;

  return String.fromCodePoint(
    ...[...code].map((char) => 0x1_f1_e6 + char.charCodeAt(0) - 65)
  );
}
