import { describe, expect, it } from "bun:test";

import { fileKind } from "../../app/mail/format.ts";

describe("fileKind", () => {
  it.each([
    ["report.pdf", "PDF"],
    ["photo.final.JPEG", "JPEG"],
    ["page.xhtml", "XHTM"],
    ["README", "FILE"],
    [".gitignore", "FILE"],
    ["notes.", "FILE"],
    ["Offer for Mr. Smith and partners", "FILE"],
    ["", "FILE"],
  ])("%s → %s", (filename, kind) => {
    expect(fileKind(filename)).toBe(kind);
  });
});
