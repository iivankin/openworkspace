import {
  Group,
  Icon,
  keepLoaded,
  FailedLoad,
  LoadingRows,
  PageHeader,
  Row,
} from "@open-workspace/core/ui";
import { dateLocale } from "@open-workspace/core/ui/date-locale";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { LockKeyhole, ShieldCheck } from "lucide";

import type { DeliveryReports as Reports } from "../../shared/api/groups/mail-admin.ts";
import { MailClient } from "../mail/api.ts";
import { CardHeader } from "../settings/fields.ts";
import { GetDeliveryReports } from "../settings/queries.ts";

import "../styles/mail-settings.css";

const DeliveryReportsFailed = FailedLoad(
  "mail/DeliveryReportsFailed",
  GetDeliveryReports
);

const numberFormat = new Intl.NumberFormat("en");
const n = (value: number) => numberFormat.format(value);

const day = (value: number) =>
  new Intl.DateTimeFormat(dateLocale, { dateStyle: "medium" }).format(
    new Date(value)
  );

/** "12,345 of 12,400": part of a whole. */
const share = (part: number, whole: number) => `${n(part)} of ${n(whole)}`;

/** Says the list comes from only the newest of a domain's reports, when it does. */
const partial = (domain: {
  readonly reports: number;
  readonly detailed: number;
}) =>
  domain.detailed >= domain.reports
    ? ""
    : ` The list comes from the newest ${n(domain.detailed)} of ${n(domain.reports)} reports.`;

function tls(h: Html.H<never>, reports: Reports) {
  if (reports.tls.every((domain) => domain.reports === 0)) {
    return h.p
      .class("card-empty")
      .children(
        "No TLS reports yet. Senders such as Gmail and Microsoft 365 send one a day, starting the day after a deploy turns MTA-STS on."
      );
  }

  return h.div.class("report-domains").children(
    reports.tls.map((domain) =>
      h.section
        .key(domain.domain)
        .attr("aria-label", domain.domain)
        .children(
          h.h3(domain.domain),
          domain.reports === 0
            ? h.p.class("hint").children("No reports.")
            : h.p
                .class("hint")
                .children(
                  `${share(domain.passed, domain.passed + domain.failed)} connections used TLS.${partial(domain)}`
                ),
          domain.failures.length > 0 &&
            Group(h)
              .attr("aria-label", "TLS failures")
              .children(
                domain.failures.map((failure, index) =>
                  Row(h, {
                    // The same failure can repeat across reports.
                    key: String(index),
                    title: `${failure.result}, ${n(failure.count)} connections`,
                    detail: [
                      failure.reporter,
                      day(failure.endsAt),
                      failure.mx ? `to ${failure.mx}` : null,
                      failure.sendingIp ? `from ${failure.sendingIp}` : null,
                    ]
                      .filter((part) => part !== null)
                      .join(", "),
                  })
                )
              )
        )
    )
  );
}

function dmarc(h: Html.H<never>, reports: Reports) {
  if (reports.dmarc.every((domain) => domain.reports === 0)) {
    return h.p
      .class("card-empty")
      .children(
        "No DMARC reports yet. Receivers such as Gmail and Microsoft 365 send one a day, starting the day after a deploy adds the workspace to your DMARC records."
      );
  }

  return h.div.class("report-domains").children(
    reports.dmarc.map((domain) =>
      h.section
        .key(domain.domain)
        .attr("aria-label", domain.domain)
        .children(
          h.h3(domain.domain),
          domain.reports === 0
            ? h.p.class("hint").children("No reports.")
            : h.p
                .class("hint")
                .children(
                  `${share(domain.passed, domain.passed + domain.failed)} messages sent as ${domain.domain} passed DMARC${domain.policy ? ` (policy: ${domain.policy.value}, as ${domain.policy.reporter} last saw it)` : ""}. Senders that fail are either services you haven't set up for your domain, or someone else sending as you.${partial(domain)}`
                ),
          domain.sources.length > 0 &&
            Group(h)
              .attr("aria-label", "Senders")
              .children(
                domain.sources.map((source) =>
                  Row(h, {
                    key: source.ip,
                    title: `${source.ip}, ${source.failed ? `${n(source.failed)} failed` : "all passed"}`,
                    detail: `${n(source.messages)} messages from ${source.reporters.join(", ")}, last ${day(source.lastSeen)}`,
                  })
                )
              )
        )
    )
  );
}

/** Administration → Delivery reports: TLS reports and DMARC reports on the workspace's domains. */
export const DeliveryReportsNoDeps = Html.component({
  name: "DeliveryReports",
  model: Schema.Null,
  message: Schema.Never,
  queries: { reports: { query: GetDeliveryReports, args: () => ({}) } },
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    const result = keepLoaded(h.queries.reports);
    const days = AsyncResult.isSuccess(result) ? result.value.days : 30;

    const body = (content: (reports: Reports) => ReturnType<typeof tls>) =>
      AsyncResult.match(result, {
        onInitial: () => LoadingRows(h, 1),
        onFailure: () =>
          DeliveryReportsFailed(h, {
            key: "failed",
            props: { what: "the delivery reports" },
          }),
        onSuccess: ({ value }) => content(value),
      });

    return h.div.class("section-body mail-settings").children(
      PageHeader(
        h,
        "Delivery reports",
        "What other mail servers report about your domains: mail delivered to you over TLS, and mail sent as you."
      ),
      h.div.class("mail-cards").children(
        h.section.class("card3").children(
          CardHeader(h, {
            icon: Icon(h, LockKeyhole),
            title: "Mail delivered to you",
            detail: `Whether other servers delivered mail to your domains over TLS, as they reported it over the last ${days} days.`,
          }),
          body((reports) => tls(h, reports))
        ),
        h.section.class("card3").children(
          CardHeader(h, {
            icon: Icon(h, ShieldCheck),
            title: "Mail sent as you",
            detail: `Who sent mail as your domains and whether it passed DMARC, as receivers reported it over the last ${days} days.`,
          }),
          body((reports) => dmarc(h, reports))
        )
      )
    );
  },
});

export const DeliveryReports = DeliveryReportsNoDeps.pipe(
  Component.provide(
    GetDeliveryReports.layer.pipe(Layer.provide(MailClient.layer))
  )
);
