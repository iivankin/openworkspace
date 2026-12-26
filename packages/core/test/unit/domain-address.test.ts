import { describe, expect, it } from "bun:test";

import {
  resolveAddress,
  settleAddressText,
  splitAddressText,
} from "../../app/ui/domain-address-field.ts";
import type { DomainAddress } from "../../app/ui/domain-address-field.ts";

const one = ["example.com"];
const several = ["example.com", "example.org", "example.co"];

const empty = (domain = "example.com") =>
  ({
    text: "",
    domain,
    rejectedDomain: null,
  }) satisfies DomainAddress;

describe("address fields on the workspace's mail domains", () => {
  it("splits typed or pasted text at its first @", () => {
    expect(splitAddressText(" ada ")).toEqual({
      localPart: "ada",
      domain: null,
    });
    expect(splitAddressText(" Ada@Example.ORG ")).toEqual({
      localPart: "Ada",
      domain: "example.org",
    });
    expect(splitAddressText("ada@")).toEqual({ localPart: "ada", domain: "" });
  });

  it("builds the address on the picked domain", () => {
    expect(resolveAddress({ ...empty(), text: "ada" }, one)).toEqual({
      address: "ada@example.com",
      error: null,
      refusal: null,
    });
    expect(
      resolveAddress({ ...empty("example.org"), text: "ada" }, several).address
    ).toBe("ada@example.org");
    expect(resolveAddress(empty(), one)).toEqual({
      address: null,
      error: null,
      refusal: "Enter the part before the @",
    });
  });

  it("moves a full address on a listed domain into the local part and the picker", () => {
    expect(settleAddressText(empty(), "ada@Example.org", several)).toEqual({
      text: "ada",
      domain: "example.org",
      rejectedDomain: null,
    });
    expect(settleAddressText(empty(), "ada@", one)).toEqual({
      text: "ada",
      domain: "example.com",
      rejectedDomain: null,
    });
  });

  it("keeps the local part of an address on another domain and says which domains to use", () => {
    const settled = settleAddressText(empty(), "ada@gmail.com", one);
    expect(settled).toEqual({
      text: "ada",
      domain: "example.com",
      rejectedDomain: "gmail.com",
    });
    expect(resolveAddress(settled, one)).toEqual({
      address: null,
      error:
        "gmail.com isn't a workspace domain. Use an address at example.com.",
      refusal: "Use an address at example.com.",
    });
    expect(
      resolveAddress(
        settleAddressText(empty(), "ada@gmail.com", several),
        several
      ).refusal
    ).toBe(
      "Use an address on one of the workspace's domains: example.com, example.org, example.co."
    );
  });

  it("blocks text that names another domain while it is still being typed", () => {
    const typing = { ...empty(), text: "ada@gmai" };
    expect(resolveAddress(typing, one)).toMatchObject({
      address: null,
      error: null,
      refusal: "Use an address at example.com.",
    });
    expect(
      resolveAddress({ ...empty(), text: "ada@example.org" }, several).address
    ).toBe("ada@example.org");
  });
});
