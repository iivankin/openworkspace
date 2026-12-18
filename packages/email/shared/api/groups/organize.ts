import {
  ApiFailure,
  Authenticated,
  OAuthScope,
} from "@open-workspace/core/shared/api";
import { Effect, Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import { MOVABLE_SYSTEM_FOLDER_IDS } from "../../folder-order.ts";
import { ruleActionConflict } from "../../mail-rule-actions.ts";
import { MAX_CUSTOM_FOLDER_COUNT } from "../../mail.ts";
import { MAIL_ORGANIZE_SCOPE, MAIL_READ_SCOPE } from "../../permissions.ts";
import {
  maxItems,
  maxLength,
  minItems,
  minLength,
  rule,
  TrimmedString,
} from "../rules.ts";

const ok = { ok: Schema.Literal(true) };

const withDefault = <S extends Schema.Top & { readonly "~type.make": unknown }>(
  schema: S,
  value: S["Type"]
) => schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

/* Folders ------------------------------------------------------------ */

const FolderName = TrimmedString.check(minLength(1), maxLength(80));

/** A custom folder as the mailbox stores it. */
export const CustomFolder = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  sortOrder: Schema.Number,
});

export type CustomFolder = typeof CustomFolder.Type;

/* Rules -------------------------------------------------------------- */

const ConditionText = TrimmedString.check(minLength(1), maxLength(320));

export const RuleCondition = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("from"),
    op: Schema.Literals(["contains", "equals", "domain"]),
    value: ConditionText,
  }),
  Schema.Struct({
    type: Schema.Literal("recipient"),
    op: Schema.Literals(["contains", "equals"]),
    value: ConditionText,
  }),
  Schema.Struct({
    type: Schema.Literal("subject"),
    op: Schema.Literals(["contains", "equals"]),
    value: ConditionText,
  }),
  Schema.Struct({
    type: Schema.Literal("listId"),
    op: Schema.Literal("exists"),
  }),
  Schema.Struct({
    type: Schema.Literal("listId"),
    op: Schema.Literal("contains"),
    value: ConditionText,
  }),
  Schema.Struct({ type: Schema.Literal("hasAttachment") }),
]);

export type RuleCondition = typeof RuleCondition.Type;

export const RuleAction = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("moveToFolder"),
    folderId: Schema.String.check(minLength(1), maxLength(200)),
  }),
  Schema.Struct({ type: Schema.Literal("archive") }),
  Schema.Struct({ type: Schema.Literal("trash") }),
  Schema.Struct({ type: Schema.Literal("spam") }),
  Schema.Struct({ type: Schema.Literal("notSpam") }),
  Schema.Struct({ type: Schema.Literal("markRead") }),
]);

export type RuleAction = typeof RuleAction.Type;

/** Each action once, one destination, one spam verdict: the first conflict, at its index. */
const noConflictingActions = Schema.makeFilter<readonly RuleAction[]>(
  (actions) => {
    for (const [index, action] of actions.entries()) {
      const message = ruleActionConflict(action.type, actions.slice(0, index));

      if (message) return { path: [index], issue: message };
    }

    return undefined;
  }
);

const ruleFields = {
  name: TrimmedString.check(minLength(1), maxLength(120)),
  match: withDefault(Schema.Literals(["all", "any"]), "all"),
  conditions: Schema.Array(RuleCondition).check(minItems(1), maxItems(10)),
  actions: Schema.Array(RuleAction).check(
    minItems(1),
    maxItems(10),
    noConflictingActions
  ),
  stopProcessing: withDefault(Schema.Boolean, false),
};

export const RuleInput = Schema.Struct({
  ...ruleFields,
  enabled: withDefault(Schema.Boolean, true),
});

export type RuleInput = typeof RuleInput.Type;

/** An edit: everything but `enabled`, which has its own switch (and is refused here, as before). */
export const RuleEdit = Schema.Struct({
  ...ruleFields,
  enabled: Schema.optionalKey(Schema.Never),
});

export type RuleEdit = typeof RuleEdit.Type;

export const MailRule = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  enabled: Schema.Boolean,
  match: Schema.Literals(["all", "any"]),
  conditions: Schema.Array(RuleCondition),
  actions: Schema.Array(RuleAction),
  stopProcessing: Schema.Boolean,
  updatedAt: Schema.Number,
  /** A "Move to folder" action whose folder is gone, so it files nothing (in lists only). */
  folderDeleted: Schema.optionalKey(Schema.Boolean),
});

export type MailRule = typeof MailRule.Type;

export const RuleTestResult = Schema.Struct({
  ...ok,
  scanned: Schema.Number,
  matches: Schema.Number,
  sample: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      conversationId: Schema.String,
      subject: Schema.String,
      from: Schema.NullOr(Schema.String),
      timelineAt: Schema.Number,
    })
  ),
});

/* AI sorting --------------------------------------------------------- */

export const MailboxAiConfiguration = Schema.Struct({
  instructions: TrimmedString.check(maxLength(4000)),
  confidenceThreshold: Schema.Number.check(
    rule(Number.isInteger, "Invalid input: expected int, received number"),
    rule(
      (value: number) => value >= 50,
      "Too small: expected number to be >=50"
    ),
    rule(
      (value: number) => value <= 100,
      "Too big: expected number to be <=100"
    )
  ),
});

export type MailboxAiConfiguration = typeof MailboxAiConfiguration.Type;

export const MailboxAiSettings = Schema.Struct({
  configuration: Schema.Struct({
    instructions: Schema.String,
    confidenceThreshold: Schema.Number,
  }),
  /** Set for the whole workspace in its configuration. */
  globalEnabled: Schema.Boolean,
});

export type MailboxAiSettings = typeof MailboxAiSettings.Type;

const Id = { id: Schema.String };

/**
 * How a mailbox organizes itself: its custom folders and their order, the
 * rules new mail runs through (and a dry run on recent mail), and AI
 * sorting. Shared by everyone with access to the mailbox; changing them
 * needs `mayOrganizeMailbox`.
 */
export class OrganizeGroup extends HttpApiGroup.make("organize")
  .add(
    HttpApiEndpoint.post("createFolder", "/api/mail/mailboxes/:id/folders", {
      params: Id,
      payload: Schema.Struct({ name: FolderName }),
      success: Schema.Struct({ ...ok, folder: CustomFolder }).pipe(
        HttpApiSchema.status(201)
      ),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.put(
      "reorderFolders",
      "/api/mail/mailboxes/:id/folders/order",
      {
        params: Id,
        /** Every folder but Inbox, in order: the movable system folders and the custom ones. */
        payload: Schema.Struct({
          folderIds: Schema.Array(FolderName).check(
            maxItems(
              MAX_CUSTOM_FOLDER_COUNT + MOVABLE_SYSTEM_FOLDER_IDS.length
            ),
            rule(
              (ids: readonly string[]) => new Set(ids).size === ids.length,
              "Folder order contains duplicate ids"
            )
          ),
        }),
        success: Schema.Struct(ok),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.patch(
      "renameFolder",
      "/api/mail/mailboxes/:id/folders/:folderId",
      {
        params: { ...Id, folderId: Schema.String },
        payload: Schema.Struct({ name: FolderName }),
        success: Schema.Struct({ ...ok, folder: CustomFolder }),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.delete(
      "deleteFolder",
      "/api/mail/mailboxes/:id/folders/:folderId",
      {
        params: { ...Id, folderId: Schema.String },
        success: Schema.Struct(ok),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.get("rules", "/api/mail/mailboxes/:id/rules", {
      params: Id,
      success: Schema.Struct({
        ...ok,
        /** Whether the signed-in person may change them. */
        canEdit: Schema.Boolean,
        rules: Schema.Array(MailRule),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_READ_SCOPE] }),
    HttpApiEndpoint.post("createRule", "/api/mail/mailboxes/:id/rules", {
      params: Id,
      payload: RuleInput,
      success: Schema.Struct({ ...ok, rule: MailRule }).pipe(
        HttpApiSchema.status(201)
      ),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.post("testRule", "/api/mail/mailboxes/:id/rules/test", {
      params: Id,
      payload: Schema.Struct({
        match: ruleFields.match,
        conditions: ruleFields.conditions,
      }),
      success: RuleTestResult,
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_READ_SCOPE] }),
    HttpApiEndpoint.put("reorderRules", "/api/mail/mailboxes/:id/rules/order", {
      params: Id,
      payload: Schema.Struct({
        ruleIds: Schema.Array(
          Schema.String.check(minLength(1), maxLength(80))
        ).check(maxItems(100)),
      }),
      success: Schema.Struct(ok),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.patch(
      "setRuleEnabled",
      "/api/mail/mailboxes/:id/rules/:ruleId",
      {
        params: { ...Id, ruleId: Schema.String },
        payload: Schema.Struct({ enabled: Schema.Boolean }),
        success: Schema.Struct(ok),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.put("updateRule", "/api/mail/mailboxes/:id/rules/:ruleId", {
      params: { ...Id, ruleId: Schema.String },
      payload: RuleEdit,
      success: Schema.Struct({ ...ok, rule: MailRule }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.delete(
      "deleteRule",
      "/api/mail/mailboxes/:id/rules/:ruleId",
      {
        params: { ...Id, ruleId: Schema.String },
        success: Schema.Struct(ok),
        error: ApiFailure,
      }
    ).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] }),
    HttpApiEndpoint.get("aiSettings", "/api/mail/mailboxes/:id/ai", {
      params: Id,
      success: Schema.Struct({ ...ok, settings: MailboxAiSettings }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_READ_SCOPE] }),
    HttpApiEndpoint.put("setAiSettings", "/api/mail/mailboxes/:id/ai", {
      params: Id,
      payload: MailboxAiConfiguration,
      success: Schema.Struct({ ...ok, settings: MailboxAiSettings }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [MAIL_ORGANIZE_SCOPE] })
  )
  .middleware(Authenticated) {}
