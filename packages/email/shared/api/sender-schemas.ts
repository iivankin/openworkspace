/**
 * What the Worker says about a received message's sender, as Schemas: the
 * authentication results, the compact safety summary, the sender lookups,
 * and this mailbox's decisions about the sender. The Worker's own types are
 * derived from them, so the API sends exactly these shapes.
 */
import { Schema } from "effect";

/* Sender lookups ------------------------------------------------------ */

export const LookupStatus = Schema.Literals([
  "ok",
  "nxdomain",
  "timeout",
  "error",
  "skipped",
]);

export type LookupStatus = typeof LookupStatus.Type;

export const SpamhausZone = Schema.Literals(["zen", "dbl"]);

export type SpamhausZone = typeof SpamhausZone.Type;

export const SpamhausListing = Schema.Struct({
  zone: SpamhausZone,
  /** The IP (ZEN) or registrable domain (DBL) that is listed. */
  target: Schema.String,
  /** Return code, e.g. 127.0.0.2 or 127.0.1.4. */
  code: Schema.String,
  /** Human-readable list name, e.g. "SBL" or "DBL phishing domain". */
  list: Schema.String,
  /** "policy" listings (PBL) describe address space, not abuse. */
  severity: Schema.Literals(["abuse", "policy"]),
});

export type SpamhausListing = typeof SpamhausListing.Type;

const spamhausCheckFields = {
  status: LookupStatus,
  listings: Schema.Array(SpamhausListing),
  /** Set when Spamhaus answered with a 127.255.255.x error code. */
  error: Schema.NullOr(Schema.String),
};

export const SpamhausCheck = Schema.Struct(spamhausCheckFields);

export type SpamhausCheck = typeof SpamhausCheck.Type;

export const SpamhausResult = Schema.Struct({
  zen: SpamhausCheck,
  dbl: Schema.Struct({
    ...spamhausCheckFields,
    domains: Schema.Array(Schema.String),
  }),
});

export type SpamhausResult = typeof SpamhausResult.Type;

export const BimiStatus = Schema.Literals(["ok", "none", "invalid", "error"]);

export type BimiStatus = typeof BimiStatus.Type;

export const BimiResult = Schema.Struct({
  /** Domain whose BIMI record was used (From domain or its organizational domain). */
  domain: Schema.String,
  status: BimiStatus,
  /** Why no logo is shown, for "Show original". */
  reason: Schema.NullOr(Schema.String),
});

export type BimiResult = typeof BimiResult.Type;

export const SenderIntel = Schema.Struct({
  version: Schema.Literal(1),
  /** "demo" rows carry pre-computed values instead of live lookups. */
  source: Schema.Literals(["live", "demo"]),
  checkedAt: Schema.Number,
  ip: Schema.NullOr(Schema.String),
  ipVersion: Schema.NullOr(Schema.Literals([4, 6])),
  ptr: Schema.Struct({
    status: LookupStatus,
    names: Schema.Array(Schema.String),
    /** The PTR name whose A/AAAA records contain the IP. */
    confirmed: Schema.NullOr(Schema.String),
    /** Forward-confirmed reverse DNS. */
    fcrdns: Schema.NullOr(Schema.Boolean),
    /** The name looks like an auto-generated access-network name. */
    generic: Schema.NullOr(Schema.Boolean),
  }),
  /** HELO equals a PTR name or shares its organizational domain. */
  heloMatchesPtr: Schema.NullOr(Schema.Boolean),
  network: Schema.Struct({
    status: LookupStatus,
    asn: Schema.NullOr(Schema.Number),
    asName: Schema.NullOr(Schema.String),
    prefix: Schema.NullOr(Schema.String),
    /** ISO 3166-1 alpha-2, uppercase. */
    country: Schema.NullOr(Schema.String),
    registry: Schema.NullOr(Schema.String),
  }),
  /** Present only when an administrator configured a Spamhaus DQS key. */
  spamhaus: Schema.NullOr(SpamhausResult),
  /** Present only when DMARC passed with an enforcing policy. */
  bimi: Schema.NullOr(BimiResult),
});

export type SenderIntel = typeof SenderIntel.Type;

export const SecurityWarning = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("dbl_listed"),
    severity: Schema.Literal("danger"),
    domains: Schema.Array(Schema.String),
    lists: Schema.Array(Schema.String),
    /** The From domain itself is listed, not only a link domain. */
    senderDomain: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("zen_listed"),
    severity: Schema.Literals(["danger", "caution"]),
    ip: Schema.String,
    lists: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("lookalike_domain"),
    severity: Schema.Literal("danger"),
    domain: Schema.String,
    resembles: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("display_name_impersonation"),
    severity: Schema.Literal("danger"),
    name: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("embedded_address"),
    severity: Schema.Literal("caution"),
    claimed: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("unverified_sender"),
    severity: Schema.Literals(["caution", "danger"]),
    domain: Schema.NullOr(Schema.String),
  }),
  /** Replies go to another organization than the one in From. */
  Schema.Struct({
    kind: Schema.Literal("reply_to_mismatch"),
    severity: Schema.Literal("caution"),
    address: Schema.String,
    domain: Schema.String,
  }),
  /**
   * Written for another address and forwarded here. Danger when it is an
   * account notice from a large provider about someone else's account.
   */
  Schema.Struct({
    kind: Schema.Literal("addressed_elsewhere"),
    severity: Schema.Literals(["danger", "caution"]),
    addressedTo: Schema.String,
    forwardedVia: Schema.NullOr(Schema.String),
    accountNotice: Schema.Boolean,
  }),
]);

export type SecurityWarning = typeof SecurityWarning.Type;

/* Authentication -------------------------------------------------------- */

export const authResults = [
  "pass",
  "fail",
  "softfail",
  "neutral",
  "none",
  "temperror",
  "permerror",
  "policy",
] as const;

export const AuthResult = Schema.Literals(authResults);

export type AuthResult = typeof AuthResult.Type;

export const DmarcPolicy = Schema.Literals(["none", "quarantine", "reject"]);

export type DmarcPolicy = typeof DmarcPolicy.Type;

export const DkimResult = Schema.Struct({
  result: AuthResult,
  /** Signing domain: `header.d`, or the domain of `header.i`. */
  domain: Schema.String,
  identity: Schema.NullOr(Schema.String),
  selector: Schema.NullOr(Schema.String),
  /** RFC 6008 `header.b` prefix used to find the matching DKIM-Signature. */
  bPrefix: Schema.NullOr(Schema.String),
  /** Organizational domain equals the From organizational domain. */
  aligned: Schema.Boolean,
  /** Lowercased `h=` list of the matching DKIM-Signature, when found. */
  signedHeaders: Schema.NullOr(Schema.Array(Schema.String)),
});

export type DkimResult = typeof DkimResult.Type;

/** One sender-reported Authentication-Results header, shown but never trusted. */
export const UpstreamAuthenticationClaim = Schema.Struct({
  authservId: Schema.String,
  spf: Schema.NullOr(AuthResult),
  dkim: Schema.NullOr(AuthResult),
  dmarc: Schema.NullOr(AuthResult),
});

export type UpstreamAuthenticationClaim =
  typeof UpstreamAuthenticationClaim.Type;

export const ArcSealer = Schema.Struct({
  instance: Schema.Number,
  domain: Schema.NullOr(Schema.String),
  cv: Schema.NullOr(Schema.String),
});

export type ArcSealer = typeof ArcSealer.Type;

export const SenderVerdict = Schema.Literals([
  "verified",
  "unverified",
  "suspicious",
  "unavailable",
]);

export type SenderVerdict = typeof SenderVerdict.Type;

export const SenderVerdictReason = Schema.Literals([
  "dmarc_pass",
  "aligned_dkim",
  "forwarded_arc",
  "dmarc_fail",
  "no_aligned_pass",
  "partial",
  "not_cloudflare",
  "missing_results",
]);

export type SenderVerdictReason = typeof SenderVerdictReason.Type;

export const InboundAuthentication = Schema.Struct({
  source: Schema.Literal("headers"),
  version: Schema.Literal(1),
  /** authserv-id of the trusted Authentication-Results (mx.cloudflare.net). */
  authservId: Schema.NullOr(Schema.String),
  parsedAt: Schema.Number,
  /** smtp.remote-ip, else Received-SPF client-ip, else the Cloudflare hop IP. */
  remoteIp: Schema.NullOr(Schema.String),
  helo: Schema.NullOr(Schema.String),
  /** SMTP MAIL FROM (smtp.mailfrom / Received-SPF envelope-from). */
  envelopeFrom: Schema.NullOr(Schema.String),
  /** Domain of the RFC 5322 From address the results were aligned against. */
  fromDomain: Schema.NullOr(Schema.String),
  spf: Schema.NullOr(
    Schema.Struct({
      result: AuthResult,
      domain: Schema.NullOr(Schema.String),
      aligned: Schema.Boolean,
    })
  ),
  spfHelo: Schema.NullOr(
    Schema.Struct({ result: AuthResult, domain: Schema.NullOr(Schema.String) })
  ),
  dkim: Schema.Array(DkimResult),
  dmarc: Schema.NullOr(
    Schema.Struct({
      result: AuthResult,
      headerFrom: Schema.NullOr(Schema.String),
      policy: Schema.NullOr(DmarcPolicy),
      alignedVia: Schema.Array(Schema.Literals(["spf", "dkim"])),
    })
  ),
  arc: Schema.NullOr(
    Schema.Struct({
      result: Schema.Literals(["pass", "fail", "none"]),
      /** Instance of Cloudflare's own ARC set; i > 1 means an upstream chain exists. */
      chainLength: Schema.Number,
      /** Earlier sealers (display only; Cloudflare validated the chain when result is pass). */
      sealers: Schema.Array(ArcSealer),
      /** Results recorded by the oldest sealer, when ARC passed. */
      oldest: Schema.NullOr(UpstreamAuthenticationClaim),
    })
  ),
  /** X-CF-SpamH-Score, 0..5. Experimental and passive per Cloudflare. */
  spamScore: Schema.NullOr(Schema.Number),
  verdict: SenderVerdict,
  verdictReason: SenderVerdictReason,
  /** Authentication-Results headers below the trusted block (sender-supplied). */
  upstream: Schema.Array(UpstreamAuthenticationClaim),
  /** Headers below the trusted block that claimed to come from Cloudflare. */
  ignoredCloudflareClaims: Schema.Number,
  /** Raw trusted Authentication-Results value, capped. */
  trustedHeader: Schema.NullOr(Schema.String),
});

export type InboundAuthentication = typeof InboundAuthentication.Type;

export const ListUnsubscribeReason = Schema.Literals([
  "invalid-uri",
  "no-https",
  "no-post",
  "unsigned",
  "unaligned",
  "post-not-signed",
]);

export type ListUnsubscribeReason = typeof ListUnsubscribeReason.Type;

export const ListUnsubscribe = Schema.Struct({
  httpsUrl: Schema.NullOr(Schema.String),
  mailto: Schema.NullOr(Schema.String),
  /** RFC 8058 one-click, and the signature covering both headers is aligned with From. */
  oneClick: Schema.Boolean,
  /** Why one-click is not offered; null when it is. */
  reason: Schema.NullOr(ListUnsubscribeReason),
});

export type ListUnsubscribe = typeof ListUnsubscribe.Type;

/** Compact sender summary returned with every message. */
export const MessageSecurity = Schema.Struct({
  verdict: SenderVerdict,
  verdictReason: SenderVerdictReason,
  fromDomain: Schema.NullOr(Schema.String),
  /** Domain of the SMTP envelope sender (Gmail's "mailed-by"). */
  mailedBy: Schema.NullOr(Schema.String),
  /** Passing DKIM domain, preferring the aligned one (Gmail's "signed-by"). */
  signedBy: Schema.NullOr(Schema.String),
  /** Gmail's "via": shown when neither mailed-by nor signed-by aligns with From. */
  via: Schema.NullOr(Schema.String),
  /** Organization that forwarded the message to this mailbox, when evident. */
  forwardedVia: Schema.NullOr(Schema.String),
  /** The From domain is not one of this workspace's mail domains. */
  external: Schema.Boolean,
  listUnsubscribe: Schema.NullOr(ListUnsubscribe),
  /** Most serious first; the reader merges them into one banner. */
  warnings: Schema.Array(SecurityWarning),
  /** First message from this external address, and this mailbox never wrote to it. */
  firstTimeSender: Schema.Boolean,
  /** Reply-To points at another organization than From (and the message is not from a list). */
  replyToMismatch: Schema.NullOr(
    Schema.Struct({ address: Schema.String, domain: Schema.String })
  ),
  /** Someone in this mailbox marked the sender as trusted; caution hints are hidden. */
  trusted: Schema.Boolean,
});

export type MessageSecurity = typeof MessageSecurity.Type;

/* Decisions about the sender ------------------------------------------ */

export const SenderBlock = Schema.Struct({
  /** The stored pattern: an address, or `@domain` for the whole domain. */
  pattern: Schema.String,
  scope: Schema.Literals(["address", "domain"]),
  /** Workspace-wide blocks are set by an administrator. */
  workspace: Schema.Boolean,
  at: Schema.Number,
});

export type SenderBlock = typeof SenderBlock.Type;

export const SenderStatus = Schema.Struct({
  block: Schema.NullOr(SenderBlock),
  trustedAt: Schema.NullOr(Schema.Number),
  reportedAt: Schema.NullOr(Schema.Number),
});

export type SenderStatus = typeof SenderStatus.Type;

export const UnsubscribeMethod = Schema.Literals([
  "one_click",
  "mailto",
  "link",
]);

export type UnsubscribeMethod = typeof UnsubscribeMethod.Type;

export const UnsubscribeStatus = Schema.Literals([
  /** The sender's server accepted the one-click request. */
  "done",
  /** An unsubscribe email was sent; the list processes it on its own schedule. */
  "requested",
  /** The person opened the sender's unsubscribe page. */
  "opened",
  "failed",
]);

export type UnsubscribeStatus = typeof UnsubscribeStatus.Type;

/** What happened when someone unsubscribed from a list a message came through. */
export const Unsubscription = Schema.Struct({
  listKey: Schema.String,
  method: UnsubscribeMethod,
  status: UnsubscribeStatus,
  /** Host of the https endpoint or the mailto address. */
  target: Schema.NullOr(Schema.String),
  at: Schema.Number,
});

export type Unsubscription = typeof Unsubscription.Type;
