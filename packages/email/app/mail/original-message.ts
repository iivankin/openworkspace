import { dateLocale } from "@open-workspace/core/ui/date-locale";

import type {
  InboundAuthentication,
  ListUnsubscribe,
  SenderVerdict,
  SenderVerdictReason,
  UpstreamAuthenticationClaim,
} from "../../shared/mail-authentication.ts";
import { headerValues, parseMailDate } from "../../shared/mail-headers.ts";
import { receivedHops } from "../../shared/mail-received.ts";
import type { IpKind, ReceivedHop } from "../../shared/mail-received.ts";

/**
 * What "Show original" reads out of a message's raw source and its
 * authentication facts: the sender's envelope, the delivery path's timing,
 * the MIME tree, and the wording of the authentication results.
 */

export { ipKind, receivedHops } from "../../shared/mail-received.ts";

export type { IpKind, ReceivedHop } from "../../shared/mail-received.ts";

function headerValue(raw: string, name: string) {
  return headerValues(raw, name).at(0) ?? null;
}

function tagValue(value: string, tag: string) {
  return (
    new RegExp(`(?:^|;)\\s*${tag}=([^;]+)`, "iu").exec(value)?.[1]?.trim() ??
    null
  );
}

export type MimePart = {
  readonly depth: number;
  readonly contentType: string;
  readonly charset: string | null;
  readonly encoding: string | null;
  readonly filename: string | null;
  readonly bytes: number;
};

const MAX_MIME_PARTS = 64;

function splitEntity(entity: string) {
  const separator = /\r?\n\r?\n/u.exec(entity);

  if (!separator) return { headers: entity, body: "" };

  return {
    headers: entity.slice(0, separator.index),
    body: entity.slice(separator.index + separator[0].length),
  };
}

function walkMime(entity: string, depth: number, parts: MimePart[]) {
  if (parts.length >= MAX_MIME_PARTS) return;
  const { headers, body } = splitEntity(entity);
  const contentType = headerValue(headers, "content-type") ?? "text/plain";
  const type = (contentType.split(";")[0] ?? "").trim().toLocaleLowerCase();
  const disposition = headerValue(headers, "content-disposition") ?? "";

  const quoted = (value: string | null) =>
    value?.replaceAll(/^"|"$/gu, "") ?? null;

  parts.push({
    depth,
    contentType: type,
    charset: quoted(tagValue(contentType, "charset")),
    encoding: headerValue(headers, "content-transfer-encoding"),
    filename: quoted(
      tagValue(disposition, "filename") ?? tagValue(contentType, "name")
    ),
    bytes: new TextEncoder().encode(body).byteLength,
  });

  if (!type.startsWith("multipart/")) return;
  const boundary = quoted(tagValue(contentType, "boundary"));

  if (!boundary) return;

  for (const section of body.split(`--${boundary}`).slice(1)) {
    if (section.startsWith("--")) break;
    walkMime(section.replace(/^\r?\n/u, ""), depth + 1, parts);
  }
}

/** Flattened MIME tree, parents before children, capped for huge messages. */
export function mimeStructure(raw: string) {
  const parts: MimePart[] = [];
  walkMime(raw, 0, parts);

  return parts;
}

export type OriginalSenderDetails = {
  /** Return-Path when present; Cloudflare adds none, so the SMTP MAIL FROM otherwise. */
  readonly returnPath: string | null;
  /** Connecting IP as seen by Cloudflare; never taken from sender-reported hops. */
  readonly senderIp: string | null;
  readonly mailer: string | null;
  readonly listId: string | null;
  readonly precedence: string | null;
};

export function originalSenderDetails(
  raw: string,
  authentication: Pick<
    InboundAuthentication,
    "remoteIp" | "envelopeFrom"
  > | null,
  hops: readonly ReceivedHop[] = receivedHops(raw)
) {
  const trustedHop = hops.find((hop) => hop.trusted);

  return {
    returnPath:
      headerValue(raw, "return-path")?.replaceAll(/^<|>$/gu, "") ||
      authentication?.envelopeFrom ||
      null,
    senderIp: authentication?.remoteIp ?? trustedHop?.ip ?? null,
    mailer: headerValue(raw, "x-mailer") ?? headerValue(raw, "user-agent"),
    listId: headerValue(raw, "list-id"),
    precedence: headerValue(raw, "precedence"),
  };
}

/**
 * End-to-end transit: the trusted Cloudflare hop minus the earliest dated
 * hop, or minus the sender's Date header when no other hop carries a date.
 */
export function transitTime(raw: string, hops: readonly ReceivedHop[]) {
  const arrivalHop = hops.find((hop) => hop.trusted) ?? hops.at(-1);
  const arrival = arrivalHop?.at;

  if (!arrival) return null;

  const earliest = hops.find(
    (hop) =>
      hop !== arrivalHop && hop.at && hop.at.getTime() <= arrival.getTime()
  )?.at;

  if (earliest) {
    return {
      ms: arrival.getTime() - earliest.getTime(),
      basis: "hops" as const,
    };
  }

  const date = parseMailDate(headerValue(raw, "date"));

  return date && date.getTime() <= arrival.getTime()
    ? { ms: arrival.getTime() - date.getTime(), basis: "date-header" as const }
    : null;
}

const MAX_DISPLAY_DELAY_MS = 7 * 24 * 3_600_000;

export function formatDelay(ms: number) {
  if (ms > MAX_DISPLAY_DELAY_MS) return "> 7 d";

  if (ms < 1000) return `${ms} ms`;

  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;

  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;

  return `${(ms / 3_600_000).toFixed(1)} h`;
}

export const ipKindLabels: Record<IpKind, string> = {
  public: "Public",
  private: "Private network",
  loopback: "Loopback",
  reserved: "Reserved range",
};

/** The delivery path's footer: hop count, transit time, delay into the mailbox. */
export function deliverySummary(
  hops: readonly ReceivedHop[],
  transit: ReturnType<typeof transitTime>,
  deliveredAt: Date | null
) {
  const arrival = hops.find((hop) => hop.trusted)?.at;

  const mailboxDelay =
    arrival && deliveredAt ? deliveredAt.getTime() - arrival.getTime() : null;

  return [
    `${hops.length} hop${hops.length === 1 ? "" : "s"}`,
    transit &&
      `in transit ${formatDelay(transit.ms)}${transit.basis === "date-header" ? " since the sender's Date header" : ""}`,
    mailboxDelay !== null &&
      mailboxDelay >= 0 &&
      `delivered to the mailbox +${formatDelay(mailboxDelay)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export type Tone = "pass" | "fail" | "warn" | "neutral";

export function resultTone(value: string | null | undefined) {
  if (value === "pass") return "pass";

  if (value === "fail" || value === "permerror") return "fail";

  if (value === "softfail" || value === "temperror") return "warn";

  return "neutral";
}

export const verdictCopy: Record<
  SenderVerdict,
  { readonly title: string; readonly tone: Tone }
> = {
  verified: { title: "Verified sender", tone: "pass" },
  unverified: { title: "Partially verified", tone: "neutral" },
  suspicious: { title: "Unverified sender", tone: "warn" },
  unavailable: { title: "Not checked", tone: "neutral" },
};

export function verdictExplanation(
  reason: SenderVerdictReason,
  fromDomain: string | null
) {
  const domain = fromDomain ?? "the sender's domain";

  switch (reason) {
    case "dmarc_pass": {
      return `DMARC passed: ${domain} authorized this message.`;
    }

    case "aligned_dkim": {
      return `Signed by ${domain}. The domain publishes no DMARC policy.`;
    }

    case "forwarded_arc": {
      return "The message was forwarded. The forwarder recorded passing results before the change.";
    }

    case "dmarc_fail": {
      return `DMARC failed: nothing proves this message came from ${domain}.`;
    }

    case "no_aligned_pass": {
      return `Neither the signature nor the sending server belongs to ${domain}.`;
    }

    case "partial": {
      return `Some checks passed, but ${domain} does not publish a DMARC policy to confirm them.`;
    }

    case "not_cloudflare": {
      return "This message did not arrive through Cloudflare Email Routing, so no receiver checks were recorded.";
    }

    case "missing_results": {
      return "Cloudflare did not report authentication results for this message.";
    }

    default: {
      return "";
    }
  }
}

export function listFormat(items: readonly string[]) {
  return new Intl.ListFormat("en", {
    style: "long",
    type: "conjunction",
  }).format(items);
}

export function claimSummary(claim: UpstreamAuthenticationClaim) {
  return (
    [
      claim.spf && `SPF ${claim.spf}`,
      claim.dkim && `DKIM ${claim.dkim}`,
      claim.dmarc && `DMARC ${claim.dmarc}`,
    ]
      .filter(Boolean)
      .join(", ") || "no results"
  );
}

const unsubscribeReasons: Record<
  NonNullable<ListUnsubscribe["reason"]>,
  string
> = {
  "invalid-uri": "the header has no valid link or address",
  "no-https": "only an email address is offered",
  "no-post": "the sender did not opt in to one-click (RFC 8058)",
  unsigned: "no passing DKIM signature covers the header",
  unaligned: "the covering signature does not belong to the sender's domain",
  "post-not-signed": "the signature does not cover List-Unsubscribe-Post",
};

export function unsubscribeSummary(value: ListUnsubscribe) {
  const methods: string[] = [];

  if (value.httpsUrl) methods.push("link");

  if (value.mailto) methods.push("email");

  if (value.oneClick) {
    return `One-click (RFC 8058)${value.mailto ? ", email" : ""}`;
  }

  const listed = listFormat(methods);

  const offered = methods.length
    ? `${listed.charAt(0).toUpperCase()}${listed.slice(1)}`
    : "Not usable";

  return value.reason
    ? `${offered} · no one-click: ${unsubscribeReasons[value.reason]}`
    : offered;
}

/** "Mon, Dec 8, 2026 at 14:05:09" in the reader's locale. */
export function longDateTime(value: Date) {
  return value.toLocaleString(dateLocale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function shortDateTime(value: Date) {
  return value.toLocaleString(dateLocale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function clockTime(value: Date) {
  return value.toLocaleTimeString(dateLocale, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}
