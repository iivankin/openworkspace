import {
  fail,
  plainJson,
  run,
  timed,
  WorkerRequest,
} from "@open-workspace/core/module";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { MailApi } from "../../../shared/api/mail-api";
import { accessibleMailbox, accessibleMailboxes } from "../../mail/access";
import {
  deletedPlaces,
  folderListView,
  mailboxListView,
} from "../../mail/routes";
import { mailboxStub } from "../../mailbox";

/** Answers with `body` as JSON carries it (Dates as strings), for the endpoint's Schema to encode. */
// SAFETY: the endpoint's success schema describes the body's JSON form
// (Dates as ISO strings), and HttpApi checks it when encoding the response.
const json = <A, B>(body: B) => plainJson(body) as A;

export const MailboxesHandlers = HttpApiBuilder.group(
  MailApi,
  "mailboxes",
  (handlers) =>
    handlers
      .handle("list", () =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          const rows = yield* run(() => accessibleMailboxes(c));

          return json({ ok: true as const, ...mailboxListView(c, rows) });
        })
      )
      .handle("folders", ({ params }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;

          const access = yield* run(() =>
            accessibleMailbox(c, params.id, "read")
          );

          if (!access) {
            return yield* fail("FORBIDDEN", "Mailbox access is required");
          }

          const view = yield* run(() =>
            timed(c, "do", "folders", () =>
              mailboxStub(c.env, params.id).folderView(c.get("user").id)
            )
          );

          return json({ ok: true as const, ...folderListView(view) });
        })
      )
      .handle("emptyFolder", ({ params }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;

          const access = yield* run(() =>
            accessibleMailbox(c, params.id, "send")
          );

          if (!access) {
            return yield* fail(
              "FORBIDDEN",
              "Send access is required to delete conversations permanently"
            );
          }

          const { deletedIds, remaining } = yield* run(() =>
            mailboxStub(c.env, params.id).emptyFolder(params.folder)
          );

          return json({
            ok: true as const,
            deleted: deletedIds.length,
            remaining,
            places: deletedPlaces(deletedIds),
          });
        })
      )
);
