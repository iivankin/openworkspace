import { expect, test } from "bun:test";

import { isMailboxIcon } from "../../shared/addresses";

test.each([
  ["🛟", true],
  ["💳", true],
  // A ZWJ sequence, a skin tone, a flag, a keycap and a text-style symbol with VS16.
  ["🧑‍🍳", true],
  ["👋🏽", true],
  ["🇷🇸", true],
  ["1️⃣", true],
  ["☕️", true],
  // Two emoji, an emoji with text, plain text, a bare digit, a lone regional
  // indicator, a symbol without VS16, whitespace and nothing.
  ["🛟🛟", false],
  ["🛟 Care", false],
  ["CC", false],
  ["1", false],
  ["🇷", false],
  ["©", false],
  [" 🛟", false],
  ["", false],
])("isMailboxIcon(%p) is %p", (value, expected) => {
  expect(isMailboxIcon(value)).toBe(expected);
});
