import path from "node:path";

import { testWorkspaceStack } from "@open-workspace/core/testing";

import { Calendar } from "../../alchemy/index.ts";

/** Core and the calendar, without mail: what the calendar does on its own. */
export const { stack, stackName } = testWorkspaceStack({
  stack: "OpenWorkspaceCalendarMaillessTest",
  wrap: { entry: path.join(import.meta.dirname, "worker.ts") },
  modules: [Calendar()],
});
