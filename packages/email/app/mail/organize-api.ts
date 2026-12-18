/**
 * The mail screen's safety and organizing data: blocked senders, rules,
 * AI sorting, a message's late sender lookups; and the writes behind
 * unsubscribe, report, block, trust, folders, rules and AI sorting.
 */
import { Effect, Layer, Schema } from "effect";
import { Command, Query, UiHttpApi } from "effect/ui";

import { RuleInput } from "../../shared/api/groups/organize.ts";
import { MailApi } from "../../shared/api/mail-api.ts";
import { folderOrderPositions } from "../../shared/folder-order.ts";
import {
  GetFolders,
  ListConversations,
  MailClient,
  MailDataLayer,
  MailError,
  MailTag,
  toMailError,
} from "./api.ts";
import { emptiedPage } from "./cache.ts";

const mailError = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.mapError(effect, toMailError);

/* Queries ------------------------------------------------------------ */

export const OrganizeTag = Query.Tag("mail-organize");

const api = { api: MailApi, client: MailClient } as const;

/** GET /mailboxes/:id/blocked-senders: this mailbox's blocks, and the administrator's. */
export class GetBlockedSenders extends UiHttpApi.QueryService<GetBlockedSenders>()(
  "mail/GetBlockedSenders",
  {
    ...api,
    group: "safety",
    endpoint: "blockedSenders",
    staleTime: "1 minute",
    tags: [MailTag, OrganizeTag],
  }
) {}

/** GET /mailboxes/:id/rules, in the order they run, and whether this person may change them. */
export class GetRules extends UiHttpApi.QueryService<GetRules>()(
  "mail/GetRules",
  {
    ...api,
    group: "organize",
    endpoint: "rules",
    staleTime: "1 minute",
    tags: [OrganizeTag],
  }
) {}

/** GET /mailboxes/:id/ai: the mailbox's AI sorting rules and whether the workspace runs it. */
export class GetAiSettings extends UiHttpApi.QueryService<GetAiSettings>()(
  "mail/GetAiSettings",
  {
    ...api,
    group: "organize",
    endpoint: "aiSettings",
    staleTime: "1 minute",
    tags: [OrganizeTag],
  }
) {}

/**
 * GET /messages/:id/sender-intel: a message's sender lookups (DNS,
 * blocklists) once they finish, for one the conversation answered before
 * they did (`senderIntelPending`).
 */
export class GetSenderIntel extends UiHttpApi.QueryService<GetSenderIntel>()(
  "mail/GetSenderIntel",
  {
    ...api,
    group: "safety",
    endpoint: "senderIntel",
    staleTime: "5 minutes",
    tags: [MailTag],
  }
) {}

/* Sender safety ------------------------------------------------------ */

/** POST /messages/:id/unsubscribe: one-click, an email to the list, or the sender's page to open. */
export class Unsubscribe extends UiHttpApi.CommandService<Unsubscribe>()(
  "mail/Unsubscribe",
  {
    ...api,
    group: "safety",
    endpoint: "unsubscribe",
    invalidates: () => [MailTag],
  }
) {}

/** POST /messages/:id/report: the message, and its sender's others in the thread, to Spam. */
export class ReportMessage extends UiHttpApi.CommandService<ReportMessage>()(
  "mail/ReportMessage",
  {
    ...api,
    group: "safety",
    endpoint: "reportMessage",
    invalidates: () => [MailTag],
  }
) {}

/** POST /mailboxes/:id/blocked-senders: new mail from the pattern goes to Spam. */
export class BlockSender extends UiHttpApi.CommandService<BlockSender>()(
  "mail/BlockSender",
  {
    ...api,
    group: "safety",
    endpoint: "blockSender",
    invalidates: () => [MailTag],
  }
) {}

/** DELETE /mailboxes/:id/blocked-senders?pattern= */
export class UnblockSender extends UiHttpApi.CommandService<UnblockSender>()(
  "mail/UnblockSender",
  {
    ...api,
    group: "safety",
    endpoint: "unblockSender",
    invalidates: () => [MailTag],
  }
) {}

/** PUT /mailboxes/:id/trusted-senders: hide caution hints for this sender's mail. */
export class TrustSender extends UiHttpApi.CommandService<TrustSender>()(
  "mail/TrustSender",
  {
    ...api,
    group: "safety",
    endpoint: "trustSender",
    invalidates: () => [MailTag],
  }
) {}

/* Folders ------------------------------------------------------------ */

/** POST /mailboxes/:id/folders */
export class CreateFolder extends UiHttpApi.CommandService<CreateFolder>()(
  "mail/CreateFolder",
  {
    ...api,
    group: "organize",
    endpoint: "createFolder",
    invalidates: ({ params }) => [GetFolders.entry({ mailboxId: params.id })],
  }
) {}

/** PATCH /mailboxes/:id/folders/:folderId */
export class RenameFolder extends UiHttpApi.CommandService<RenameFolder>()(
  "mail/RenameFolder",
  {
    ...api,
    group: "organize",
    endpoint: "renameFolder",
    invalidates: ({ params }) => [
      GetFolders.entry({ mailboxId: params.id }),
      OrganizeTag,
    ],
  }
) {}

/** DELETE /mailboxes/:id/folders/:folderId: its conversations go back to Inbox. */
export class DeleteFolder extends UiHttpApi.CommandService<DeleteFolder>()(
  "mail/DeleteFolder",
  {
    ...api,
    group: "organize",
    endpoint: "deleteFolder",
    invalidates: () => [MailTag, OrganizeTag],
  }
) {}

/**
 * PUT /mailboxes/:id/folders/order: every folder but Inbox, in order. The
 * order shows at once; moves queue one after another.
 */
export class ReorderFolders extends UiHttpApi.CommandService<ReorderFolders>()(
  "mail/ReorderFolders",
  {
    ...api,
    group: "organize",
    endpoint: "reorderFolders",
    mode: "queue",
    optimistic: ({ params, payload }) => {
      const positions = new Map(
        folderOrderPositions(payload.folderIds).map((item) => [
          item.id,
          item.sortOrder,
        ])
      );

      return [
        GetFolders.patch({ mailboxId: params.id }, (value) => ({
          ...value,
          folders: value.folders.map((folder) => ({
            ...folder,
            sortOrder: positions.get(folder.id) ?? folder.sortOrder,
          })),
        })),
      ];
    },
  }
) {}

/**
 * POST /mailboxes/:id/folders/:folder/empty until nothing is left: the
 * server deletes in batches. Trash or Spam shows empty at once.
 */
export class EmptyFolder extends Command.Service<EmptyFolder>()(
  "mail/EmptyFolder",
  {
    args: {
      mailboxId: Schema.String,
      folder: Schema.Literals(["trash", "spam"]),
    },
    success: Schema.Struct({
      deleted: Schema.Number,
      /** Why the rest couldn't go, when earlier batches did. */
      failure: Schema.NullOr(Schema.String),
    }),
    error: MailError,
    invalidates: () => [MailTag],
    optimistic: ({ mailboxId, folder }) => [
      ListConversations.patchAll((page, list) =>
        list.mailboxId === mailboxId && list.folder === folder
          ? emptiedPage(page)
          : page
      ),
      GetFolders.patch({ mailboxId }, (value) => ({
        ...value,
        folders: value.folders.map((item) =>
          item.id === folder ? { ...item, totalCount: 0, unreadCount: 0 } : item
        ),
      })),
    ],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;

      return ({ mailboxId, folder }) =>
        Effect.gen(function* () {
          let deleted = 0;

          for (;;) {
            const deletedBefore = deleted;

            const batch = yield* client.mailboxes
              .emptyFolder({ params: { id: mailboxId, folder } })
              .pipe(
                mailError,
                Effect.map((result) => ({ ok: true as const, result })),
                Effect.catch((error) =>
                  deletedBefore > 0
                    ? Effect.succeed({ ok: false as const, error })
                    : Effect.fail(error)
                )
              );

            if (!batch.ok) return { deleted, failure: batch.error.message };
            deleted += batch.result.deleted;

            if (!batch.result.remaining || !batch.result.deleted) {
              return { deleted, failure: null };
            }
          }
        });
    })
  );
}

/* Rules -------------------------------------------------------------- */

/** POST /mailboxes/:id/rules, or PUT /mailboxes/:id/rules/:ruleId for an edit. */
export class SaveRule extends Command.Service<SaveRule>()("mail/SaveRule", {
  args: {
    mailboxId: Schema.String,
    ruleId: Schema.NullOr(Schema.String),
    rule: RuleInput,
  },
  error: MailError,
  invalidates: ({ mailboxId }) => [
    GetRules.entry({ params: { id: mailboxId } }),
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;

      return ({ mailboxId, ruleId, rule }) => {
        if (ruleId === null) {
          return client.organize
            .createRule({ params: { id: mailboxId }, payload: rule })
            .pipe(mailError, Effect.asVoid);
        }

        const { enabled: _enabled, ...edit } = rule;

        return client.organize
          .updateRule({
            params: { id: mailboxId, ruleId },
            payload: edit,
          })
          .pipe(mailError, Effect.asVoid);
      };
    })
  );
}

/** POST /mailboxes/:id/rules/test: how many recent incoming messages the conditions match. */
export class TestRule extends UiHttpApi.CommandService<TestRule>()(
  "mail/TestRule",
  { ...api, group: "organize", endpoint: "testRule", mode: "switch" }
) {}

/** Switch a rule on or off, delete it, or set the order rules run in. */
export class ChangeRules extends Command.Service<ChangeRules>()(
  "mail/ChangeRules",
  {
    args: {
      mailboxId: Schema.String,
      change: Schema.Union([
        Schema.Struct({
          type: Schema.Literal("toggle"),
          ruleId: Schema.String,
          enabled: Schema.Boolean,
        }),
        Schema.Struct({
          type: Schema.Literal("delete"),
          ruleId: Schema.String,
        }),
        Schema.Struct({
          type: Schema.Literal("order"),
          ruleIds: Schema.Array(Schema.String),
        }),
      ]),
    },
    error: MailError,
    mode: "queue",
    optimistic: ({ mailboxId, change }) => [
      GetRules.patch({ params: { id: mailboxId } }, (value) => {
        switch (change.type) {
          case "toggle": {
            return {
              ...value,
              rules: value.rules.map((rule) =>
                rule.id === change.ruleId
                  ? { ...rule, enabled: change.enabled }
                  : rule
              ),
            };
          }

          case "delete": {
            return {
              ...value,
              rules: value.rules.filter((rule) => rule.id !== change.ruleId),
            };
          }

          default: {
            const byId = new Map(value.rules.map((rule) => [rule.id, rule]));

            return {
              ...value,
              rules: change.ruleIds.flatMap((id) => {
                const rule = byId.get(id);

                return rule ? [rule] : [];
              }),
            };
          }
        }
      }),
    ],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;

      return ({ mailboxId, change }) => {
        switch (change.type) {
          case "toggle": {
            return client.organize
              .setRuleEnabled({
                params: { id: mailboxId, ruleId: change.ruleId },
                payload: { enabled: change.enabled },
              })
              .pipe(mailError, Effect.asVoid);
          }

          case "delete": {
            return client.organize
              .deleteRule({ params: { id: mailboxId, ruleId: change.ruleId } })
              .pipe(mailError, Effect.asVoid);
          }

          default: {
            return client.organize
              .reorderRules({
                params: { id: mailboxId },
                payload: { ruleIds: change.ruleIds },
              })
              .pipe(mailError, Effect.asVoid);
          }
        }
      };
    })
  );
}

/* AI sorting --------------------------------------------------------- */

/** PUT /mailboxes/:id/ai: the mailbox's classification rules and minimum confidence. */
export class SaveAiSettings extends UiHttpApi.CommandService<SaveAiSettings>()(
  "mail/SaveAiSettings",
  {
    ...api,
    group: "organize",
    endpoint: "setAiSettings",
    invalidates: () => [GetAiSettings],
    writes: (saved, { params }) => [
      GetAiSettings.set({ params }, { ok: true, settings: saved.settings }),
    ],
  }
) {}

/** Every query and Command here, on top of the mail data Layers. */
export const OrganizeLayer = Layer.mergeAll(
  GetBlockedSenders.layer,
  GetRules.layer,
  GetAiSettings.layer,
  GetSenderIntel.layer,
  Unsubscribe.layer,
  ReportMessage.layer,
  BlockSender.layer,
  UnblockSender.layer,
  TrustSender.layer,
  CreateFolder.layer,
  RenameFolder.layer,
  DeleteFolder.layer,
  ReorderFolders.layer,
  EmptyFolder.layer,
  SaveRule.layer,
  TestRule.layer,
  ChangeRules.layer,
  SaveAiSettings.layer
).pipe(Layer.provideMerge(MailDataLayer));
