import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Select } from "effect/ui/kit";
import { Check, ChevronDown } from "lucide";

import { Icon } from "../components/icon.ts";

const SelectFieldProps = Schema.Struct({
  /** The trigger's name: `aria-label`, unless a `<label for={id}>` names it. */
  label: Schema.String,
  /** The trigger's id, for a `<label for>`. */
  id: Schema.optional(Schema.String),
  /** "" while nothing is picked: the trigger shows `placeholder`. */
  value: Schema.String,
  items: Schema.Array(
    Schema.Struct({
      value: Schema.String,
      label: Schema.String,
      disabled: Schema.optional(Schema.Boolean),
    })
  ),
  placeholder: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  invalid: Schema.optional(Schema.Boolean),
  describedBy: Schema.optional(Schema.String),
  /** Named by a visible `<label for={id}>` instead of `aria-label`. */
  labelled: Schema.optional(Schema.Boolean),
  /** Extra classes on the trigger: `select-compact`, `select-suffix`. */
  class: Schema.optional(Schema.String),
});

const SelectFieldMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  Picked: { value: Schema.String },
});

const SelectFieldEvents = UiSchema.TaggedEnum({
  Picked: { value: Schema.String },
});

/**
 * The kit `Select`, styled like a form input: a button that shows the picked
 * label and opens a list in the top layer. Owns whether it's open; the
 * caller owns the value and hears `Picked`.
 */
const SelectFieldComponent = Html.component({
  name: "SelectField",
  props: SelectFieldProps,
  model: Schema.Struct({ open: Schema.Boolean }),
  message: SelectFieldMessage,
  events: SelectFieldEvents,
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    Picked: ($, { value }) =>
      value === $.props.value
        ? $.model
        : $.emit(SelectFieldEvents.Picked({ value })),
  },
  view: (h, model) => {
    const { props } = h;

    return Select(h, {
      props: {
        open: model.open,
        items: props.items,
        value: props.value === "" ? null : props.value,
        placeholder: props.placeholder,
        disabled: props.disabled === true,
        id: props.id,
        // The list opens under the trigger, never over it: a short list
        // over a form field hides what's around it.
        alignItemWithTrigger: false,
        side: "bottom",
        align: "start",
        sideOffset: 6,
        modal: false,
      },
      onEmit: {
        RequestedOpen: () => SelectFieldMessage.RequestedOpen(),
        RequestedClose: () => SelectFieldMessage.RequestedClose(),
        // Not `multiple`: the selection is one value, or none.
        Picked: ({ value }) => {
          const [picked] = [value ?? []].flat();

          return picked === undefined
            ? undefined
            : SelectFieldMessage.Picked({ value: picked });
        },
        Settled: () => undefined,
      },
      view: (select) =>
        h.span.class("select").children(
          select
            .trigger(
              h.button.class("select-trigger", props.class).attrs({
                "aria-label": props.labelled === true ? undefined : props.label,
                "aria-invalid": props.invalid === true ? "true" : undefined,
                "aria-describedby": props.describedBy,
              })
            )
            .children(
              select.value(h.span.class("select-value")),
              select
                .icon(h.span.class("select-icon"))
                .children(Icon(h, ChevronDown))
            ),
          select.positioner(h.div.class("pop select-pop")).children(
            select
              .popup(
                h.div.class("menu select-menu").attr("aria-label", props.label)
              )
              .children(
                props.items.map((item) =>
                  select
                    .item({
                      element: h.div.key(item.value).class("menu-item"),
                      value: item.value,
                    })
                    .children(
                      select
                        .itemText(h.div.class("select-item-text"))
                        .children(item.label),
                      select
                        .itemIndicator({
                          element: h.span.class("select-check"),
                          value: item.value,
                        })
                        ?.children(Icon(h, Check))
                    )
                )
              )
          )
        ),
    });
  },
});

/**
 * A select over labelled options, from the kit: the trigger is a combobox
 * named by `label` (or by a `<label for={id}>` with `labelled`), its list
 * opens below it, and the keyboard works as on a native select.
 */
export const SelectField = <M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly label: string;
    readonly value: string;
    readonly options: readonly (readonly [value: string, label: string])[];
    readonly onPick: (value: string) => M;
    readonly id?: string | undefined;
    readonly labelled?: boolean | undefined;
    readonly placeholder?: string | undefined;
    readonly disabled?: boolean | undefined;
    readonly invalid?: boolean | undefined;
    readonly describedBy?: string | undefined;
    readonly class?: string | undefined;
  }
) =>
  SelectFieldComponent(h, {
    key: options.key,
    props: {
      label: options.label,
      id: options.id,
      value: options.value,
      items: options.options.map(([value, label]) => ({ value, label })),
      placeholder: options.placeholder,
      disabled: options.disabled,
      invalid: options.invalid,
      describedBy: options.describedBy,
      labelled: options.labelled,
      class: options.class,
    },
    onEmit: {
      Picked: ({ value }) => options.onPick(value),
    },
  });
