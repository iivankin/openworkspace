import { demoSeed, devWorkspaceStack } from "@open-workspace/core/dev";
import { Email } from "@open-workspace/email/alchemy";

import { Calendar } from "../alchemy/index.ts";

/**
 * Core, mail and the calendar on your machine (`bun run dev` here): core's
 * demo, whose sign-in seeds mail's sample mail and the calendar's week.
 */
const { stack, stackName } = devWorkspaceStack({
  stack: "OpenWorkspaceCalendarDev",
  modules: [Email(), Calendar()],
  seed: [demoSeed],
  port: Number(process.env.PORT ?? 5174),
});

export { stackName };

export default stack;
