import { and, asc, eq, gt } from "drizzle-orm";
import type { Context } from "hono";
import { z } from "zod";

import { dbscRegistrationHeader, deviceChallenge } from "./auth/dbsc";
import { setSessionContext } from "./auth/middleware";
import { mockAuthAllowed } from "./auth/mock";
import { sessionUserDetails } from "./auth/permissions";
import { lookupSession } from "./auth/session";
import type { SessionCompanion } from "./auth/session";
import { workspaceDomains } from "./config/domains";
import { createDb } from "./db/client";
import { sessions, teamMembers, teams, users } from "./db/schema";
import type { AppEnv } from "./env";
import { timed } from "./lib/server-timing";
import { workspaceModules } from "./modules";
import { brandingQuery, workspaceBranding } from "./workspace-branding";

const installedQuery: SessionCompanion = ({ db }) =>
  db.select({ id: users.id }).from(users).limit(1);

const brandingCompanion: SessionCompanion = ({ db }) => brandingQuery(db);

/** At most this many of a person's teams are named on Home. */
const MAX_ACCOUNT_TEAMS = 50;

/** The signed-in person's address, by the session's token. */
const accountEmailCompanion: SessionCompanion = ({ db, tokenHash, now }) =>
  db
    .select({ email: users.email })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
    .limit(1);

/** The teams they are a member of, Everyone aside (everybody is in it), by name. */
const accountTeamsCompanion: SessionCompanion = ({ db, tokenHash, now }) =>
  db
    .select({ name: teams.name })
    .from(sessions)
    .innerJoin(teamMembers, eq(teamMembers.userId, sessions.userId))
    .innerJoin(
      teams,
      and(eq(teams.id, teamMembers.teamId), eq(teams.everyone, false))
    )
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
    .orderBy(asc(teams.name))
    .limit(MAX_ACCOUNT_TEAMS);

const accountEmailRowsSchema = z.array(z.object({ email: z.string() }));
const accountTeamRowsSchema = z.array(z.object({ name: z.string() }));

/** What `installedQuery` and `brandingCompanion` return. */
const installedRowsSchema = z.array(z.object({ id: z.string() }));

const brandingRowsSchema = z.array(
  z.object({ key: z.string(), value: z.string() })
);

/**
 * GET /api/bootstrap, the browser app's first request: whether the workspace
 * is set up, who is signed in, and, given the URL's `path`, what each module
 * shows there first (`WorkspaceModule.bootstrap`), keyed by module name.
 * The session, the installation check, the workspace's branding and the modules'
 * companion statements are one D1 batch; the modules' loads then run in
 * parallel.
 */
export async function loadBootstrap(
  c: Context<AppEnv>,
  query: { path?: string | undefined; search?: string | undefined }
) {
  const { path } = query;

  const modules =
    path === undefined
      ? []
      : workspaceModules().flatMap((module) =>
          module.bootstrap ? [{ name: module.name, ...module.bootstrap }] : []
        );

  const lookup = await timed(c, "d1", "session", () =>
    lookupSession(c, [
      installedQuery,
      brandingCompanion,
      accountEmailCompanion,
      accountTeamsCompanion,
      ...modules.map((module) => module.companion ?? (() => null)),
    ])
  );

  const [installed, branding, accountEmail, accountTeams, ...companions] =
    lookup.companions;

  const installedResult = installedRowsSchema.safeParse(installed);
  const brandingResult = brandingRowsSchema.safeParse(branding);

  // Without a session cookie no companion ran: the same two reads, batched.
  const [installedRows, brandingRows] =
    installedResult.success && brandingResult.success
      ? [installedResult.data, brandingResult.data]
      : await timed(c, "d1", "installed", () => {
          const db = createDb(c.env.DB);

          return db.batch([
            db.select({ id: users.id }).from(users).limit(1),
            brandingQuery(db),
          ]);
        });

  const { logoUrl, name } = workspaceBranding(brandingRows);
  const hasUsers = installedRows.length > 0;
  const { session } = lookup;

  // A session not bound yet (from before, or its browser didn't manage at
  // sign-in) is offered it again: a browser that can binds it now.
  if (session && !session.deviceBound) {
    c.header(
      "Secure-Session-Registration",
      dbscRegistrationHeader(await deviceChallenge(c.env, session.id))
    );
  }

  // Read only with a valid session: these companions depend on who it is.
  const emailRows = accountEmailRowsSchema.safeParse(accountEmail);
  const teamRows = accountTeamRowsSchema.safeParse(accountTeams);

  const account =
    session && emailRows.success && emailRows.data[0]
      ? {
          email: emailRows.data[0].email,
          teams: teamRows.success ? teamRows.data.map((team) => team.name) : [],
        }
      : undefined;

  const slices = new Map<string, object>();

  if (session && path !== undefined) {
    setSessionContext(c, session);
    const search = new URLSearchParams(query.search ?? "");
    await Promise.all(
      modules.map(async (module, index) => {
        try {
          slices.set(
            module.name,
            await module.load(c, {
              pathname: path,
              search,
              companion: companions[index],
            })
          );
        } catch (error) {
          // The module's screens ask for their data themselves.
          console.error(
            `Module ${module.name} could not add its startup data`,
            error
          );
        }
      })
    );
  }

  return {
    ok: true as const,
    needsBootstrap: !hasUsers,
    /** Before setup, the mail domains the first administrator's address may use, primary first. */
    setupDomains: hasUsers ? [] : workspaceDomains(),
    authenticated: Boolean(session),
    /**
     * Signed in, but the workspace keeps only sessions bound to the
     * device: "pending" while the browser may still bind this one,
     * "required" once it didn't.
     */
    deviceBinding: lookup.deviceBinding ?? null,
    sessionVersion: session?.authTime.getTime() ?? null,
    user: session ? sessionUserDetails(session.user) : null,
    /** Signed in: their address and teams, for the account card on Home. */
    ...(account && { account }),
    mockAuthEnabled: mockAuthAllowed(c),
    /** The logo an administrator uploaded, or null. */
    workspaceLogoUrl: logoUrl,
    /** The name an administrator gave the workspace, or null. */
    workspaceName: name,
    /** Each module's startup data, as its client module's `seed` reads it. */
    modules: Object.fromEntries(slices),
  };
}
