import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { CoreApi } from "../../../shared/api/core-api";
import {
  changePersonTeams,
  createTeamFromInput,
  deleteTeam,
  updateTeam,
} from "../../admin/team-routes";
import { allTeamPermissionIds } from "../../modules";
import { AdminAccessLive } from "../admin-access";
import { fail } from "../request";
import { operation } from "./admin-people";

/** Team permissions the installed modules don't define are refused, as the zod schema did. */
const unknownTeamPermission = (
  members:
    | readonly { readonly permissions?: readonly string[] | undefined }[]
    | undefined
) => {
  const known = new Set(allTeamPermissionIds());

  return (members ?? []).some((member) =>
    member.permissions?.some((id) => !known.has(id))
  );
};

const refuseUnknown = (members: Parameters<typeof unknownTeamPermission>[0]) =>
  unknownTeamPermission(members)
    ? fail("BAD_REQUEST", "Permissions: Unknown team permission")
    : Effect.void;

export const AdminTeamsHandlers = HttpApiBuilder.group(
  CoreApi,
  "adminTeams",
  (handlers) =>
    handlers
      .handle("createTeam", ({ payload }) =>
        refuseUnknown(payload.members).pipe(
          Effect.andThen(operation((c) => createTeamFromInput(c, payload)))
        )
      )
      .handle("updateTeam", ({ params, payload }) =>
        refuseUnknown(payload.members?.added).pipe(
          Effect.andThen(operation((c) => updateTeam(c, params.id, payload)))
        )
      )
      .handle("deleteTeam", ({ params }) =>
        operation((c) => deleteTeam(c, params.id))
      )
      .handle("changePersonTeams", ({ params, payload }) =>
        operation((c) => changePersonTeams(c, params.userId, payload))
      )
).pipe(Layer.provide(AdminAccessLive));
