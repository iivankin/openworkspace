/**
 * The delivery status of a message sent from here: a small button beside
 * its time ("Delivered", "2/3 delivered", "Not sent"…) that opens each
 * recipient's outcome in plain words, with the SMTP detail underneath.
 */
import { Icon } from "@open-workspace/core/ui";
import type { Html } from "effect/ui/html";
import { Menu } from "effect/ui/kit";
import { Check, CheckCheck, CircleAlert, Clock3 } from "lucide";
import type { IconNode } from "lucide";

import type {
  MessageDetail,
  RecipientDeliveryStatus,
} from "../../shared/api/mail-schemas.ts";
import { fullDate } from "./format.ts";

type DeliveryFacts = Pick<
  MessageDetail,
  | "direction"
  | "toAddresses"
  | "ccAddresses"
  | "bccAddresses"
  | "transportState"
  | "transportError"
  | "deliveryStatuses"
>;

type Indicator = {
  readonly icon: IconNode;
  readonly label: string;
  readonly tone: "muted" | "ok" | "warning" | "danger";
};

const FAILED = new Set(["bounced", "failed", "rejected"]);

function recipients(message: DeliveryFacts) {
  return [
    ...new Set(
      [
        ...message.toAddresses,
        ...message.ccAddresses,
        ...message.bccAddresses,
      ].map((address) => address.trim().toLocaleLowerCase())
    ),
  ];
}

function indicatorOf(message: DeliveryFacts, total: number) {
  if (message.transportState === "unconfirmed") {
    return {
      icon: CircleAlert,
      label: "Unconfirmed",
      tone: "warning",
    } satisfies Indicator;
  }

  if (message.transportState === "failed") {
    return {
      icon: CircleAlert,
      label: "Not sent",
      tone: "danger",
    } satisfies Indicator;
  }

  if (!message.deliveryStatuses.length) {
    return { icon: Check, label: "Sent", tone: "muted" } satisfies Indicator;
  }

  const delivered = message.deliveryStatuses.filter(
    (item) => item.status === "delivered" || item.status === "complained"
  ).length;

  const failed = message.deliveryStatuses.filter((item) =>
    FAILED.has(item.status)
  ).length;

  const complained = message.deliveryStatuses.some(
    (item) => item.status === "complained"
  );

  const partly =
    delivered > 0 && total > 1 ? `${delivered}/${total} delivered` : null;

  if (failed > 0 || complained) {
    return {
      icon: CircleAlert,
      label: partly ?? (failed > 0 ? "Not delivered" : "Marked as spam"),
      tone: delivered > 0 ? "warning" : "danger",
    } satisfies Indicator;
  }

  if (total > 0 && delivered >= total) {
    return {
      icon: CheckCheck,
      label: "Delivered",
      tone: "ok",
    } satisfies Indicator;
  }

  return {
    icon: Clock3,
    label: partly ?? "Delivering",
    tone: "muted",
  } satisfies Indicator;
}

function statusLabel(status: RecipientDeliveryStatus | undefined) {
  if (!status) return "Awaiting status";

  switch (status.status) {
    case "delivered": {
      return "Delivered";
    }

    case "deferred": {
      return "Delivery delayed";
    }

    case "bounced": {
      return "Bounced";
    }

    case "failed": {
      return "Delivery failed";
    }

    case "rejected": {
      return "Rejected";
    }

    default: {
      return "Marked as spam";
    }
  }
}

/** Plain-language outcome; the SMTP detail stays available underneath. */
function explanation(status: RecipientDeliveryStatus | undefined) {
  if (!status) {
    return "Sent. Waiting for the recipient's server to report back.";
  }

  switch (status.status) {
    case "delivered": {
      return "Accepted by the recipient's mail server.";
    }

    case "deferred": {
      return "The recipient's server asked to try later. Delivery is retried automatically.";
    }

    case "bounced": {
      return "The recipient's server refused the message permanently.";
    }

    case "failed": {
      return "The message could not be delivered.";
    }

    case "rejected": {
      return "Rejected before delivery.";
    }

    default: {
      return "Delivered, but the recipient reported it as spam.";
    }
  }
}

function smtpMeaning(code: string) {
  if (code.startsWith("2")) return "OK";

  if (code.startsWith("4")) return "temporary failure";

  if (code.startsWith("5")) return "permanent failure";

  return null;
}

function technical(status: RecipientDeliveryStatus) {
  const meaning = status.smtpCode ? smtpMeaning(status.smtpCode) : null;

  return [
    status.smtpCode &&
      `SMTP ${status.smtpCode}${meaning ? ` (${meaning})` : ""}`,
    status.detail,
    fullDate(new Date(status.eventAt).toISOString()),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Nothing for a received message. */
export const DeliveryStatus = <M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly open: boolean;
    readonly message: DeliveryFacts;
    readonly onOpen: M;
    readonly onClose: M;
  }
) => {
  const { message } = options;

  if (message.direction !== "outgoing") return null;
  const addresses = recipients(message);

  const statuses = new Map(
    message.deliveryStatuses.map((status) => [
      status.recipient.toLocaleLowerCase(),
      status,
    ])
  );

  const indicator = indicatorOf(message, addresses.length);

  const note =
    message.transportState === "unconfirmed"
      ? `${message.transportError ? `${message.transportError} ` : ""}Submission could not be confirmed. Automatic resend is disabled because it could deliver a duplicate.`
      : message.transportState === "failed"
        ? message.transportError ||
          "The message could not be prepared for sending."
        : null;

  return Menu(h, {
    key: options.key,
    props: {
      open: options.open,
      items:
        note === null
          ? addresses.map((value) => ({ value, label: value }))
          : [],
      side: "bottom",
      align: "end",
      sideOffset: 6,
    },
    onEmit: {
      RequestedOpen: () => options.onOpen,
      RequestedClose: () => options.onClose,
      Picked: () => options.onClose,
      Highlighted: () => undefined,
      RequestedQuery: () => undefined,
      Settled: () => undefined,
    },
    view: (menu) =>
      h.span.class("mx-menu").children(
        menu
          .trigger({
            element: h.button
              .class("mx-delivery", `is-${indicator.tone}`)
              .attrs({
                type: "button",
                "aria-label": `Delivery status: ${indicator.label}`,
              }),
          })
          .children(Icon(h, indicator.icon), h.span(indicator.label)),
        menu.positioner(h.div.class("pop")).children(
          menu.popup(h.div.class("menu mx-delivery-menu")).children(
            h.div.class("menu-heading").children("Delivery status"),
            note === null
              ? addresses.map((address) => {
                  const status = statuses.get(address);

                  return menu
                    .item({
                      element: h.div.key(address).class("mx-delivery-row"),
                      value: address,
                    })
                    .children(
                      h.span
                        .class("mx-delivery-head")
                        .children(
                          h.b(address),
                          h.span.children(statusLabel(status))
                        ),
                      h.small(explanation(status)),
                      status &&
                        h.small
                          .class("mx-delivery-tech")
                          .children(technical(status))
                    );
                })
              : h.p.class("mx-delivery-note").children(note)
          )
        )
      ),
  });
};
