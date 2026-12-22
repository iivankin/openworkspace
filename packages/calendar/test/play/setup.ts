/** Preload for the calendar's Play tests (`bun run test:play`): the app with the calendar installed. */
import { fileURLToPath } from "node:url";

import { installPlayEnvironment } from "@open-workspace/core/testing/play/environment";

installPlayEnvironment({
  modules: [fileURLToPath(new URL("../../app/client.ts", import.meta.url))],
});
