import { deployTestStack } from "@open-workspace/core/testing";

// Preloaded by `bun run test:stack`: core, mail and the calendar, deployed once for the run.
await deployTestStack(() => import("./stack.ts"));
