import { Icon } from "@open-workspace/core/ui";
import { Effect } from "effect";
import { Mount } from "effect/ui";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Menu, Toolbar } from "effect/ui/kit";
import type { IconNode } from "lucide";

/** A kit `Toolbar`'s parts, as its `view` closure gets them. */
export type ToolbarParts = Parameters<Parameters<typeof Toolbar>[1]["view"]>[0];

/**
 * Where a control sits in a `MailToolbar`: the toolbar's parts and the
 * control's item. The toolbar owns the item's `disabled` and tab stop.
 */
export type ToolSlot = {
  readonly toolbar: ToolbarParts;
  readonly value: string;
};

/**
 * One entry of a `MailToolbar`: a control drawn with its slot (the arrow
 * keys move between them), or content between controls (a count, a gap).
 */
export type Tool<M, R = never> =
  | {
      readonly value: string;
      readonly disabled?: boolean;
      /**
       * Off: disabled, it leaves the arrow keys' order and is truly
       * `disabled` (a checkbox the kit would only make read-only).
       */
      readonly focusableWhenDisabled?: boolean;
      readonly draw: (tool: ToolSlot) => View.Content<M, R>;
    }
  | { readonly content: View.Content<M, R> };

/**
 * A kit `Toolbar`: one Tab stop, the arrow keys move between its controls.
 * `false`/`null` entries are skipped, so a caller lists the controls a state
 * shows inline.
 */
export const MailToolbar = <M, R = never>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly label: string;
    readonly class: string;
    readonly tools: readonly (Tool<M, R> | false | null | undefined)[];
  }
) => {
  const tools = options.tools.filter(
    (tool): tool is Tool<M, R> => tool !== false && tool != null
  );

  return Toolbar(h, {
    key: options.key,
    props: {
      items: tools.flatMap((tool) =>
        "value" in tool
          ? [
              {
                value: tool.value,
                disabled: tool.disabled === true,
                focusableWhenDisabled: tool.focusableWhenDisabled !== false,
              },
            ]
          : []
      ),
    },
    view: (toolbar) =>
      toolbar
        .root(h.div.class(options.class).attr("aria-label", options.label))
        .children(
          tools.map((tool) =>
            "value" in tool
              ? tool.draw({ toolbar, value: tool.value })
              : tool.content
          )
        ),
  });
};

export type MenuEntry = {
  readonly value: string;
  readonly label: string;
  readonly danger?: boolean;
  readonly icon?: IconNode;
  /** Read aloud instead of the label, when the label leans on its place. */
  readonly ariaLabel?: string;
  readonly disabled?: boolean;
};

/**
 * A button that opens a list of actions. The caller owns `open` and gets
 * `onOpen`/`onClose`/`onPick` messages; the popup sits in the top layer.
 */
export const ActionMenu = <M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly open: boolean;
    readonly label: string;
    readonly icon: IconNode;
    readonly text?: string;
    readonly triggerClass?: string;
    /** Which edges line up: "start" for a trigger on the left. */
    readonly align?: "start" | "end";
    readonly heading?: string;
    readonly disabled?: boolean;
    readonly items: readonly MenuEntry[];
    readonly onOpen: M;
    readonly onClose: M;
    readonly onPick: (value: string) => M;
    /** Its trigger is this toolbar item, which then owns `disabled`. */
    readonly tool?: ToolSlot;
  }
) => {
  const { tool } = options;

  return Menu(h, {
    key: options.key,
    props: {
      open: options.open,
      items: options.items.map((item) => ({
        value: item.value,
        label: item.label,
        disabled: item.disabled === true,
      })),
      disabled:
        tool === undefined
          ? options.disabled === true
          : tool.toolbar.isDisabled(tool.value),
      side: "bottom",
      align: options.align ?? "end",
      sideOffset: 6,
    },
    onEmit: {
      RequestedOpen: () => options.onOpen,
      RequestedClose: () => options.onClose,
      Picked: ({ value }) => options.onPick(String(value)),
      Highlighted: () => undefined,
      RequestedQuery: () => undefined,
      Settled: () => undefined,
    },
    view: (menu) => {
      const trigger = menu.trigger({
        element: h.button.class(options.triggerClass ?? "mx-icon-btn").attrs({
          type: "button",
          "aria-label": options.label,
          "data-hint": options.label,
        }),
      });

      return h.span.class("mx-menu").children(
        (tool === undefined
          ? trigger
          : tool.toolbar.button({ element: trigger, value: tool.value })
        ).children(
          Icon(h, options.icon),
          options.text === undefined
            ? null
            : h.span.class("mx-btn-text").children(options.text)
        ),
        menu.positioner(h.div.class("pop")).children(
          menu.popup(h.div.class("menu")).children(
            options.heading === undefined
              ? null
              : h.div.class("menu-heading").children(options.heading),
            options.items.map((item) =>
              menu
                .item({
                  element: h.div
                    .key(item.value)
                    .class("menu-item", item.danger === true && "danger")
                    .attr("aria-label", item.ariaLabel),
                  value: item.value,
                })
                .children(
                  item.icon === undefined ? null : Icon(h, item.icon),
                  item.label
                )
            )
          )
        )
      );
    },
  });
};

/** A toolbar button with an icon and a label read aloud (and shown as a tooltip). */
export const IconButton = <M>(
  h: Html.H<M>,
  options: {
    readonly label: string;
    readonly icon: IconNode;
    readonly onPress: M;
    readonly text?: string;
    readonly danger?: boolean;
    readonly disabled?: boolean;
    /** Shown pressed (`aria-pressed`), for a button that toggles a panel. */
    readonly pressed?: boolean;
    /** It is this toolbar item, which then owns `disabled`. */
    readonly tool?: ToolSlot;
  }
) => {
  const button = h.button
    .class(
      "mx-icon-btn",
      options.text !== undefined && "mx-with-text",
      options.danger === true && "danger",
      options.pressed === true && "on"
    )
    .attrs({
      type: "button",
      "aria-label": options.label,
      "data-hint": options.label,
      "aria-pressed":
        options.pressed === undefined
          ? undefined
          : options.pressed
            ? "true"
            : "false",
    });

  return (
    options.tool === undefined
      ? button.disabled(options.disabled ?? false)
      : options.tool.toolbar.button({
          element: button,
          value: options.tool.value,
        })
  )
    .on("click", options.onPress)
    .children(
      Icon(h, options.icon),
      options.text === undefined
        ? null
        : h.span.class("mx-btn-text").children(options.text)
    );
};

/**
 * The hint an icon button shows (`data-hint`, its label) while hovered or
 * focused from the keyboard: one at a time, drawn in the top layer.
 */
export const ShowHints = Mount.make("mail/ShowHints", {}, (node: HTMLElement) =>
  Effect.callback<never>(() => {
    const doc = node.ownerDocument;
    let tip: HTMLElement | null = null;
    let current: HTMLElement | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const hide = () => {
      clearTimeout(timer);
      tip?.remove();
      tip = null;
      current = null;
    };

    const show = (target: HTMLElement) => {
      if (target === current) return;
      hide();
      current = target;
      timer = setTimeout(() => {
        const text = target.dataset["hint"];

        if (!text || !target.isConnected) return;
        tip = doc.createElement("div");
        tip.className = "mx-hint";
        tip.setAttribute("role", "tooltip");
        tip.dataset["slot"] = "tooltip-content";
        tip.popover = "manual";
        tip.textContent = text;
        doc.body.append(tip);
        tip.showPopover();
        const box = target.getBoundingClientRect();
        const width = tip.offsetWidth;

        const left = Math.min(
          Math.max(4, box.left + box.width / 2 - width / 2),
          doc.documentElement.clientWidth - width - 4
        );

        tip.style.left = `${left}px`;
        tip.style.top = `${box.bottom + 6}px`;
      }, 400);
    };

    const hinted = (event: Event) =>
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-hint]")
        : null;

    const over = (event: PointerEvent) => {
      const target = hinted(event);

      if (target && event.pointerType !== "touch") show(target);
    };

    const out = (event: PointerEvent) => {
      const target = hinted(event);
      const to = event.relatedTarget;

      // Moving onto the button's own icon or text isn't leaving it.
      if (target && !(to instanceof Node && target.contains(to))) hide();
    };

    const focus = (event: FocusEvent) => {
      const target = hinted(event);

      if (target?.matches(":focus-visible")) show(target);
    };

    node.addEventListener("pointerover", over);
    node.addEventListener("pointerout", out);
    node.addEventListener("focusin", focus);
    node.addEventListener("focusout", hide);
    node.addEventListener("pointerdown", hide);
    doc.addEventListener("keydown", hide);
    doc.addEventListener("scroll", hide, true);

    return Effect.sync(() => {
      hide();
      node.removeEventListener("pointerover", over);
      node.removeEventListener("pointerout", out);
      node.removeEventListener("focusin", focus);
      node.removeEventListener("focusout", hide);
      node.removeEventListener("pointerdown", hide);
      doc.removeEventListener("keydown", hide);
      doc.removeEventListener("scroll", hide, true);
    });
  })
);
