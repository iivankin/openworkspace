import {
  followAccessChange,
  WorkerRequest,
  run,
} from "@open-workspace/core/module";
import type { AppEnv } from "@open-workspace/core/module";
import { apiFailure } from "@open-workspace/core/shared/api";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type { Context } from "hono";

import { MailApi } from "../../../shared/api/mail-api";
import {
  blockForWorkspace,
  listWorkspaceBlocks,
  unblockForWorkspace,
} from "../../admin/blocked-sender-routes";
import {
  createAddressFor,
  deleteAddressFor,
  listAddresses,
  makePrimaryAddress,
  updateAddress,
} from "../../admin/mailbox-routes";
import { archiveStatus, runArchiveTick } from "../../mail/archive";
import {
  forwardDestinationView,
  retryForwardDestinations,
} from "../../mail/forward-destinations";
import {
  saveSignatureView,
  signatureView,
  teamSignatureOwner,
} from "../../mail/signature-routes";
import { loadSignature } from "../../mail/signatures";
import { deliveryReportSummary } from "../../reports/routes";
import { MailGuardLive } from "../mail-guard";
import { operation } from "../operation";

/**
 * An address change that may change who may use which SSO app (an address
 * someone signs in with): once it succeeded, the apps follow (`changesAccess`).
 */
const changingAccess = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.tap(effect, () =>
    Effect.gen(function* () {
      const c = yield* WorkerRequest;
      yield* run(() => followAccessChange(c, false));
    })
  );

const Handlers = HttpApiBuilder.group(MailApi, "mailAdmin", (handlers) =>
  handlers
    .handle("addresses", () => operation((c) => listAddresses(c.env)))
    .handle("createAddress", ({ payload }) =>
      changingAccess(operation((c) => createAddressFor(c, payload)))
    )
    .handle("updateAddress", ({ params, payload }) =>
      changingAccess(operation((c) => updateAddress(c, params.id, payload)))
    )
    .handle("makePrimary", ({ params }) =>
      changingAccess(operation((c) => makePrimaryAddress(c, params.id)))
    )
    .handle("deleteAddress", ({ params }) =>
      changingAccess(operation((c) => deleteAddressFor(c, params.id)))
    )
    .handle("blockedSenders", () =>
      operation((c) => listWorkspaceBlocks(c.env))
    )
    .handle("blockSender", ({ payload }) =>
      operation((c) => blockForWorkspace(c.env, c.get("user").id, payload))
    )
    .handle("unblockSender", ({ query }) =>
      operation((c) => unblockForWorkspace(c.env, query.pattern))
    )
    .handle("archive", () =>
      operation(async (c) => ({
        ok: true as const,
        ...(await archiveStatus(c.env)),
      }))
    )
    .handle("runArchive", () =>
      operation((c) => {
        const archiving = Boolean(c.env.MAIL_ARCHIVE);

        if (archiving) {
          // Archive now: every open entry, without waiting for its backoff.
          c.executionCtx.waitUntil(runArchiveTick(c.env, new Date(), true));
        }

        return Promise.resolve(
          archiving
            ? { ok: true as const }
            : apiFailure(
                "NOT_READY",
                "The mail archive is off: deploy with Email({ archive: { years } })"
              )
        );
      })
    )
    .handle("deliveryReports", () =>
      operation((c) => deliveryReportSummary(c.env))
    )
    .handle("forwardDestinations", ({ params }) =>
      operation((c) => forwardDestinationView(c, params.mailboxId))
    )
    .handle("addForwardDestinations", ({ params }) =>
      operation((c) => retryForwardDestinations(c, params.mailboxId))
    )
    .handle("teamSignature", ({ params }) =>
      operation(async (c) => {
        const owner = await teamSignatureOwner(c.env, params.mailboxId);

        if ("ok" in owner) return owner;

        return signatureView(owner, await loadSignature(c.env, owner));
      })
    )
    .handle("saveTeamSignature", ({ params, payload }) =>
      operation(async (c: Context<AppEnv>) => {
        const owner = await teamSignatureOwner(c.env, params.mailboxId);

        if ("ok" in owner) return owner;

        return saveSignatureView(c, owner, payload);
      })
    )
);

export const MailAdminHandlers = Handlers.pipe(Layer.provide(MailGuardLive));
