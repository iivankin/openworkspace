/**
 * Administration → Single sign-on apps on the HttpApi: OIDC clients an
 * administrator registers, SAML applications, and their provisioning (SCIM).
 * The checks are the Hono routes' (the section guard and deployment-managed
 * records run as middleware, before the payload), with the same sentences.
 */
import { X509Certificate } from "node:crypto";

import { waitUntil } from "cloudflare:workers";
import { and, eq, ne } from "drizzle-orm";
import { Effect, Layer } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import type { Context } from "hono";

import { CoreApi } from "../../../shared/api/core-api";
import { apiFailure } from "../../../shared/api/failure";
import type { ApiFailure, ApiFailureCode } from "../../../shared/api/failure";
import type {
  AppKind,
  OidcClientChange,
  OidcClientInput,
  SamlApplicationChange,
  SamlApplicationInput,
} from "../../../shared/api/groups/admin-apps";
import { isPrivilegedScope } from "../../../shared/oidc";
import { followAccessChange } from "../../admin/access-changes";
import { provisioningSummaries } from "../../admin/provisioning-routes";
import { hasKnownTeamIds } from "../../admin/records";
import { actsAsAdministrator } from "../../auth/permissions";
import { createDb } from "../../db/client";
import type { Database } from "../../db/client";
import {
  oidcClients,
  samlApplications,
  scimConnections,
} from "../../db/schema";
import type { AppEnv } from "../../env";
import { hashToken, randomToken } from "../../lib/crypto";
import { createId } from "../../lib/ids";
import {
  changedClientStatements,
  clientChangeSessions,
  endOidcSessions,
  sendBackchannelLogouts,
} from "../../oidc/backchannel-logout";
import { isKnownScope } from "../../oidc/scopes";
import { insertOidcAudit } from "../../oidc/service";
import {
  samlChangeStatements,
  savedSamlAppStatements,
} from "../../saml/app-statements";
import { samlConfiguration } from "../../saml/configuration";
import {
  ENTITY_ID_LOCKED_MESSAGE,
  entityIdLocked,
  lockedEntityId,
} from "../../saml/entity-id";
import { SamlError, samlError } from "../../saml/errors";
import {
  requestScimSync,
  resetScimSyncState,
  sameScimServer,
  saveScimConnection,
  scimApplicationEnabled,
  testScimConnection,
} from "../../scim/sync";
import { accessTeamStatements } from "../../sso/access-team-statements";
import { samlCertificate } from "../../sso/app-checks";
import { AdminAccessLive } from "../admin-access";
import { RejectDeploymentManagedLive } from "../deployment-managed";
import { plainJson as asJson, run, WorkerRequest } from "../request";

/** A refusal a handler's async body answers with, as `apiError` did in the Hono routes. */
class Refusal {
  constructor(readonly failure: ApiFailure) {}
}

type Outcome<A> =
  | { readonly _tag: "value"; readonly value: A }
  | { readonly _tag: "refused"; readonly failure: ApiFailure };

function refuse(code: ApiFailureCode, message: string): never {
  throw new Refusal(apiFailure(code, message));
}

/**
 * Runs a handler's body with the request's context: a `Refusal` becomes the
 * call's failure, a SAML problem the request can fix a BAD_REQUEST (the SAML
 * settings' `onError`), anything else what `run` makes of it.
 */
const handle = <A>(body: (c: Context<AppEnv>, db: Database) => Promise<A>) =>
  Effect.gen(function* () {
    const c = yield* WorkerRequest;

    const outcome = yield* run<Outcome<A>>(async () => {
      try {
        return { _tag: "value", value: await body(c, createDb(c.env.DB)) };
      } catch (error) {
        if (error instanceof Refusal) {
          return { _tag: "refused", failure: error.failure };
        }

        if (error instanceof SamlError && error.status < 500) {
          return {
            _tag: "refused",
            failure: apiFailure("BAD_REQUEST", error.message),
          };
        }

        throw error;
      }
    });

    if (outcome._tag === "refused") return yield* Effect.fail(outcome.failure);

    return outcome.value;
  });

/** `handle` for a change of who may use which app: once stored, lost access is revoked and provisioned apps sync (`changesAccess`). */
const handleAccessChange = <A>(
  body: (c: Context<AppEnv>, db: Database) => Promise<A>
) =>
  handle(async (c, db) => {
    const value = await body(c, db);
    await followAccessChange(c, false);

    return value;
  });

const done = { ok: true as const };

// --- OIDC clients -----------------------------------------------------------

/** Workspace scopes the installed modules don't know are refused, as the zod schema did. */
function refuseUnknownScopes(scopes: readonly string[] | undefined) {
  if (scopes?.some((scope) => !isKnownScope(scope))) {
    refuse("BAD_REQUEST", "Allowed scopes: Unknown scope");
  }
}

async function refuseRegistration(
  c: Context<AppEnv>,
  db: Database,
  input: OidcClientInput
) {
  refuseUnknownScopes(input.allowedScopes);
  refusePrivilegedClient(c, input);

  if (
    !(await hasKnownTeamIds(
      db,
      input.accessTeams.map((team) => team.teamId)
    ))
  ) {
    refuse("BAD_REQUEST", "Unknown team");
  }
}

/**
 * Where an app that holds mail or administration scopes, or skips consent,
 * sends what people approve (its redirect, origin and back-channel
 * addresses) and its secret are administrators' to change: whoever could
 * point it elsewhere and take its secret would get what an administrator
 * later approves for it. `change` is null for a new secret.
 */
function refuseLockedClient(
  c: Context<AppEnv>,
  client: {
    trusted: boolean;
    allowedScopes: readonly string[];
    redirectUris?: readonly string[];
    postLogoutRedirectUris?: readonly string[];
    allowedOrigins?: readonly string[];
    backchannelLogoutUri?: string | null;
  },
  change: {
    redirectUris: readonly string[];
    postLogoutRedirectUris: readonly string[];
    allowedOrigins: readonly string[];
    backchannelLogoutUri: string | null;
  } | null
) {
  if (
    actsAsAdministrator(c) ||
    !(client.trusted || client.allowedScopes.some(isPrivilegedScope))
  ) {
    return;
  }

  const same = (a: readonly string[] | undefined, b: readonly string[]) =>
    JSON.stringify([...(a ?? [])].toSorted()) ===
    JSON.stringify([...b].toSorted());

  if (
    change &&
    same(client.redirectUris, change.redirectUris) &&
    same(client.postLogoutRedirectUris, change.postLogoutRedirectUris) &&
    same(client.allowedOrigins, change.allowedOrigins) &&
    (client.backchannelLogoutUri ?? null) === change.backchannelLogoutUri
  ) {
    return;
  }

  refuse(
    "FORBIDDEN",
    "Only administrators can change where an app with workspace or administration access sends people, or its secret"
  );
}

/**
 * Skipping consent, and scopes that reach mail or administration, are for
 * administrators to give an app: an app manager could otherwise hand an app
 * of theirs everyone's mail. What the app already has may stay as it is.
 */
function refusePrivilegedClient(
  c: Context<AppEnv>,
  input: { trusted: boolean; allowedScopes: readonly string[] },
  current?: { trusted: boolean; allowedScopes: readonly string[] }
) {
  if (actsAsAdministrator(c)) return;

  if (input.trusted && !current?.trusted) {
    refuse(
      "FORBIDDEN",
      "Only administrators can let an app skip the consent screen"
    );
  }

  const added = input.allowedScopes.filter(
    (scope) =>
      isPrivilegedScope(scope) && !current?.allowedScopes.includes(scope)
  );

  if (added.length) {
    refuse(
      "FORBIDDEN",
      "Only administrators can let an app ask for workspace or administration access"
    );
  }
}

async function createOidcClient(
  c: Context<AppEnv>,
  db: Database,
  input: OidcClientInput
) {
  await refuseRegistration(c, db, input);

  const id = createId("cli");

  const clientSecret =
    input.clientType === "confidential" ? `owsec_${randomToken()}` : undefined;

  const now = new Date();

  // Nothing on a new client can be taken: its id is new, its access
  // teams known and distinct. Any failure is the server's.
  await db.batch([
    db.insert(oidcClients).values({
      id,
      name: input.name,
      clientType: input.clientType,
      secretHash: clientSecret ? await hashToken(clientSecret) : null,
      redirectUris: [...input.redirectUris],
      postLogoutRedirectUris: [...input.postLogoutRedirectUris],
      backchannelLogoutUri: input.backchannelLogoutUri,
      allowedOrigins: [...input.allowedOrigins],
      allowedScopes: [...input.allowedScopes],
      trusted: input.trusted,
      enabled: input.enabled,
      requirePkce: input.clientType === "public" || input.requirePkce,
      createdByUserId: c.get("user").id,
      createdAt: now,
      updatedAt: now,
    }),
    ...accessTeamStatements(
      db,
      { protocol: "oidc", id },
      input.accessTeams.map((team) => ({ ...team }))
    ),
    insertOidcAudit(db, {
      eventType: "client.created",
      actorUserId: c.get("user").id,
      clientId: id,
    }),
  ]);

  return {
    ok: true as const,
    clientId: id,
    clientSecret: clientSecret ?? null,
  };
}

async function updateOidcClient(
  c: Context<AppEnv>,
  db: Database,
  clientId: string,
  input: OidcClientChange
) {
  const [client] = await db
    .select({
      id: oidcClients.id,
      clientType: oidcClients.clientType,
      allowedScopes: oidcClients.allowedScopes,
      enabled: oidcClients.enabled,
      trusted: oidcClients.trusted,
      redirectUris: oidcClients.redirectUris,
      postLogoutRedirectUris: oidcClients.postLogoutRedirectUris,
      allowedOrigins: oidcClients.allowedOrigins,
      backchannelLogoutUri: oidcClients.backchannelLogoutUri,
    })
    .from(oidcClients)
    .where(
      and(eq(oidcClients.id, clientId), eq(oidcClients.registration, "admin"))
    )
    .limit(1);

  if (!client) refuse("NOT_FOUND", "OIDC client not found");
  refuseUnknownScopes(input.allowedScopes);

  const next = { ...client, ...input };
  refuseLockedClient(c, client, next);
  refusePrivilegedClient(c, next, client);

  if (client.clientType !== next.clientType) {
    refuse("BAD_REQUEST", "Client type cannot be changed after creation");
  }

  if (
    !(await hasKnownTeamIds(
      db,
      (input.accessTeams ?? []).map((team) => team.teamId)
    ))
  ) {
    refuse("BAD_REQUEST", "Unknown team");
  }

  const now = new Date();
  const sessions = await clientChangeSessions(db, client, next);

  const copy = (values: readonly string[] | undefined) =>
    values === undefined ? undefined : [...values];

  await db.batch([
    db
      .update(oidcClients)
      .set({
        name: input.name,
        clientType: input.clientType,
        redirectUris: copy(input.redirectUris),
        postLogoutRedirectUris: copy(input.postLogoutRedirectUris),
        backchannelLogoutUri: input.backchannelLogoutUri,
        allowedOrigins: copy(input.allowedOrigins),
        allowedScopes: copy(input.allowedScopes),
        trusted: input.trusted,
        enabled: input.enabled,
        requirePkce: client.clientType === "public" || input.requirePkce,
        updatedAt: now,
      })
      .where(eq(oidcClients.id, clientId)),
    ...changedClientStatements(
      db,
      clientId,
      input.accessTeams?.map((team) => ({ ...team }))
    ),
    ...sessions.statements,
    insertOidcAudit(db, {
      eventType: "client.updated",
      actorUserId: c.get("user").id,
      clientId,
    }),
  ]);

  waitUntil(sendBackchannelLogouts(c.env, await sessions.after()));

  return done;
}

async function deleteOidcClient(
  c: Context<AppEnv>,
  db: Database,
  clientId: string
) {
  // Apps that registered themselves (MCP) are managed elsewhere.
  const [client] = await db
    .select({ id: oidcClients.id })
    .from(oidcClients)
    .where(
      and(eq(oidcClients.id, clientId), eq(oidcClients.registration, "admin"))
    )
    .limit(1);

  if (!client) refuse("NOT_FOUND", "OIDC client not found");

  // Its sessions end with it: read who to tell, and where, before they go.
  const { statements, logouts } = await endOidcSessions(db, { clientId });

  await db.batch([
    ...statements,
    db.delete(oidcClients).where(eq(oidcClients.id, clientId)),
    insertOidcAudit(db, {
      eventType: "client.deleted",
      actorUserId: c.get("user").id,
      clientId,
    }),
  ]);

  waitUntil(sendBackchannelLogouts(c.env, logouts));

  return done;
}

async function rotateOidcClientSecret(
  c: Context<AppEnv>,
  db: Database,
  clientId: string
) {
  const [client] = await db
    .select({
      type: oidcClients.clientType,
      trusted: oidcClients.trusted,
      allowedScopes: oidcClients.allowedScopes,
    })
    .from(oidcClients)
    .where(
      and(eq(oidcClients.id, clientId), eq(oidcClients.registration, "admin"))
    )
    .limit(1);

  if (!client) refuse("NOT_FOUND", "OIDC client not found");
  refuseLockedClient(c, client, null);

  if (client.type !== "confidential") {
    refuse("BAD_REQUEST", "Public clients do not use secrets");
  }

  const clientSecret = `owsec_${randomToken()}`;
  await db.batch([
    db
      .update(oidcClients)
      .set({ secretHash: await hashToken(clientSecret), updatedAt: new Date() })
      .where(eq(oidcClients.id, clientId)),
    insertOidcAudit(db, {
      eventType: "client.secret_rotated",
      actorUserId: c.get("user").id,
      clientId,
    }),
  ]);

  return { ok: true as const, clientSecret };
}

// --- SAML applications ------------------------------------------------------

async function checkSamlRegistration(
  db: Database,
  input: SamlApplicationInput
) {
  if (
    !(await hasKnownTeamIds(
      db,
      input.accessTeams.map((team) => team.teamId)
    ))
  ) {
    refuse("BAD_REQUEST", "Unknown team");
  }

  const checked = samlCertificate(input);

  if ("problem" in checked) refuse("BAD_REQUEST", checked.problem);

  return checked.certificate;
}

async function createSamlApplication(
  c: Context<AppEnv>,
  db: Database,
  input: SamlApplicationInput
) {
  const certificate = await checkSamlRegistration(db, input);
  const id = createId("sapp");
  const now = new Date();

  try {
    await db.batch(
      savedSamlAppStatements(
        db,
        {
          id,
          name: input.name,
          entityId: input.entityId,
          acsUrl: input.acsUrl,
          nameIdFormat: input.nameIdFormat,
          emailAttributeName: input.emailAttributeName,
          nameAttributeName: input.nameAttributeName,
          groupsAttributeName: input.groupsAttributeName,
          firstNameAttributeName: input.firstNameAttributeName,
          lastNameAttributeName: input.lastNameAttributeName,
          signResponse: input.signResponse,
          requireSignedAuthnRequests: input.requireSignedAuthnRequests,
          spSigningCertificate: certificate,
          allowIdpInitiated: input.allowIdpInitiated,
          enabled: input.enabled,
          createdByUserId: c.get("user").id,
          createdAt: now,
          updatedAt: now,
        },
        input.accessTeams.map((team) => ({ ...team }))
      )
    );
  } catch (error) {
    const [conflict] = await db
      .select({ id: samlApplications.id })
      .from(samlApplications)
      .where(eq(samlApplications.entityId, input.entityId))
      .limit(1);

    if (conflict) refuse("CONFLICT", "SAML Entity ID is already registered");
    throw error;
  }

  return { ok: true as const, applicationId: id };
}

async function updateSamlApplication(
  db: Database,
  applicationId: string,
  input: SamlApplicationChange
) {
  const [application] = await db
    .select({
      entityId: samlApplications.entityId,
      spSigningCertificate: samlApplications.spSigningCertificate,
      requireSignedAuthnRequests: samlApplications.requireSignedAuthnRequests,
    })
    .from(samlApplications)
    .where(eq(samlApplications.id, applicationId))
    .limit(1);

  if (!application) refuse("NOT_FOUND", "SAML application not found");

  if (
    !(await hasKnownTeamIds(
      db,
      (input.accessTeams ?? []).map((team) => team.teamId)
    ))
  ) {
    refuse("BAD_REQUEST", "Unknown team");
  }

  const checked = samlCertificate({ ...application, ...input });

  if ("problem" in checked) refuse("BAD_REQUEST", checked.problem);

  const { accessTeams, ...fields } = input;

  const signingChanged =
    input.spSigningCertificate !== undefined ||
    input.requireSignedAuthnRequests !== undefined;

  try {
    await db.batch([
      db
        .update(samlApplications)
        .set({
          ...fields,
          entityId:
            input.entityId === undefined
              ? undefined
              : lockedEntityId(db, input.entityId),
          // Keep the validated signing requirement and certificate together.
          spSigningCertificate: signingChanged
            ? checked.certificate
            : undefined,
          requireSignedAuthnRequests: signingChanged
            ? (input.requireSignedAuthnRequests ??
              application.requireSignedAuthnRequests)
            : undefined,
          updatedAt: new Date(),
        })
        .where(eq(samlApplications.id, applicationId)),
      ...samlChangeStatements(
        db,
        applicationId,
        accessTeams?.map((team) => ({ ...team }))
      ),
    ]);
  } catch (error) {
    if (entityIdLocked(error)) refuse("CONFLICT", ENTITY_ID_LOCKED_MESSAGE);

    const [conflict] = await db
      .select({ id: samlApplications.id })
      .from(samlApplications)
      .where(
        and(
          eq(samlApplications.entityId, input.entityId ?? application.entityId),
          ne(samlApplications.id, applicationId)
        )
      )
      .limit(1);

    if (conflict) refuse("CONFLICT", "SAML Entity ID is already registered");
    throw error;
  }

  return done;
}

/** This identity provider's signing certificate, to upload into an app: PEM, or DER (`format=cer`). */
function idpCertificate(c: Context<AppEnv>, format: string | undefined) {
  if (format !== undefined && format !== "pem" && format !== "cer") {
    refuse(
      "BAD_REQUEST",
      'Format: Invalid option: expected one of "pem"|"cer"'
    );
  }

  let pem: string;

  try {
    pem = samlConfiguration(c.env).certificatePem;
  } catch (error) {
    refuse("UNAVAILABLE", samlError(error).message);
  }

  const certificate = new X509Certificate(pem);
  const extension = format ?? "pem";

  const headers = {
    "cache-control": "no-store",
    "content-disposition": `attachment; filename="openworkspace-saml.${extension}"`,
  };

  return extension === "pem"
    ? HttpServerResponse.text(certificate.toString(), {
        contentType: "application/x-pem-file",
        headers,
      })
    : HttpServerResponse.uint8Array(new Uint8Array(certificate.raw), {
        contentType: "application/pkix-cert",
        headers,
      });
}

// --- Provisioning (SCIM) ----------------------------------------------------

function connectionColumn(kind: AppKind) {
  return kind === "oidc-clients"
    ? scimConnections.oidcClientId
    : scimConnections.samlApplicationId;
}

async function applicationExists(db: Database, kind: AppKind, id: string) {
  const rows =
    kind === "oidc-clients"
      ? await db
          .select({ id: oidcClients.id })
          .from(oidcClients)
          // Self-registered MCP clients have no provisioning.
          .where(
            and(eq(oidcClients.id, id), eq(oidcClients.registration, "admin"))
          )
      : await db
          .select({ id: samlApplications.id })
          .from(samlApplications)
          .where(eq(samlApplications.id, id));

  return rows.length > 0;
}

const provisioning = (kind: AppKind) => ({
  status: (id: string) =>
    handle(async (_c, db) => {
      const summaries = await provisioningSummaries(db, { kind, id });

      const summary = summaries.get(
        kind === "oidc-clients" ? `oidc:${id}` : `saml:${id}`
      );

      return {
        ok: true as const,
        provisioning: summary ? plainJson(summary) : null,
      };
    }),

  save: (
    id: string,
    input: { enabled: boolean; baseUrl: string; token?: string }
  ) =>
    handle(async (c, db) => {
      if (!(await applicationExists(db, kind, id))) {
        refuse("NOT_FOUND", "Application not found");
      }

      const saved = await saveScimConnection(
        db,
        kind === "oidc-clients"
          ? { oidcClientId: id }
          : { samlApplicationId: id },
        { ...input, verifyTokenChange: true }
      );

      if ("refused" in saved) refuse("BAD_REQUEST", saved.refused);

      if (saved.connection.enabled) {
        await requestScimSync(c.env, [saved.connection.id]);
      }

      return done;
    }),

  remove: (id: string) =>
    handle(async (_c, db) => {
      // People already provisioned stay in the application.
      await db.delete(scimConnections).where(eq(connectionColumn(kind), id));

      return done;
    }),

  sync: (id: string) =>
    handle(async (c, db) => {
      const [connection] = await db
        .select({
          id: scimConnections.id,
          enabled: scimConnections.enabled,
          applicationEnabled: scimApplicationEnabled(db),
        })
        .from(scimConnections)
        .where(eq(connectionColumn(kind), id));

      if (!connection) refuse("NOT_FOUND", "Provisioning is not set up");

      if (!connection.enabled) {
        refuse("BAD_REQUEST", "Turn provisioning on first");
      }

      if (!connection.applicationEnabled) {
        refuse("BAD_REQUEST", "Turn on sign-in before syncing");
      }

      await resetScimSyncState(db, connection.id);
      await requestScimSync(c.env, [connection.id]);

      return done;
    }),

  test: (id: string, input: { baseUrl: string; token?: string }) =>
    handle(async (_c, db) => {
      const [saved] = input.token
        ? []
        : await db
            .select()
            .from(scimConnections)
            .where(eq(connectionColumn(kind), id))
            .limit(1);

      const token =
        input.token ??
        (saved && sameScimServer(saved.baseUrl, input.baseUrl)
          ? saved.token
          : undefined);

      if (!token) {
        refuse(
          "BAD_REQUEST",
          saved
            ? "The SCIM URL moved to another server; enter the token for it"
            : "Enter the application's SCIM token"
        );
      }

      return {
        ok: true as const,
        ...(await testScimConnection(input.baseUrl, token)),
      };
    }),
});

/** A value as JSON carries it: Dates as ISO strings. */
function plainJson<T>(value: T) {
  // SAFETY: the endpoint's success schema describes the value's JSON form
  // (Dates as ISO strings), and HttpApi checks it when encoding the response.
  return asJson(value) as never;
}

const oidcProvisioning = provisioning("oidc-clients");
const samlProvisioning = provisioning("saml-applications");

export const AdminAppsHandlers = HttpApiBuilder.group(
  CoreApi,
  "adminApps",
  (handlers) =>
    handlers
      .handle("validateOidcClient", ({ payload }) =>
        handle(async (c, db) => {
          await refuseRegistration(c, db, payload);

          return done;
        })
      )
      .handle("createOidcClient", ({ payload }) =>
        handleAccessChange((c, db) => createOidcClient(c, db, payload))
      )
      .handle("updateOidcClient", ({ params, payload }) =>
        handleAccessChange((c, db) =>
          updateOidcClient(c, db, params.id, payload)
        )
      )
      .handle("deleteOidcClient", ({ params }) =>
        handleAccessChange((c, db) => deleteOidcClient(c, db, params.id))
      )
      .handle("rotateOidcClientSecret", ({ params }) =>
        handle((c, db) => rotateOidcClientSecret(c, db, params.id))
      )
      .handle("oidcProvisioning", ({ params }) =>
        oidcProvisioning.status(params.id)
      )
      .handle("oidcSaveProvisioning", ({ params, payload }) =>
        oidcProvisioning.save(params.id, payload)
      )
      .handle("oidcRemoveProvisioning", ({ params }) =>
        oidcProvisioning.remove(params.id)
      )
      .handle("oidcSyncProvisioning", ({ params }) =>
        oidcProvisioning.sync(params.id)
      )
      .handle("oidcTestProvisioning", ({ params, payload }) =>
        oidcProvisioning.test(params.id, payload)
      )
      .handle("parseSamlMetadata", ({ payload }) =>
        handle(async () => {
          // Loaded here: it parses XML, which few requests need.
          const { fetchSpMetadata, parseSpMetadata } =
            await import("../../saml/sp-metadata");

          const xml =
            "url" in payload ? await fetchSpMetadata(payload.url) : payload.xml;

          return { ok: true as const, draft: parseSpMetadata(xml) };
        })
      )
      .handle("validateSamlApplication", ({ payload }) =>
        handle(async (_c, db) => {
          await checkSamlRegistration(db, payload);

          return done;
        })
      )
      .handle("createSamlApplication", ({ payload }) =>
        handleAccessChange((c, db) => createSamlApplication(c, db, payload))
      )
      .handle("samlApplication", ({ params, query }) =>
        handle(async (c, db) => {
          // The provider's own certificate shares this path (see the endpoint).
          if (params.id === "idp-certificate") {
            return idpCertificate(c, query.format);
          }

          const [application] = await db
            .select({
              spSigningCertificate: samlApplications.spSigningCertificate,
            })
            .from(samlApplications)
            .where(eq(samlApplications.id, params.id))
            .limit(1);

          if (!application) refuse("NOT_FOUND", "SAML application not found");

          return { ok: true as const, ...application };
        })
      )
      .handle("updateSamlApplication", ({ params, payload }) =>
        handleAccessChange((_c, db) =>
          updateSamlApplication(db, params.id, payload)
        )
      )
      .handle("deleteSamlApplication", ({ params }) =>
        handleAccessChange(async (_c, db) => {
          const removed = await db
            .delete(samlApplications)
            .where(eq(samlApplications.id, params.id))
            .returning({ id: samlApplications.id });

          if (removed.length === 0) {
            refuse("NOT_FOUND", "SAML application not found");
          }

          return done;
        })
      )
      .handle("samlProvisioning", ({ params }) =>
        samlProvisioning.status(params.id)
      )
      .handle("samlSaveProvisioning", ({ params, payload }) =>
        samlProvisioning.save(params.id, payload)
      )
      .handle("samlRemoveProvisioning", ({ params }) =>
        samlProvisioning.remove(params.id)
      )
      .handle("samlSyncProvisioning", ({ params }) =>
        samlProvisioning.sync(params.id)
      )
      .handle("samlTestProvisioning", ({ params, payload }) =>
        samlProvisioning.test(params.id, payload)
      )
).pipe(Layer.provide([AdminAccessLive, RejectDeploymentManagedLive]));
