import type { Validation } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Field, fieldValidationProps, Input } from "effect/ui/kit";

/**
 * For a field that takes an address, a link or a handle: a phone's keyboard
 * neither capitalizes nor "corrects" what is typed (kat → karma).
 */
export const verbatim = {
  autocapitalize: "none",
  autocorrect: "off",
  spellcheck: "false",
} as const;

/**
 * A labelled text field with its error under it: label above, 44px input,
 * accent focus ring, the error in words that say how to fix it.
 * `field` comes from a `Validation` state; pass `error` for a server error.
 */
export const TextField = <M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly label: string;
    readonly value: string;
    readonly onUpdate: (value: string) => M;
    readonly onBlur?: M;
    readonly field?: Validation.Field<unknown> | undefined;
    readonly error?: string | null | undefined;
    readonly help?: string | undefined;
    readonly type?: "text" | "email" | "url" | "password" | "search" | "number";
    readonly placeholder?: string | undefined;
    /** What the value follows and no one types here, such as the start of a link. */
    readonly prefix?: string | undefined;
    readonly suffix?: string | undefined;
    readonly disabled?: boolean | undefined;
    readonly autocomplete?: string | undefined;
    /** Takes an address, a link or a handle, not words. See `verbatim`. */
    readonly verbatim?: boolean | undefined;
    readonly inputmode?: "email" | "url" | undefined;
  }
) => {
  const invalid =
    options.field?._tag === "Invalid" ? options.field.errors[0] : undefined;

  const error = invalid ?? options.error ?? undefined;

  const validation = options.field
    ? fieldValidationProps(options.field)
    : undefined;

  return Field(h, {
    key: options.key,
    props: {
      ...validation,
      disabled: options.disabled ?? false,
      invalid: error !== undefined,
      described: error === undefined && options.help !== undefined,
    },
    view: (field) => {
      let control = field.control(h.input).attrs({
        type: options.type ?? "text",
        placeholder: options.placeholder,
        autocomplete: options.autocomplete,
        inputmode: options.inputmode,
        ...(options.verbatim === true && verbatim),
      });

      if (options.onBlur !== undefined) {
        control = control.on("blur", options.onBlur);
      }

      const input = Input(h, {
        element: control,
        props: { value: options.value },
        onUpdate: ({ value }) => options.onUpdate(value),
      });

      return field
        .root(h.div.class("f", error !== undefined && "bad"))
        .children(
          field.label(h.label.class("l")).children(options.label),
          options.prefix === undefined
            ? options.suffix === undefined
              ? input
              : h.span.class("suffix").children(input, h.em(options.suffix))
            : h.span
                .class("prefix")
                .children(h.em.children(h.bdi(options.prefix)), input),
          error === undefined
            ? options.help !== undefined &&
                field.description(h.span.class("help"))?.children(options.help)
            : field.error(h.span.class("err"))?.children(error)
        );
    },
  });
};
