import path from "node:path";

import { testWorkspaceStack } from "@open-workspace/core/testing";
import { Email } from "@open-workspace/email/alchemy";

import { Calendar } from "../../alchemy/index.ts";

/** Core, mail (invitations come and go by mail) and the calendar, wrapped by test/stack/worker.ts. */
export const { stack, stackName } = testWorkspaceStack({
  stack: "OpenWorkspaceCalendarTest",
  wrap: { entry: path.join(import.meta.dirname, "worker.ts") },
  modules: [Email(), Calendar()],
  // For backup.test.ts.
  backups: {},
});
