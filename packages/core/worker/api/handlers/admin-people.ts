import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { CoreApi } from "../../../shared/api/core-api";
import { followAccessChange } from "../../admin/access-changes";
import {
  createAccessLink,
  deletePerson,
  invitePerson,
  updatePerson,
} from "../../admin/people-routes";
import { isRefused } from "../../admin/refusal";
import type { Refused } from "../../admin/refusal";
import { adminState } from "../../admin/routes";
import {
  personAppPasswords,
  personSessions,
  revokePersonAppPassword,
  revokePersonSession,
} from "../../admin/session-routes";
import { workspacePermissions } from "../../modules";
import { AdminAccessLive } from "../admin-access";
import { fail, plainJson, run, WorkerRequest } from "../request";

/** A value as JSON carries it: Dates as ISO strings. */
type Json<T> = T extends Date
  ? string
  : T extends string | number | boolean | null | undefined
    ? T
    : T extends readonly (infer U)[]
      ? readonly Json<U>[]
      : T extends object
        ? { readonly [K in keyof T]: Json<T[K]> }
        : T;

/** Runs one of administration's operations: its refusal fails the call; Dates become ISO strings. */
export const operation = <A>(
  f: (c: Parameters<typeof adminState>[0]) => Promise<A | Refused>
) =>
  Effect.gen(function* () {
    const c = yield* WorkerRequest;
    const result = yield* run(() => f(c));

    if (isRefused(result)) return yield* Effect.fail(result);

    // SAFETY: `result` is not a refusal, and Json<T> is what a JSON round
    // trip makes of T: its Dates become ISO strings, the rest stays.
    return plainJson(result) as Json<Exclude<A, Refused>>;
  });

const Handlers = HttpApiBuilder.group(CoreApi, "adminPeople", (handlers) =>
  handlers
    .handle("state", () => operation(adminState))
    .handle("invite", ({ payload }) =>
      operation((c) => invitePerson(c, payload))
    )
    .handle("createAccessLink", ({ params }) =>
      operation((c) => createAccessLink(c, params.id))
    )
    .handle("updateUser", ({ params, payload }) =>
      Effect.gen(function* () {
        const known = new Set(
          workspacePermissions().map((permission) => permission.id)
        );

        if (payload.permissions?.some((id) => !known.has(id))) {
          return yield* fail("BAD_REQUEST", "Permissions: Unknown permission");
        }

        const done = yield* operation((c) =>
          updatePerson(c, params.id, payload)
        );

        const c = yield* WorkerRequest;
        yield* run(() => followAccessChange(c, false));

        return done;
      })
    )
    .handle("deleteUser", ({ params }) =>
      Effect.gen(function* () {
        const done = yield* operation((c) => deletePerson(c, params.id));
        const c = yield* WorkerRequest;
        yield* run(() => followAccessChange(c, false));

        return done;
      })
    )
    .handle("userSessions", ({ params }) =>
      operation((c) => personSessions(c, params.userId))
    )
    .handle("revokeUserSession", ({ params }) =>
      operation((c) => revokePersonSession(c, params.userId, params.sessionId))
    )
    .handle("userAppPasswords", ({ params }) =>
      operation((c) => personAppPasswords(c, params.userId))
    )
    .handle("revokeUserAppPassword", ({ params }) =>
      operation((c) => revokePersonAppPassword(c, params.userId, params.id))
    )
);

export const AdminPeopleHandlers = Handlers.pipe(
  Layer.provide(AdminAccessLive)
);
