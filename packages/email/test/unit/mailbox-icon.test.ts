import { expect, test } from "bun:test";

import { isMailboxIcon, oneEmojiByProperties } from "../../shared/addresses";

const cases: [string, boolean][] = [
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
  // A tag flag (England), a family, and a symbol that needs VS16 with it.
  ["🏴󠁧󠁢󠁥󠁮󠁧󠁿", true],
  ["👨‍👩‍👧", true],
  ["©️", true],
  ["🛟‍", false],
  // Skin tones on symbols that are text without one, and such a symbol bare.
  ["\u{270C}\u{1F3FD}", true],
  ["\u{1F590}\u{1F3FD}", true],
  ["\u{1F575}\u{1F3FD}\u200D\u2642\uFE0F", true],
  ["\u{270C}", false],
];

test.each(cases)("isMailboxIcon(%p) is %p", (value, expected) => {
  expect(isMailboxIcon(value)).toBe(expected);
});

// Where the `v` flag isn't known (Safari before 17), the same answers.
test.each(cases)(
  "isMailboxIcon(%p) without the v flag is %p",
  (value, expected) => {
    expect(isMailboxIcon(value, oneEmojiByProperties)).toBe(expected);
  }
);
