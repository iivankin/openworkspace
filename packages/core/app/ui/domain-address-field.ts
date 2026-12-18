import { Schema } from "effect";
import type { Html } from "effect/ui/html";
import { Field } from "effect/ui/kit";

import { workspaceDomainRefusal } from "../../shared/workspace-domains.ts";
import { SelectField } from "./select-field.ts";

/**
 * An address on the workspace's mail domains: the person types the local
 * part, and the domain sits inside the field on the right, fixed with one
 * domain and a compact picker with several. A pasted full address fills both.
 *
 * Keep `DomainAddress` in the Model and record edits with `changeAddress`,
 * `settleAddress` (on blur) and `pickDomain`; `resolveAddress` gives the
 * address to submit, or why it can't be used.
 */
export const DomainAddress = Schema.Struct({
  text: Schema.String,
  /** The picked domain; "" until one is picked, which means the primary. */
  domain: Schema.String,
  /** A full address on an unlisted domain was pasted or typed: that domain. */
  rejectedDomain: Schema.NullOr(Schema.String),
});

export type DomainAddress = typeof DomainAddress.Type;

export const emptyAddress: DomainAddress = {
  text: "",
  domain: "",
  rejectedDomain: null,
};

/** Splits typed or pasted text at its first "@": the local part, and the domain after it (null without one). */
export function splitAddressText(value: string) {
  const trimmed = value.trim();
  const separator = trimmed.indexOf("@");

  if (separator === -1) return { localPart: trimmed, domain: null };

  return {
    localPart: trimmed.slice(0, separator).trim(),
    domain: trimmed
      .slice(separator + 1)
      .trim()
      .toLowerCase(),
  };
}

/** The picked domain, falling back to the primary when the pick isn't listed (domains can arrive later). */
const pickedDomain = (state: DomainAddress, domains: readonly string[]) =>
  domains.includes(state.domain) ? state.domain : (domains[0] ?? "");

/**
 * Folds a full address into the field: the local part stays in the text and
 * a listed domain becomes the picked one; an unlisted domain is remembered,
 * so the field can say which domains to use.
 */
export function settleAddressText(
  state: DomainAddress,
  value: string,
  domains: readonly string[]
) {
  const { localPart, domain } = splitAddressText(value);

  // Left as it was (a blur after a rejected paste): the rejection stands.
  if (domain === null) {
    return value === state.text
      ? state
      : { ...state, text: value, rejectedDomain: null };
  }

  if (domain === "") return { ...state, text: localPart, rejectedDomain: null };

  if (domains.includes(domain)) {
    return { text: localPart, domain, rejectedDomain: null };
  }

  return { ...state, text: localPart, rejectedDomain: domain };
}

/** Typing keeps the text as is; a paste, autofill or drop settles a full address at once. */
export const changeAddress = (
  state: DomainAddress,
  value: string,
  settle: boolean,
  domains: readonly string[]
) =>
  settle
    ? settleAddressText(state, value, domains)
    : { ...state, text: value, rejectedDomain: null };

/** On blur: a typed full address settles. */
export const settleAddress = (
  state: DomainAddress,
  domains: readonly string[]
) =>
  splitAddressText(state.text).domain === null
    ? state
    : settleAddressText(state, state.text, domains);

export const pickDomain = (state: DomainAddress, domain: string) => ({
  ...state,
  domain,
  rejectedDomain: null,
});

/** The full address the field holds, or why it can't be used. */
export function resolveAddress(
  state: DomainAddress,
  domains: readonly string[]
) {
  const { localPart, domain: typedDomain } = splitAddressText(state.text);
  const domain = typedDomain || pickedDomain(state, domains);
  const unlisted = state.rejectedDomain !== null || !domains.includes(domain);

  return {
    address: localPart && !unlisted ? `${localPart}@${domain}` : null,
    /** Shown under the field once a full address on another domain was settled. */
    error:
      state.rejectedDomain === null
        ? null
        : `${state.rejectedDomain} isn't a workspace domain. ${workspaceDomainRefusal(domains)}.`,
    /** Why the address can't be submitted, even mid-typing. */
    refusal: localPart
      ? unlisted
        ? `${workspaceDomainRefusal(domains)}.`
        : null
      : "Enter the part before the @",
  };
}

/** Edits a browser makes in one go (paste, drop, autofill), as opposed to keystrokes. */
const settles = (inputType: string | undefined) =>
  inputType === undefined ||
  !(
    inputType === "insertText" ||
    inputType === "insertCompositionText" ||
    inputType.startsWith("delete")
  );

export const DomainAddressField = <M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly label: string;
    readonly state: DomainAddress;
    readonly domains: readonly string[];
    /** An error to show now (after a submit), e.g. `resolveAddress(...).refusal`. */
    readonly error: string | null;
    readonly help?: string;
    readonly placeholder?: string;
    readonly disabled?: boolean;
    readonly onChange: (value: string, settle: boolean) => M;
    readonly onBlur: M;
    readonly onPickDomain: (domain: string) => M;
  }
) => {
  const domain = pickedDomain(options.state, options.domains);
  const typingDomain = splitAddressText(options.state.text).domain !== null;

  const error =
    resolveAddress(options.state, options.domains).error ??
    options.error ??
    undefined;

  return Field(h, {
    key: options.key,
    props: {
      disabled: options.disabled ?? false,
      invalid: error !== undefined,
      described: error === undefined && options.help !== undefined,
    },
    view: (field) =>
      field.root(h.div.class("f", error !== undefined && "bad")).children(
        field.label(h.label.class("l")).children(options.label),
        h.span.class("suffix", "domain-address").children(
          field
            .control(h.input)
            .attrs({
              type: "text",
              inputmode: "email",
              // A new address: there is nothing to fill in.
              autocomplete: "off",
              autocapitalize: "none",
              autocorrect: "off",
              spellcheck: "false",
              placeholder: options.placeholder,
            })
            .value(options.state.text)
            .on("input", ({ value, inputType }) =>
              options.onChange(value, settles(inputType))
            )
            .on("blur", options.onBlur),
          options.domains.length > 1
            ? SelectField(h, {
                key: `${options.key}-domain`,
                label: "Domain",
                value: domain,
                options: options.domains.map((name) => [name, `@${name}`]),
                disabled: options.disabled ?? false,
                class: typingDomain
                  ? "select-suffix domain-pick dim"
                  : "select-suffix domain-pick",
                onPick: options.onPickDomain,
              })
            : h.em
                .class(typingDomain && "dim")
                .attr("title", `@${domain}`)
                .children(`@${domain}`)
        ),
        error === undefined
          ? options.help !== undefined &&
              field.description(h.span.class("help"))?.children(options.help)
          : field.error(h.span.class("err"))?.children(error)
      ),
  });
};
