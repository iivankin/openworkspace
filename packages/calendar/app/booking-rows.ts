import { CopyButton } from "@open-workspace/core/ui";
import type { Html } from "effect/ui/html";
import { Switch } from "effect/ui/kit";

import type { BookingType, TeamBookingType } from "../shared/api";
import { hoursText } from "./booking-dialogs";
import { durationText } from "./dates";
import { zoneText } from "./zones";

/** Booking pages in a list, the same in Settings and on a team's page: what each offers, its link, and its controls. */

type Page = BookingType | TeamBookingType;

/** What a page offers, in a line; hours of another zone than the reader's say whose they are. */
export const pageFacts = (type: Page, timeZone: string | null) => [
  durationText(type.duration),
  timeZone === null || type.timeZone === timeZone
    ? hoursText(type.weekly)
    : `${hoursText(type.weekly)} (${zoneText(type.timeZone)})`,
  ...(type.enabled ? [] : ["Off"]),
];

export function bookingRows<M, T extends Page>(
  h: Html.H<M>,
  {
    label,
    types,
    detail,
    actions,
  }: {
    readonly label: string;
    readonly types: readonly T[];
    /** What's under a page's title. */
    readonly detail: (type: T) => readonly string[];
    /** Left out where the pages aren't the person's to change. */
    readonly actions?: {
      /** Opens the dialog an address names. */
      readonly open: (dialog: string) => M;
      readonly toggle: (id: string, enabled: boolean) => M;
    };
  }
) {
  return h.ul
    .class("group cal-rows")
    .attr("aria-label", label)
    .children(
      types.map((type) =>
        h.li
          .key(type.id)
          .class("row")
          .children(
            h.div
              .class("grow")
              .children(h.b(type.title), h.small(detail(type).join(" · "))),
            h.div.class("row-trail").children(
              CopyButton(h, {
                key: `copy-${type.id}`,
                props: { text: type.url, label: `Copy link to ${type.title}` },
              }),
              actions && [
                h.button
                  .class("link")
                  .attrs({ type: "button", "aria-label": `Edit ${type.title}` })
                  .on("click", actions.open(`type:${type.id}`))
                  .children("Edit"),
                h.button
                  .class("link link-danger")
                  .attrs({
                    type: "button",
                    "aria-label": `Delete ${type.title}`,
                  })
                  .on("click", actions.open(`delete-type:${type.id}`))
                  .children("Delete"),
                Switch(h, {
                  props: { checked: type.enabled, disabled: false },
                  onToggle: ({ checked }) => actions.toggle(type.id, checked),
                  view: (parts) =>
                    parts
                      .root(
                        h.button
                          .class("switch switch-sm")
                          .attr("aria-label", `Bookable: ${type.title}`)
                      )
                      .children(parts.thumb(h.span.class("thumb"))),
                }),
              ]
            )
          )
      )
    );
}
