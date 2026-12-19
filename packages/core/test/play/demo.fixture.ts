export {
  bootstrapFor,
  demoApi,
  demoWorkspace,
  domain,
  kate,
  people,
  sam,
  scopes,
} from "../../testing/play/demo.ts";

export type { Workspace } from "../../testing/play/demo.ts";

/** GET /api/admin/updates when this is the latest release. */
export const upToDate = {
  ok: true,
  checkFailed: false,
  current: "0.8.0",
  latest: "0.8.0",
  releases: [],
} as const;
