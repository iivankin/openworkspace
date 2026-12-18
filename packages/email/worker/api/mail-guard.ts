import {
  honoGuard,
  readableDecodeErrors,
  requireAdmin,
  requirePermission,
  requireSessionAuth,
  WorkerRequest,
} from "@open-workspace/core/module";
import type { AppEnv } from "@open-workspace/core/module";
import { Effect, Layer } from "effect";
import type { Context as HonoContext } from "hono";

import { MailGuard } from "../../shared/api/mail-guard";
import { MANAGE_BLOCKED_SENDERS } from "../../shared/permissions";
import { managesAddresses } from "../admin/mailbox-routes";

const manageBlockedSenders = requirePermission(MANAGE_BLOCKED_SENDERS);
const manageTeams = requirePermission("manage_teams");

/**
 * The guard each Hono route ran ahead of its handler, by group and endpoint
 * identifier: a same-named endpoint in another group never picks one up.
 */
const guards = new Map(
  Object.entries({
    // Addresses: people who manage people or teams.
    "mailAdmin/addresses": managesAddresses,
    "mailAdmin/createAddress": managesAddresses,
    "mailAdmin/updateAddress": managesAddresses,
    "mailAdmin/makePrimary": managesAddresses,
    "mailAdmin/deleteAddress": managesAddresses,
    // Workspace blocked senders.
    "mailAdmin/blockedSenders": manageBlockedSenders,
    "mailAdmin/blockSender": manageBlockedSenders,
    "mailAdmin/unblockSender": manageBlockedSenders,
    // Mail archive and delivery reports: administrators, like backups.
    "mailAdmin/archive": requireAdmin,
    "mailAdmin/runArchive": requireAdmin,
    "mailAdmin/deliveryReports": requireAdmin,
    // Team addresses' signatures.
    "mailAdmin/teamSignature": manageTeams,
    "mailAdmin/saveTeamSignature": manageTeams,
    // Browser sessions only.
    "mailSettings/notificationPreferences": requireSessionAuth,
    "mailSettings/setNotificationPreference": requireSessionAuth,
  })
);

/**
 * `MailGuard`'s implementation: the endpoint's guard, then a payload,
 * query or params that don't decode answered as zod did.
 */
export const MailGuardLive = Layer.succeed(MailGuard)(
  MailGuard.of((httpEffect, { endpoint, group }) =>
    Effect.gen(function* () {
      const guard = guards.get(`${group.identifier}/${endpoint.identifier}`);

      if (guard) {
        // The request's context arrives with the web handler call.
        // SAFETY: core's mount passes WorkerRequest with every request it
        // serves, and middlewares run within that call.
        const c = yield* Effect.service(WorkerRequest) as Effect.Effect<
          HonoContext<AppEnv>
        >;

        yield* honoGuard(c, guard);
      }

      return yield* readableDecodeErrors(httpEffect);
    })
  )
);
