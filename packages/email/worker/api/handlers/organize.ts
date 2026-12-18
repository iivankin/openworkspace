import {
  createId,
  fail,
  plainJson,
  run,
  WorkerRequest,
} from "@open-workspace/core/module";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { MailApi } from "../../../shared/api/mail-api";
import { accessibleMailbox } from "../../mail/access";
import { mayOrganizeMailbox } from "../../mail/capabilities";
import type { RuleInput } from "../../mail/rules";
import { mailboxStub } from "../../mailbox";
import { organizeAccess } from "./safety";

/** Answers with `body` as JSON carries it, for the endpoint's Schema to encode. */
// SAFETY: the endpoint's success schema describes the body's JSON form
// (Dates as ISO strings), and HttpApi checks it when encoding the response.
const json = <A, B>(body: B) => plainJson(body) as A;

/** The decoded payload as the mailbox's functions take it (mutable arrays). */
const ruleInput = <T>(input: T) =>
  // SAFETY: the payload decoded with the endpoint's rule fields, the ones the
  // mailbox's method reads; it doesn't change the arrays the schema types
  // readonly.
  input as RuleInput;

export const OrganizeHandlers = HttpApiBuilder.group(
  MailApi,
  "organize",
  (handlers) =>
    handlers
      .handle("createFolder", ({ params, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* organizeAccess(c, params.id);

          const result = yield* run(
            async () =>
              await mailboxStub(c.env, params.id).createFolder(
                createId("fld"),
                payload.name
              )
          );

          if (result.status === "conflict") {
            return yield* fail("CONFLICT", "Folder name already exists");
          }

          if (result.status === "limit") {
            return yield* fail("CONFLICT", "Mailbox folder limit reached");
          }

          if (result.status === "invalid") {
            return yield* fail("BAD_REQUEST", "Folder name is invalid");
          }

          return json({ ok: true as const, folder: result.folder });
        })
      )
      .handle("reorderFolders", ({ params, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* organizeAccess(c, params.id);

          const result = yield* run(
            async () =>
              await mailboxStub(c.env, params.id).reorderFolders([
                ...payload.folderIds,
              ])
          );

          if (result.status === "conflict") {
            return yield* fail(
              "CONFLICT",
              "Folders changed; refresh and try again"
            );
          }

          return { ok: true as const };
        })
      )
      .handle("renameFolder", ({ params, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* organizeAccess(c, params.id);

          const result = yield* run(
            async () =>
              await mailboxStub(c.env, params.id).renameFolder(
                params.folderId,
                payload.name
              )
          );

          if (result.status === "not_found") {
            return yield* fail("NOT_FOUND", "Folder not found");
          }

          if (result.status === "conflict") {
            return yield* fail("CONFLICT", "Folder name already exists");
          }

          if (result.status === "invalid") {
            return yield* fail("BAD_REQUEST", "Folder name is invalid");
          }

          return json({ ok: true as const, folder: result.folder });
        })
      )
      .handle("deleteFolder", ({ params }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* organizeAccess(c, params.id);

          const result = yield* run(
            async () =>
              await mailboxStub(c.env, params.id).deleteFolder(params.folderId)
          );

          if (result.status === "not_found") {
            return yield* fail("NOT_FOUND", "Folder not found");
          }

          return { ok: true as const };
        })
      )
      .handle("rules", ({ params }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;

          const access = yield* run(() =>
            accessibleMailbox(c, params.id, "read")
          );

          if (!access) {
            return yield* fail("FORBIDDEN", "Mailbox access is required");
          }

          const rules = yield* run(
            async () => await mailboxStub(c.env, params.id).listRules()
          );

          return json({
            ok: true as const,
            canEdit: mayOrganizeMailbox(c, access),
            rules,
          });
        })
      )
      .handle("createRule", ({ params, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* organizeAccess(c, params.id);

          const result = yield* run(
            async () =>
              await mailboxStub(c.env, params.id).createRule(ruleInput(payload))
          );

          if (result.status === "invalid") {
            return yield* fail("BAD_REQUEST", result.error);
          }

          if (result.status === "limit") {
            return yield* fail(
              "CONFLICT",
              "A mailbox can have at most 100 rules"
            );
          }

          return json({ ok: true as const, rule: result.rule });
        })
      )
      .handle("testRule", ({ params, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;

          const access = yield* run(() =>
            accessibleMailbox(c, params.id, "read")
          );

          if (!access) {
            return yield* fail("FORBIDDEN", "Mailbox access is required");
          }

          const result = yield* run(
            async () =>
              await mailboxStub(c.env, params.id).testRule(ruleInput(payload))
          );

          return json({ ok: true as const, ...result });
        })
      )
      .handle("reorderRules", ({ params, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* organizeAccess(c, params.id);

          const reordered = yield* run(
            async () =>
              await mailboxStub(c.env, params.id).reorderRules([
                ...payload.ruleIds,
              ])
          );

          if (!reordered) {
            return yield* fail(
              "CONFLICT",
              "Rules changed; refresh and try again"
            );
          }

          return { ok: true as const };
        })
      )
      .handle("setRuleEnabled", ({ params, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* organizeAccess(c, params.id);

          const updated = yield* run(
            async () =>
              await mailboxStub(c.env, params.id).setRuleEnabled(
                params.ruleId,
                payload.enabled
              )
          );

          if (!updated) return yield* fail("NOT_FOUND", "Rule not found");

          return { ok: true as const };
        })
      )
      .handle("updateRule", ({ params, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* organizeAccess(c, params.id);

          const result = yield* run(
            async () =>
              await mailboxStub(c.env, params.id).updateRule(
                params.ruleId,
                ruleInput(payload)
              )
          );

          if (result.status === "invalid") {
            return yield* fail("BAD_REQUEST", result.error);
          }

          if (result.status === "not_found") {
            return yield* fail("NOT_FOUND", "Rule not found");
          }

          return json({ ok: true as const, rule: result.rule });
        })
      )
      .handle("deleteRule", ({ params }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* organizeAccess(c, params.id);

          const deleted = yield* run(
            async () =>
              await mailboxStub(c.env, params.id).deleteRule(params.ruleId)
          );

          if (!deleted) return yield* fail("NOT_FOUND", "Rule not found");

          return { ok: true as const };
        })
      )
      .handle("aiSettings", ({ params }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;

          const access = yield* run(() =>
            accessibleMailbox(c, params.id, "read")
          );

          if (!access) {
            return yield* fail("FORBIDDEN", "Mailbox access is required");
          }

          const settings = yield* run(
            async () =>
              await mailboxStub(c.env, params.id).getMailboxAiSettings()
          );

          return json({ ok: true as const, settings });
        })
      )
      .handle("setAiSettings", ({ params, payload }) =>
        Effect.gen(function* () {
          const c = yield* WorkerRequest;
          yield* organizeAccess(c, params.id);

          const settings = yield* run(
            async () =>
              await mailboxStub(c.env, params.id).setMailboxAiConfiguration({
                instructions: payload.instructions,
                confidenceThreshold: payload.confidenceThreshold,
              })
          );

          return json({ ok: true as const, settings });
        })
      )
);
