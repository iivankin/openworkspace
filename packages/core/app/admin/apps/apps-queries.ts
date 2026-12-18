import { CoreApi } from "@open-workspace/core/shared/api";
import { AsyncResult } from "effect/reactivity";
import { Query, UiHttpApi } from "effect/ui";

import { CoreClient } from "../../services/core-client.ts";
import { AdminStateTag } from "../admin-queries.ts";

/**
 * Single sign-on apps' reads and writes. The list itself is part of
 * `GetAdminState`; every write that changes an app invalidates it.
 */

/** One app's provisioning status; saving, syncing or stopping it invalidates it. */
export const ProvisioningTag = Query.Tag("admin/provisioning");

/** A SAML app's signing certificate, which the overview leaves out. */
export const SamlApplicationTag = Query.Tag("admin/saml-application");

type ProvisioningResult = AsyncResult.AsyncResult<
  { readonly provisioning: { readonly syncing: boolean } | null },
  unknown
>;

const whileSyncing = (result: ProvisioningResult) =>
  AsyncResult.isSuccess(result) && result.value.provisioning?.syncing
    ? ("3 seconds" as const)
    : undefined;

const common = {
  api: CoreApi,
  client: CoreClient,
  group: "adminApps",
} as const;

const changesApps = () => [AdminStateTag];

/** GET /api/admin/saml-applications/:id */
export class GetSamlApplication extends UiHttpApi.QueryService<GetSamlApplication>()(
  "admin/GetSamlApplication",
  {
    ...common,
    endpoint: "samlApplication",
    staleTime: "Infinity",
    tags: [SamlApplicationTag],
  }
) {}

/** GET /api/admin/oidc-clients/:id/provisioning. Polled while a sync runs. */
export class GetOidcProvisioning extends UiHttpApi.QueryService<GetOidcProvisioning>()(
  "admin/GetOidcProvisioning",
  {
    ...common,
    endpoint: "oidcProvisioning",
    staleTime: "10 seconds",
    refetchInterval: whileSyncing,
    tags: [ProvisioningTag],
  }
) {}

/** GET /api/admin/saml-applications/:id/provisioning. Polled while a sync runs. */
export class GetSamlProvisioning extends UiHttpApi.QueryService<GetSamlProvisioning>()(
  "admin/GetSamlProvisioning",
  {
    ...common,
    endpoint: "samlProvisioning",
    staleTime: "10 seconds",
    refetchInterval: whileSyncing,
    tags: [ProvisioningTag],
  }
) {}

/** POST /api/admin/oidc-clients: the secret comes back once. */
export class CreateOidcClient extends UiHttpApi.CommandService<CreateOidcClient>()(
  "admin/CreateOidcClient",
  {
    ...common,
    endpoint: "createOidcClient",
    invalidates: changesApps,
  }
) {}

export class UpdateOidcClient extends UiHttpApi.CommandService<UpdateOidcClient>()(
  "admin/UpdateOidcClient",
  {
    ...common,
    endpoint: "updateOidcClient",
    invalidates: () => [AdminStateTag, ProvisioningTag],
  }
) {}

export class DeleteOidcClient extends UiHttpApi.CommandService<DeleteOidcClient>()(
  "admin/DeleteOidcClient",
  {
    ...common,
    endpoint: "deleteOidcClient",
    invalidates: changesApps,
  }
) {}

export class RotateOidcClientSecret extends UiHttpApi.CommandService<RotateOidcClientSecret>()(
  "admin/RotateOidcClientSecret",
  { ...common, endpoint: "rotateOidcClientSecret" }
) {}

export class ParseSamlMetadata extends UiHttpApi.CommandService<ParseSamlMetadata>()(
  "admin/ParseSamlMetadata",
  {
    ...common,
    endpoint: "parseSamlMetadata",
    mode: "switch",
  }
) {}

export class CreateSamlApplication extends UiHttpApi.CommandService<CreateSamlApplication>()(
  "admin/CreateSamlApplication",
  { ...common, endpoint: "createSamlApplication", invalidates: changesApps }
) {}

export class UpdateSamlApplication extends UiHttpApi.CommandService<UpdateSamlApplication>()(
  "admin/UpdateSamlApplication",
  {
    ...common,
    endpoint: "updateSamlApplication",
    invalidates: () => [AdminStateTag, SamlApplicationTag, ProvisioningTag],
  }
) {}

export class DeleteSamlApplication extends UiHttpApi.CommandService<DeleteSamlApplication>()(
  "admin/DeleteSamlApplication",
  { ...common, endpoint: "deleteSamlApplication", invalidates: changesApps }
) {}

const provisioningWrite = () => [AdminStateTag, ProvisioningTag];

export class SaveOidcProvisioning extends UiHttpApi.CommandService<SaveOidcProvisioning>()(
  "admin/SaveOidcProvisioning",
  {
    ...common,
    endpoint: "oidcSaveProvisioning",
    invalidates: provisioningWrite,
  }
) {}

export class SaveSamlProvisioning extends UiHttpApi.CommandService<SaveSamlProvisioning>()(
  "admin/SaveSamlProvisioning",
  {
    ...common,
    endpoint: "samlSaveProvisioning",
    invalidates: provisioningWrite,
  }
) {}

export class RemoveOidcProvisioning extends UiHttpApi.CommandService<RemoveOidcProvisioning>()(
  "admin/RemoveOidcProvisioning",
  {
    ...common,
    endpoint: "oidcRemoveProvisioning",
    invalidates: provisioningWrite,
  }
) {}

export class RemoveSamlProvisioning extends UiHttpApi.CommandService<RemoveSamlProvisioning>()(
  "admin/RemoveSamlProvisioning",
  {
    ...common,
    endpoint: "samlRemoveProvisioning",
    invalidates: provisioningWrite,
  }
) {}

export class SyncOidcProvisioning extends UiHttpApi.CommandService<SyncOidcProvisioning>()(
  "admin/SyncOidcProvisioning",
  {
    ...common,
    endpoint: "oidcSyncProvisioning",
    invalidates: provisioningWrite,
  }
) {}

export class SyncSamlProvisioning extends UiHttpApi.CommandService<SyncSamlProvisioning>()(
  "admin/SyncSamlProvisioning",
  {
    ...common,
    endpoint: "samlSyncProvisioning",
    invalidates: provisioningWrite,
  }
) {}

export class TestOidcProvisioning extends UiHttpApi.CommandService<TestOidcProvisioning>()(
  "admin/TestOidcProvisioning",
  { ...common, endpoint: "oidcTestProvisioning", mode: "switch" }
) {}

export class TestSamlProvisioning extends UiHttpApi.CommandService<TestSamlProvisioning>()(
  "admin/TestSamlProvisioning",
  { ...common, endpoint: "samlTestProvisioning", mode: "switch" }
) {}
