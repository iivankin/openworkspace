import { workspaceDomainRefusal } from "../../shared/workspace-domains.ts";

/**
 * What an address field on the workspace's domains holds: the local part the
 * person typed, the domain picked beside it, and, after a full address on an
 * unlisted domain was pasted or typed, that domain. Plain data for a Model.
 */
export type DomainAddressState = {
  readonly text: string;
  readonly domain: string;
  readonly rejectedDomain: string | null;
};

export const emptyDomainAddress = (domains: readonly string[]) => ({
  text: "",
  domain: domains[0] ?? "",
  rejectedDomain: null,
});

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

/**
 * Typing keeps the text as is. A full address (pasted, autofilled, or typed
 * and then left) settles: a listed domain becomes the picked one, an
 * unlisted one is remembered so the field can say which domains to use.
 */
export function settleAddressText(
  state: DomainAddressState,
  value: string,
  domains: readonly string[]
) {
  const { localPart, domain } = splitAddressText(value);

  // Left as it was (a blur after a rejected paste): the rejection stands,
  // so the address isn't quietly moved to the workspace's domain.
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

/** The full address the field holds, or why it can't be used. */
export function resolveDomainAddress(
  state: DomainAddressState,
  domains: readonly string[]
) {
  const { localPart, domain: typedDomain } = splitAddressText(state.text);

  const picked = domains.includes(state.domain)
    ? state.domain
    : (domains[0] ?? "");

  const domain = typedDomain || picked;
  const unlisted = state.rejectedDomain !== null || !domains.includes(domain);

  return {
    address: localPart && !unlisted ? `${localPart}@${domain}` : null,
    domain: picked,
    /** Shown under the field once a full address on another domain was settled. */
    error:
      state.rejectedDomain === null
        ? null
        : `${state.rejectedDomain} isn't a workspace domain. ${workspaceDomainRefusal(domains)}.`,
    /** Why the form can't be sent while the text names another domain, even mid-typing. */
    refusal: localPart && unlisted ? workspaceDomainRefusal(domains) : null,
  };
}
