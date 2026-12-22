import { deployTestStack } from "@open-workspace/core/testing";

// Preloaded by `bun run test:stack`'s second run: core and the calendar, no mail.
await deployTestStack(() => import("./stack.ts"));
