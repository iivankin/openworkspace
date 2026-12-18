import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import { AdminAccess, AdminTarget } from "../admin.ts";
import { Authenticated, OAuthScope } from "../auth.ts";
import { ApiFailure } from "../failure.ts";
import {
  maxItems,
  maxLength,
  minLength,
  rule,
  TrimmedString,
  uniqueValues,
} from "../rules.ts";

/** Administration: teams and team membership. */

const ok = { ok: Schema.Literal(true) } as const;
const Done = Schema.Struct(ok);

export const TeamName = TrimmedString.check(minLength(2), maxLength(80));

export const TeamDescription = Schema.NullOr(
  TrimmedString.check(maxLength(240))
);

/** A handle released to SSO applications, such as engineering. */
export const TEAM_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export const TeamSlug = TrimmedString.check(
  minLength(2),
  maxLength(64),
  rule(
    (value: string) => TEAM_SLUG_PATTERN.test(value),
    "Invalid string: must match pattern /^[a-z0-9]+(?:-[a-z0-9]+)*$/u"
  )
);

const Id = Schema.String.check(minLength(1));

const Ids = (max: number) =>
  Schema.Array(Id).check(maxItems(max), uniqueValues);

/**
 * People on a team, each with the team permissions they hold: every one
 * when left out, as a new member gets them. The server refuses unknown
 * team permissions ("Permissions: Unknown team permission").
 */
export const TeamMembersInput = Schema.Array(
  Schema.Struct({
    userId: Id,
    permissions: Schema.optional(
      Schema.Array(Schema.String).check(maxItems(50), uniqueValues)
    ),
  })
).check(
  maxItems(500),
  rule(
    (members: readonly { readonly userId: string }[]) =>
      new Set(members.map((member) => member.userId)).size === members.length,
    "A person may only be added once"
  )
);

export const TeamInput = Schema.Struct({
  name: TeamName,
  slug: TeamSlug,
  description: TeamDescription,
  /** Everyone active in the workspace belongs; members are then ignored. Defaults to false. */
  everyone: Schema.optional(Schema.Boolean),
  members: TeamMembersInput,
  /** A restore keeps the team's own id. */
  importId: Schema.optional(
    Schema.String.check(
      rule(
        (value: string) => /^team_import_[0-9a-f]{64}$/u.test(value),
        "Invalid string: must match pattern /^team_import_[0-9a-f]{64}$/u"
      )
    )
  ),
});

export type TeamInput = typeof TeamInput.Type;

/**
 * A change to a team: only the fields given change, and of its members only
 * the people named, so a change someone else made meanwhile stays.
 */
export const TeamChange = Schema.Struct({
  name: Schema.optional(TeamName),
  slug: Schema.optional(TeamSlug),
  description: Schema.optional(TeamDescription),
  everyone: Schema.optional(Schema.Boolean),
  members: Schema.optional(
    Schema.Struct({
      /** People added, or whose team permissions change. */
      added: Schema.optional(TeamMembersInput),
      /** People taken off the team. */
      removed: Schema.optional(Ids(500)),
    }).check(
      rule(
        (input: {
          readonly added?: readonly { readonly userId: string }[] | undefined;
          readonly removed?: readonly string[] | undefined;
        }) =>
          !(input.added ?? []).some((member) =>
            (input.removed ?? []).includes(member.userId)
          ),
        "A person is either added or removed"
      )
    )
  ),
}).check(
  rule<object>(
    (input) => Object.values(input).some((value) => value !== undefined),
    "Provide at least one team change"
  )
);

export type TeamChange = typeof TeamChange.Type;

/** Teams to put a person on and take them off, besides Everyone. */
export const PersonTeamsChange = Schema.Struct({
  add: Ids(500),
  remove: Ids(500),
}).check(
  rule(
    (input: {
      readonly add: readonly string[];
      readonly remove: readonly string[];
    }) => !input.add.some((teamId) => input.remove.includes(teamId)),
    "A team can't be both added and removed"
  )
);

export type PersonTeamsChange = typeof PersonTeamsChange.Type;

const teamsScope = { allOf: ["admin.teams"] } as const;

export class AdminTeamsGroup extends HttpApiGroup.make("adminTeams")
  .add(
    HttpApiEndpoint.post("createTeam", "/api/admin/teams", {
      payload: TeamInput,
      success: Schema.Struct({ ...ok, teamId: Schema.String }).pipe(
        HttpApiSchema.status(201)
      ),
      error: ApiFailure,
    }).annotate(OAuthScope, teamsScope),
    HttpApiEndpoint.patch("updateTeam", "/api/admin/teams/:id", {
      params: { id: Schema.String },
      payload: TeamChange,
      success: Done,
      error: ApiFailure,
    }).annotate(OAuthScope, teamsScope),
    HttpApiEndpoint.delete("deleteTeam", "/api/admin/teams/:id", {
      params: { id: Schema.String },
      success: Done,
      error: ApiFailure,
    }).annotate(OAuthScope, teamsScope),
    HttpApiEndpoint.patch(
      "changePersonTeams",
      "/api/admin/teams/person/:userId",
      {
        params: { userId: Schema.String },
        payload: PersonTeamsChange,
        success: Done,
        error: ApiFailure,
      }
    )
      .annotate(OAuthScope, teamsScope)
      .annotate(AdminTarget, "userId")
  )
  .middleware(AdminAccess)
  .middleware(Authenticated) {}
