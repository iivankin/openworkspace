import { CopyButton, Icon, keepLoaded } from "@open-workspace/core/ui";
import { dateLocale } from "@open-workspace/core/ui/date-locale";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";
import {
  BadgeCheck,
  Check,
  Download,
  Lock,
  LockOpen,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
  Sparkles,
  X,
} from "lucide";

import "../styles/mail-original.css";

import { MessageDetail } from "../../shared/api/mail-schemas.ts";
import type { AiClassification } from "../../shared/api/mail-schemas.ts";
import type {
  InboundAuthentication,
  MessageSecurity,
} from "../../shared/mail-authentication.ts";
import { countryFlag } from "../../shared/mail-sender-intel.ts";
import type {
  LookupStatus,
  SenderIntel,
  SpamhausCheck,
} from "../../shared/mail-sender-intel.ts";
import {
  GetMessageAuthentication,
  GetOriginalSource,
  MailDataLayer,
  originalSourceUrl,
  toMailError,
} from "./api.ts";
import { formatBytes } from "./format.ts";
import {
  claimSummary,
  clockTime,
  deliverySummary,
  formatDelay,
  ipKind,
  ipKindLabels,
  listFormat,
  longDateTime,
  mimeStructure,
  originalSenderDetails,
  receivedHops,
  resultTone,
  shortDateTime,
  transitTime,
  unsubscribeSummary,
  verdictCopy,
  verdictExplanation,
} from "./original-message.ts";
import type { MimePart, ReceivedHop, Tone } from "./original-message.ts";

export const OriginalSheetProps = Schema.Struct({
  mailboxId: Schema.String,
  messageId: Schema.String,
  /** The message as the open conversation holds it, when it is there. */
  message: Schema.NullOr(MessageDetail),
});

export const OriginalSheetMessage = UiSchema.TaggedEnum({
  RequestedCloseSheet: {},
});

export const OriginalSheetEvents = UiSchema.TaggedEnum({
  RequestedClose: {},
});

type Msg = typeof OriginalSheetMessage.Type;

type H = Html.H<Msg>;

type Row = readonly [string, View.Content<Msg> | string];

/**
 * "Show original": how a message got here, beside the conversation. Its
 * envelope, the AI check, the receiving server's authentication results,
 * the sender's facts, the delivery path, the MIME structure and the raw
 * source with Copy and Download.
 */
export const OriginalSheetNoDeps = Html.component({
  name: "OriginalSheet",
  props: OriginalSheetProps,
  model: Schema.Null,
  message: OriginalSheetMessage,
  events: OriginalSheetEvents,
  queries: {
    details: {
      query: GetMessageAuthentication,
      args: ({ props }) => ({
        params: { messageId: props.messageId },
        query: { mailboxId: props.mailboxId },
      }),
    },
    source: {
      query: GetOriginalSource,
      args: ({ props }) => ({
        mailboxId: props.mailboxId,
        messageId: props.messageId,
      }),
    },
  },
  restore: false,
}).make({
  init: () => null,
  update: {
    RequestedCloseSheet: ($) => $.emit(OriginalSheetEvents.RequestedClose()),
  },
  view: (h) => {
    const { mailboxId, messageId, message } = h.props;
    const details = keepLoaded(h.queries.details);
    const source = keepLoaded(h.queries.source);
    const detailsValue = AsyncResult.isSuccess(details) ? details.value : null;
    const raw = AsyncResult.isSuccess(source) ? source.value : null;

    const authentication = detailsValue?.authentication ?? null;
    const security = detailsValue?.security ?? null;

    const senderIntel =
      detailsValue?.senderIntel ?? message?.senderIntel ?? null;

    const hops = raw === null ? [] : receivedHops(raw);

    const parsed =
      raw === null
        ? null
        : {
            hops,
            transit: transitTime(raw, hops),
            sender: originalSenderDetails(raw, authentication, hops),
            parts: mimeStructure(raw),
            bytes: new TextEncoder().encode(raw).byteLength,
          };

    const original = detailsValue?.original ?? null;
    const subject = message?.subject || original?.subject || "(no subject)";

    return Dialog(h, {
      key: "original",
      props: { open: true },
      onEmit: {
        RequestedOpen: () => undefined,
        // The menu that opened it hands focus back to its trigger: not a reason to close.
        RequestedClose: ({ reason }) =>
          reason === "focus-out"
            ? undefined
            : OriginalSheetMessage.RequestedCloseSheet(),
        Settled: () => undefined,
      },
      view: (dialog) =>
        h.div.style({ display: "contents" }).children(
          dialog.portal(h.div)?.children(
            dialog.backdrop(h.div.class("backdrop")),
            dialog.viewport(h.div.class("mx-og-viewport")).children(
              dialog.popup(h.div.class("mx-og")).children(
                h.header.class("mx-og-head").children(
                  h.div
                    .class("mx-og-titles")
                    .children(
                      dialog.title(h.h2).children("Original message"),
                      dialog
                        .description(h.p.class("mx-og-subject"))
                        .attr("title", subject)
                        .children(subject)
                    ),
                  dialog
                    .close(
                      h.button.class("mx-og-x").attrs({
                        type: "button",
                        "aria-label": "Close",
                      })
                    )
                    .children(Icon(h, X))
                ),
                h.div.class("mx-og-body").children(
                  original &&
                    h.dl
                      .class("mx-og-facts")
                      .children(
                        h.dt("From"),
                        h.dd(original.from),
                        h.dt("To"),
                        h.dd(original.to.join(", ")),
                        h.dt("Received"),
                        h.dd(longDateTime(new Date(original.receivedAt))),
                        h.dt("Message-ID"),
                        h.dd
                          .class("mx-og-mono")
                          .children(original.messageId ?? "Unavailable")
                      ),
                  h.div.class("mx-og-cols").children(
                    h.div.class("mx-og-col").children(
                      Section(
                        h,
                        "AI check",
                        h.span.class("mx-og-aside").children(Icon(h, Sparkles)),
                        message?.aiClassification
                          ? AiCheck(h, message.aiClassification)
                          : h.p
                              .class("mx-og-muted")
                              .children(
                                "This message was not checked by AI sorting."
                              )
                      ),
                      Section(
                        h,
                        "Authentication",
                        authentication?.authservId
                          ? h.span
                              .class("mx-og-aside mx-og-mono")
                              .children(authentication.authservId)
                          : null,
                        AsyncResult.match(details, {
                          onInitial: () =>
                            h.p
                              .class("mx-og-muted")
                              .attr("role", "status")
                              .children("Reading authentication results…"),
                          onFailure: (failure) => {
                            const error = Option.map(
                              AsyncResult.error(failure),
                              toMailError
                            );

                            const missing =
                              error._tag === "Some" &&
                              error.value.code === "NOT_FOUND";

                            return h.p
                              .class(missing ? "mx-og-muted" : "mx-og-error")
                              .children(
                                missing
                                  ? "Authentication results are kept for received messages only."
                                  : error._tag === "Some"
                                    ? error.value.message
                                    : "Couldn't read the authentication results."
                              );
                          },
                          onSuccess: () => Authentication(h, authentication),
                        })
                      ),
                      parsed &&
                        Section(
                          h,
                          "Sender",
                          null,
                          DetailRows(
                            h,
                            senderRows(h, {
                              sender: parsed.sender,
                              envelopeTo: original?.envelopeTo ?? null,
                              toAddresses: message?.toAddresses ?? [],
                              replyTo: message?.replyToAddresses ?? [],
                              authentication,
                              security,
                              senderIntel,
                            })
                          )
                        )
                    ),
                    h.div
                      .class("mx-og-col")
                      .children(
                        Section(
                          h,
                          "Delivery path",
                          null,
                          parsed
                            ? DeliveryPath(
                                h,
                                parsed.hops,
                                parsed.transit,
                                message ? new Date(message.timelineAt) : null
                              )
                            : AsyncResult.isFailure(source)
                              ? h.p
                                  .class("mx-og-muted")
                                  .children("The original isn't available.")
                              : h.p.class("mx-og-muted").children("Loading…")
                        ),
                        parsed &&
                          parsed.parts.length > 0 &&
                          Section(
                            h,
                            "Structure",
                            null,
                            MimeTree(h, parsed.parts)
                          )
                      )
                  ),
                  Section(
                    h,
                    "Raw source",
                    h.div.class("mx-og-aside mx-og-tools").children(
                      parsed &&
                        h.span
                          .class("mx-og-bytes")
                          .children(
                            `${parsed.bytes.toLocaleString("en")} bytes`
                          ),
                      raw !== null &&
                        CopyButton(h, {
                          key: "copy-source",
                          props: {
                            text: raw,
                            label: "Copy raw source",
                          },
                        }),
                      h.a
                        .class("copy")
                        .attrs({
                          href: originalSourceUrl(mailboxId, messageId),
                          download: `${messageId}.eml`,
                        })
                        .children(Icon(h, Download), h.span("Download"))
                    ),
                    AsyncResult.match(source, {
                      onInitial: () =>
                        h.div
                          .class("mx-og-raw mx-og-raw-wait")
                          .attrs({ role: "status", "aria-label": "Loading" }),
                      onFailure: (failure) => {
                        const error = AsyncResult.error(failure);

                        return h.p
                          .class("mx-og-error")
                          .attr("role", "alert")
                          .children(
                            error._tag === "Some"
                              ? error.value.message
                              : "Couldn't load the original message."
                          );
                      },
                      onSuccess: ({ value }) =>
                        h.pre
                          .class("mx-og-raw")
                          .attrs({
                            tabindex: "0",
                            "aria-label": "Raw source",
                          })
                          .children(value),
                    })
                  )
                )
              )
            )
          )
        ),
    });
  },
});

export const OriginalSheet = OriginalSheetNoDeps.pipe(
  Component.provide(MailDataLayer)
);

function Section(
  h: H,
  title: string,
  aside: View.Content<Msg> | null | false,
  body: View.Content<Msg> | null | false
) {
  return h.section
    .class("mx-og-section")
    .children(
      h.div.class("mx-og-section-head").children(h.h3(title), aside),
      body
    );
}

function Verdict(h: H, tone: Tone, text: string) {
  return h.span.class("mx-og-verdict", `tone-${tone}`).children(text);
}

function AiCheck(h: H, classification: AiClassification) {
  const score = Math.round(classification.spamConfidence * 100);
  const tone = classification.spam ? "fail" : "pass";

  return h.div.class("mx-og-card").children(
    h.div
      .class("mx-og-card-top")
      .children(
        h.span
          .class("mx-og-badge", `tone-${tone}`)
          .children(Icon(h, classification.spam ? ShieldAlert : ShieldCheck)),
        h.div.children(
          h.b(classification.spam ? "Looks like spam" : "Looks legitimate"),
          h.small(`Spam likelihood ${score}%`)
        )
      ),
    h.div
      .class("mx-og-bar")
      .attr("aria-hidden", "true")
      .children(
        h.span.class(`tone-${tone}`).style({ width: `${Math.max(score, 2)}%` })
      ),
    h.p.class("mx-og-reason").children(classification.reason),
    h.p
      .class("mx-og-mono mx-og-muted")
      .children(
        `${classification.model} · ${shortDateTime(new Date(classification.processedAt))}`
      )
  );
}

const AUTHENTICATION_DOCS =
  "https://developers.cloudflare.com/email-service/concepts/email-authentication/";

function CheckRow(
  h: H,
  label: string,
  result: string | null,
  href: string,
  detail: readonly (View.Content<Msg> | string | null | false)[]
) {
  return h.div
    .key(label)
    .class("mx-og-check")
    .children(
      h.dt.children(
        h.a.attrs({ href, target: "_blank", rel: "noreferrer" }).children(label)
      ),
      h.dd.children(
        Verdict(h, resultTone(result), result ? result.toUpperCase() : "N/A")
      ),
      h.dd.class("mx-og-check-detail").children(...detail)
    );
}

const muted = (h: H, text: string) =>
  h.span.class("mx-og-muted").children(text);

const mono = (h: H, text: string) => h.span.class("mx-og-mono").children(text);

const note = (h: H, text: string, className = "mx-og-note") =>
  h.div.class(className).children(text);

function Authentication(h: H, authentication: InboundAuthentication | null) {
  if (!authentication) {
    return h.p
      .class("mx-og-muted")
      .children("Authentication results are not available for this message.");
  }

  const copy = verdictCopy[authentication.verdict];
  const unavailable = authentication.verdict === "unavailable";
  const { spf, spfHelo, remoteIp, dmarc, arc } = authentication;

  const signatures = [...authentication.dkim].sort(
    (left, right) =>
      Number(right.result === "pass") - Number(left.result === "pass") ||
      Number(right.aligned) - Number(left.aligned)
  );

  const spamScore =
    authentication.spamScore === null
      ? null
      : h.div
          .key("spam")
          .class("mx-og-check")
          .children(
            h.dt("Spam"),
            h.dd.children(
              Verdict(
                h,
                authentication.spamScore >= 3 ? "warn" : "neutral",
                `${authentication.spamScore} / 5`
              )
            ),
            h.dd
              .class("mx-og-check-detail mx-og-muted")
              .children(
                "Cloudflare spam score (X-CF-SpamH-Score). Experimental; not used to filter mail."
              )
          );

  const sealers = (arc?.sealers ?? []).flatMap((sealer) =>
    sealer.domain ? [sealer.domain] : []
  );

  const via = dmarc?.alignedVia.map((method) => method.toUpperCase()) ?? [];

  return h.div.children(
    h.div
      .class("mx-og-card mx-og-card-row")
      .children(
        h.span
          .class("mx-og-badge", `tone-${copy.tone}`)
          .children(
            Icon(
              h,
              copy.tone === "pass"
                ? ShieldCheck
                : copy.tone === "warn"
                  ? ShieldAlert
                  : ShieldQuestion
            )
          ),
        h.div.children(
          h.b(copy.title),
          h.small(
            verdictExplanation(
              authentication.verdictReason,
              authentication.fromDomain
            )
          )
        )
      ),
    !unavailable &&
      h.dl
        .class("mx-og-checks")
        .children(
          CheckRow(
            h,
            "SPF",
            spf?.result ?? null,
            `${AUTHENTICATION_DOCS}#spf-sender-policy-framework`,
            spf
              ? [
                  remoteIp ? "with IP " : null,
                  remoteIp ? mono(h, remoteIp) : null,
                  spf.domain
                    ? muted(
                        h,
                        ` · mailed-by ${spf.domain}${spf.aligned ? " (aligned)" : " (not aligned)"}`
                      )
                    : null,
                  spfHelo
                    ? note(
                        h,
                        `HELO ${spfHelo.domain ?? authentication.helo ?? "check"}: ${spfHelo.result}`
                      )
                    : null,
                ]
              : [muted(h, "Not reported")]
          ),
          CheckRow(
            h,
            "DKIM",
            signatures[0]?.result ?? "none",
            `${AUTHENTICATION_DOCS}#dkim-domainkeys-identified-mail`,
            signatures.length > 0
              ? [
                  h.ul
                    .class("mx-og-plain")
                    .children(
                      signatures.map((signature, index) =>
                        h.li
                          .key(`${signature.domain}-${index}`)
                          .children(
                            index === 0
                              ? "with domain "
                              : signature.result === "pass"
                                ? "Also signed by "
                                : `${signature.result.toUpperCase()}: signed by `,
                            h.b(signature.domain),
                            muted(
                              h,
                              ` (${[
                                signature.selector &&
                                  `selector ${signature.selector}`,
                                signature.aligned ? "aligned" : "not aligned",
                              ]
                                .filter(Boolean)
                                .join(", ")})`
                            )
                          )
                      )
                    ),
                ]
              : [muted(h, "The message was not signed")]
          ),
          CheckRow(
            h,
            "DMARC",
            dmarc?.result ?? null,
            `${AUTHENTICATION_DOCS}#dmarc-domain-based-message-authentication-reporting--conformance`,
            dmarc
              ? dmarc.result === "none" && !dmarc.policy
                ? [
                    muted(
                      h,
                      `${dmarc.headerFrom ?? "The domain"} publishes no DMARC policy`
                    ),
                  ]
                : [
                    dmarc.policy ? "policy " : null,
                    dmarc.policy ? h.b(dmarc.policy) : null,
                    via.length > 0
                      ? muted(h, ` · aligned via ${listFormat(via)}`)
                      : null,
                    dmarc.policy === "none"
                      ? note(
                          h,
                          "Monitoring only: the domain does not ask receivers to reject failures."
                        )
                      : null,
                  ]
              : [muted(h, "Not reported")]
          ),
          !arc || (arc.result === "none" && arc.chainLength <= 1)
            ? CheckRow(
                h,
                "ARC",
                "none",
                "https://www.rfc-editor.org/rfc/rfc8617.html",
                [muted(h, "No forwarding chain")]
              )
            : CheckRow(
                h,
                "ARC",
                arc.result,
                "https://www.rfc-editor.org/rfc/rfc8617.html",
                [
                  sealers.length > 0 ? "Forwarded via " : null,
                  sealers.length > 0 ? h.b(listFormat(sealers)) : null,
                  arc.result === "fail"
                    ? note(
                        h,
                        "The forwarding chain is broken; earlier results cannot be trusted.",
                        "mx-og-error"
                      )
                    : null,
                  arc.oldest
                    ? note(
                        h,
                        `Before forwarding: ${claimSummary(arc.oldest)} · reported by ${arc.oldest.authservId}, chain verified by Cloudflare`
                      )
                    : null,
                ]
              ),
          spamScore
        ),
    unavailable && spamScore && h.dl.class("mx-og-checks").children(spamScore),
    (authentication.ignoredCloudflareClaims > 0 ||
      authentication.upstream.length > 0) &&
      h.div.class("mx-og-claims").children(
        authentication.ignoredCloudflareClaims > 0 &&
          h.p
            .class("mx-og-warn")
            .children(
              `Ignored ${authentication.ignoredCloudflareClaims} header${authentication.ignoredCloudflareClaims === 1 ? "" : "s"} below Cloudflare's block that claimed to come from Cloudflare.`
            ),
        authentication.upstream.map((claim, index) =>
          h.p
            .key(String(index))
            .children(
              `Reported by ${claim.authservId} (unverified, added before Cloudflare): ${claimSummary(claim)}`
            )
        )
      ),
    authentication.trustedHeader &&
      h.details
        .class("mx-og-trusted")
        .children(
          h.summary("Trusted Authentication-Results header"),
          h.pre
            .class("mx-og-raw mx-og-raw-wrap")
            .children(
              authentication.trustedHeader.replaceAll(/;\s*/gu, ";\n    ")
            )
        )
  );
}

function IpAddress(h: H, ip: string) {
  const kind = ipKind(ip);

  return h.span
    .class("mx-og-ip")
    .children(
      mono(h, ip),
      h.span
        .class("mx-og-chip", kind === "public" && "public")
        .children(ipKindLabels[kind])
    );
}

const lookupFailure: Partial<Record<LookupStatus, string>> = {
  timeout: "Lookup timed out",
  error: "Lookup failed",
  skipped: "Not checked",
};

function spamhausRow(
  h: H,
  label: string,
  check: SpamhausCheck,
  target: string | null
) {
  if (check.status !== "ok") {
    return [
      label,
      muted(h, check.error ?? lookupFailure[check.status] ?? "Not checked"),
    ] satisfies Row;
  }

  if (!check.listings.length) {
    return [
      label,
      h.span.children(
        h.span.class("mx-og-ok").children(Icon(h, Check), "Not listed"),
        target ? muted(h, ` ${target}`) : null
      ),
    ] satisfies Row;
  }

  return [
    label,
    h.ul.class("mx-og-plain").children(
      check.listings.map((listing) =>
        h.li
          .key(`${listing.target}-${listing.code}`)
          .class(listing.severity === "abuse" ? "mx-og-error" : "mx-og-warn")
          .children(
            h.b(listing.target),
            ` · ${listing.list} `,
            mono(h, listing.code)
          )
      )
    ),
  ] satisfies Row;
}

function senderIntelRows(h: H, intel: SenderIntel) {
  const rows: Row[] = [
    [
      "Reverse DNS",
      intel.ptr.names.length
        ? h.span.children(
            intel.ptr.names.join(", "),
            intel.ptr.generic
              ? muted(h, " · looks like a dynamic or end-user address")
              : null
          )
        : muted(h, lookupFailure[intel.ptr.status] ?? "No PTR record"),
    ],
  ];

  if (intel.ptr.status === "ok" || intel.ptr.status === "nxdomain") {
    rows.push([
      "FCrDNS",
      intel.ptr.fcrdns
        ? h.span.children(
            h.span
              .class("mx-og-ok")
              .children(Icon(h, Check), "Forward-confirmed"),
            muted(h, ` · the name resolves back to ${intel.ip ?? "the IP"}`)
          )
        : h.span
            .class("mx-og-warn")
            .children(
              Icon(h, X),
              intel.ptr.names.length
                ? "The name does not resolve back to this IP"
                : "No reverse DNS to confirm"
            ),
    ]);
  }

  if (intel.heloMatchesPtr !== null) {
    rows.push([
      "HELO match",
      intel.heloMatchesPtr
        ? "HELO matches the reverse DNS"
        : muted(h, "HELO differs from the reverse DNS"),
    ]);
  }

  const network =
    intel.network.asn === null
      ? null
      : [`AS${intel.network.asn}`, intel.network.asName]
          .filter(Boolean)
          .join(" ");

  const flag = countryFlag(intel.network.country);
  rows.push([
    "Network",
    network
      ? h.span.children(
          h.b(network),
          intel.network.prefix ? muted(h, ` · ${intel.network.prefix}`) : null,
          intel.network.country
            ? muted(h, ` · ${flag ? `${flag} ` : ""}${intel.network.country}`)
            : null,
          intel.network.registry
            ? muted(h, ` · ${intel.network.registry.toUpperCase()}`)
            : null
        )
      : muted(h, lookupFailure[intel.network.status] ?? "No ASN data"),
  ]);

  if (intel.spamhaus) {
    rows.push(
      spamhausRow(
        h,
        "Spamhaus ZEN",
        intel.spamhaus.zen,
        intel.ip ? `(${intel.ip})` : null
      ),
      spamhausRow(
        h,
        "Spamhaus DBL",
        intel.spamhaus.dbl,
        intel.spamhaus.dbl.domains.length
          ? `(${intel.spamhaus.dbl.domains.length} domain${intel.spamhaus.dbl.domains.length === 1 ? "" : "s"})`
          : null
      )
    );
  }

  if (intel.bimi) {
    rows.push([
      "BIMI",
      intel.bimi.status === "ok"
        ? h.span.children(
            `Logo from ${intel.bimi.domain} `,
            muted(h, "· not verified with a mark certificate")
          )
        : muted(h, intel.bimi.reason ?? "No logo"),
    ]);
  }

  rows.push([
    "Checked",
    muted(
      h,
      `${new Date(intel.checkedAt).toLocaleString(dateLocale, { dateStyle: "medium", timeStyle: "short" })}${intel.source === "demo" ? " · demo data" : " · DNS over HTTPS, Team Cymru"}`
    ),
  ]);

  return rows;
}

function senderRows(
  h: H,
  input: {
    readonly sender: ReturnType<typeof originalSenderDetails>;
    readonly envelopeTo: string | null;
    readonly toAddresses: readonly string[];
    readonly replyTo: readonly string[];
    readonly authentication: InboundAuthentication | null;
    readonly security: MessageSecurity | null;
    readonly senderIntel: SenderIntel | null;
  }
) {
  const { sender, authentication, security, senderIntel } = input;
  const rows: Row[] = [["Return-Path", sender.returnPath ?? "—"]];

  if (input.envelopeTo && !input.toAddresses.includes(input.envelopeTo)) {
    rows.push(["Envelope to", input.envelopeTo]);
  }

  rows.push([
    "Sending IP",
    sender.senderIp ? IpAddress(h, sender.senderIp) : "—",
  ]);

  if (authentication?.helo) rows.push(["HELO", authentication.helo]);

  if (senderIntel?.ip) rows.push(...senderIntelRows(h, senderIntel));

  if (security?.mailedBy) rows.push(["Mailed-by", security.mailedBy]);

  if (security?.signedBy) rows.push(["Signed-by", security.signedBy]);

  if (input.replyTo.length) rows.push(["Reply-To", input.replyTo.join(", ")]);

  if (sender.mailer) rows.push(["Mailer", sender.mailer]);

  if (sender.listId) rows.push(["List", sender.listId]);

  if (security?.listUnsubscribe) {
    rows.push(["Unsubscribe", unsubscribeSummary(security.listUnsubscribe)]);
  }

  if (sender.precedence) rows.push(["Precedence", sender.precedence]);

  return rows;
}

function DetailRows(h: H, rows: readonly Row[]) {
  return h.dl
    .class("mx-og-rows")
    .children(
      rows.map(([term, value]) =>
        h.div
          .key(term)
          .class("mx-og-row")
          .children(h.dt(term), h.dd.children(value))
      )
    );
}

function HopDelay(h: H, hop: ReceivedHop) {
  if (hop.delayMs === null) return null;

  return h.span
    .class("mx-og-delay")
    .attr(
      "title",
      hop.skewMs === null
        ? undefined
        : "This server's clock is behind the previous one"
    )
    .children(
      `+${formatDelay(hop.delayMs)}${hop.skewMs === null ? "" : ` (clock skew −${formatDelay(-hop.skewMs)})`}`
    );
}

function DeliveryPath(
  h: H,
  hops: readonly ReceivedHop[],
  transit: ReturnType<typeof transitTime>,
  deliveredAt: Date | null
) {
  if (!hops.length) {
    return h.p
      .class("mx-og-muted")
      .children("No Received headers in this message.");
  }

  return h.div.children(
    h.ol.class("mx-og-hops").children(
      hops.map((hop, index) =>
        h.li
          .key(String(index))
          .class("mx-og-hop", hop.trusted && "trusted")
          .children(
            h.span.class("mx-og-dot").attr("aria-hidden", "true"),
            h.div
              .class("mx-og-hop-body")
              .children(
                h.div
                  .class("mx-og-hop-top")
                  .children(
                    h.b
                      .attr("title", hop.by ?? undefined)
                      .children(hop.by ?? "Unknown server"),
                    HopDelay(h, hop)
                  ),
                h.p
                  .class("mx-og-muted mx-og-wrap")
                  .children(
                    `from ${hop.from ?? "unknown"}${hop.reverseDns ? ` · rDNS ${hop.reverseDns}` : ""}`
                  ),
                h.div
                  .class("mx-og-hop-facts")
                  .children(
                    hop.trusted
                      ? h.span
                          .class("mx-og-ok")
                          .children(
                            Icon(h, BadgeCheck),
                            "Verified by Cloudflare"
                          )
                      : h.span
                          .class("mx-og-muted")
                          .children("Reported by sender"),
                    hop.ip ? IpAddress(h, hop.ip) : null,
                    hop.protocol ? mono(h, hop.protocol) : null,
                    hop.tls
                      ? h.span
                          .class("mx-og-ok")
                          .children(Icon(h, Lock), hop.tls)
                      : h.span
                          .class("mx-og-muted")
                          .children(
                            Icon(h, LockOpen),
                            hop.trusted ? "TLS not reported" : "No TLS noted"
                          ),
                    hop.at
                      ? h.span.class("mx-og-num").children(clockTime(hop.at))
                      : null
                  )
              )
          )
      )
    ),
    h.p
      .class("mx-og-muted mx-og-summary")
      .children(deliverySummary(hops, transit, deliveredAt))
  );
}

function MimeTree(h: H, parts: readonly MimePart[]) {
  return h.ul.class("mx-og-mime").children(
    parts.map((part, index) =>
      h.li
        .key(String(index))
        .style({ paddingLeft: `${part.depth * 14}px` })
        .children(
          mono(h, part.contentType),
          h.span
            .class("mx-og-muted")
            .children(
              [
                part.filename,
                part.charset,
                part.encoding,
                part.contentType.startsWith("multipart/")
                  ? null
                  : formatBytes(part.bytes),
              ]
                .filter(Boolean)
                .join(" · ")
            )
        )
    )
  );
}
