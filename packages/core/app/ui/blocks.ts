import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";
import { RotateCw } from "lucide";

import { Icon } from "../components/icon.ts";
import type { HostShared } from "../modules/contract.ts";

/**
 * Small view functions shared by every area. They hold no state: pages own
 * their Models and pass messages in.
 */

/** A page's title and the sentence under it. */
export const PageHeader = <M>(h: Html.H<M>, title: string, lede?: string) =>
  h.header
    .class("ph")
    .children(
      h.h1(title),
      lede !== undefined && h.p.class("lede").children(lede)
    );

/** Rows on a white card with hairlines between them. */
export const Group = <M>(h: Html.H<M>) => h.div.class("group");

/** One row of a Group: optional leading visual, a title and line under it, and a trailing control. */
export const Row = <M>(
  h: Html.H<M>,
  options: {
    readonly key?: string;
    readonly lead?: View.Content<M, HostShared>;
    readonly title: string;
    readonly detail?: string | View.Content<M, HostShared>;
    readonly trail?: View.Content<M, HostShared> | false | null | undefined;
  }
) => {
  const row = options.key === undefined ? h.div : h.div.key(options.key);

  return row
    .class("row")
    .children(
      options.lead ?? null,
      h.div
        .class("grow")
        .children(
          h.b(options.title),
          options.detail !== undefined && h.small(options.detail)
        ),
      options.trail ?? null
    );
};

/** A state that needs someone to act, at the top of a card: one sentence, how to fix it, an action. */
export const Banner = <M>(
  h: Html.H<M>,
  options: {
    readonly title: string;
    readonly detail?: string;
    readonly action?: View.Content<M, HostShared>;
  }
) =>
  h.div
    .class("banner")
    .attr("role", "status")
    .children(
      h.div.children(
        h.b(options.title),
        options.detail !== undefined && h.small(options.detail)
      ),
      options.action ?? null
    );

/** An invitation to act instead of a bare button: what it is, why, and the action. */
export const DashedPrompt = <M>(
  h: Html.H<M>,
  options: {
    readonly title: string;
    readonly detail: string;
    readonly action: View.Content<M, HostShared>;
  }
) =>
  h.div
    .class("dashed")
    .children(h.p.children(h.b(options.title), options.detail), options.action);

/**
 * Halves sit side by side in pairs. The second of each pair gets
 * `pair-end`, so the CSS draws the divider and keeps both cells of a row on
 * the same lines; a half left without a partner takes the whole row.
 */
const pairUp = <F extends { readonly half?: boolean }>(facts: readonly F[]) => {
  let open = false;

  return facts.map((fact, index) => {
    if (fact.half !== true) {
      open = false;

      return { fact, half: false, pairEnd: false };
    }

    open = !open;

    if (open && facts[index + 1]?.half !== true) {
      open = false;

      return { fact, half: false, pairEnd: false };
    }

    return { fact, half: true, pairEnd: !open };
  });
};

/** Facts read first, edited on demand: label above value. */
export const Facts = <M>(
  h: Html.H<M>,
  facts: readonly {
    readonly label: string;
    readonly value: string | View.Content<M, HostShared>;
    readonly mono?: boolean;
    readonly trail?: View.Content<M, HostShared>;
    readonly half?: boolean;
  }[]
) =>
  h.dl.class("facts").children(
    pairUp(facts).map(({ fact, half, pairEnd }) =>
      h.div
        .key(fact.label)
        .class(half && "half", pairEnd && "pair-end")
        .children(
          h.dt(fact.label),
          h.dd.class(fact.mono === true && "code").children(fact.value),
          fact.trail ?? null
        )
    )
  );

/** A chip for a state that isn't the default: "Coming", "Waiting for DNS", "Invited". */
export const Chip = <M>(
  h: Html.H<M>,
  text: string,
  tone: "ok" | "warn" | "blue" | "quiet" = "quiet"
) => h.span.class("chip", `chip-${tone}`).children(text);

/** Nothing here yet: what will appear and how to make it appear. */
export const EmptyState = <M>(
  h: Html.H<M>,
  options: {
    readonly icon?: IconNode;
    readonly title: string;
    readonly detail: string;
    readonly action?: View.Content<M, HostShared>;
  }
) =>
  h.div
    .class("empty-state")
    .children(
      options.icon !== undefined &&
        h.span.class("empty-icon").children(Icon(h, options.icon)),
      h.b(options.title),
      h.p(options.detail),
      options.action ?? null
    );

/** The placeholder while a query loads, shaped like rows. */
export const LoadingRows = <M>(h: Html.H<M>, rows = 3) =>
  h.div
    .class("group loading")
    .attr("aria-busy", "true")
    .children(
      Array.from({ length: rows }, (_, index) =>
        h.div.key(String(index)).class("row skel")
      )
    );

/**
 * A Home panel's placeholder while it loads: bars where its rows go. Like
 * every placeholder it shows after 150ms (`.loading`), so a quick load goes
 * straight from the panel's title to its rows, all at once.
 */
export const PanelLoading = <M>(
  h: Html.H<M>,
  rows: number,
  /** Rows of two lines, as an event and its place. */
  lines: 1 | 2 = 1
) =>
  h.div
    .class("panel-loading loading")
    .attr("aria-busy", "true")
    .children(
      Array.from({ length: rows }, (_, index) =>
        h.span
          .key(String(index))
          .class("panel-skel", lines === 2 && "panel-skel-tall")
      )
    );

/** A query that failed: what happened and that reloading helps. */
export const LoadFailed = <M>(
  h: Html.H<M>,
  what: string,
  message?: string,
  /** Sent by a Retry button beside the sentence; without it, none. */
  onRetry?: M
) =>
  h.div
    .class("banner banner-warn")
    .attr("role", "alert")
    .children(
      h.div.children(
        h.b(`Couldn't load ${what}`),
        h.small(message ?? "Check your connection, then try again.")
      ),
      onRetry !== undefined &&
        h.button
          .class("btn btn-quiet btn-sm")
          .attr("type", "button")
          .on("click", onRetry)
          .children(Icon(h, RotateCw), "Retry")
    );
