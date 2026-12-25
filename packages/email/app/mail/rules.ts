/**
 * Mailbox rules: the ordered list (switch, move, edit, delete) and the
 * editor, also opened from a message as "Filter messages like this".
 */
import {
  ActionFailed,
  Icon,
  keepLoaded,
  LoadFailed,
  RefetchQuery,
  SelectField,
  verbatim,
} from "@open-workspace/core/ui";
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid, Switch } from "effect/ui/kit";
import {
  ArrowDown,
  ArrowUp,
  FlaskConical,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide";

import type {
  MailRule,
  RuleAction,
  RuleCondition,
  RuleInput,
} from "../../shared/api/groups/organize.ts";
import type {
  MailFolder,
  MessageDetail,
} from "../../shared/api/mail-schemas.ts";
import { ruleActionConflict } from "../../shared/mail-rule-actions.ts";
import { failureText } from "../settings/queries.ts";
import { GetFolders } from "./api.ts";
import { orderedFolders } from "./format.ts";
import {
  ChangeRules,
  GetRules,
  OrganizeLayer,
  SaveRule,
  TestRule,
} from "./organize-api.ts";

/* The draft ---------------------------------------------------------- */

const ConditionType = Schema.Literals([
  "from",
  "recipient",
  "subject",
  "listId",
  "hasAttachment",
]);

type ConditionType = typeof ConditionType.Type;

const Op = Schema.Literals(["contains", "equals", "domain", "exists"]);

type Op = typeof Op.Type;

const ActionType = Schema.Literals([
  "moveToFolder",
  "archive",
  "trash",
  "spam",
  "markRead",
  "notSpam",
]);

type ActionType = typeof ActionType.Type;

/** A rule as the editor holds it: every field a string, checked on save. */
export const RuleDraft = Schema.Struct({
  name: Schema.String,
  match: Schema.Literals(["all", "any"]),
  conditions: Schema.Array(
    Schema.Struct({ type: ConditionType, op: Op, value: Schema.String })
  ),
  actions: Schema.Array(
    Schema.Struct({ type: ActionType, folderId: Schema.String })
  ),
  stopProcessing: Schema.Boolean,
});

export type RuleDraft = typeof RuleDraft.Type;

type ConditionDraft = RuleDraft["conditions"][number];

type ActionDraft = RuleDraft["actions"][number];

const conditionLabels: Record<ConditionType, string> = {
  from: "From",
  recipient: "To or Cc",
  subject: "Subject",
  listId: "Mailing list",
  hasAttachment: "Has attachment",
};

const actionLabels: Record<ActionType, string> = {
  moveToFolder: "Move to folder",
  archive: "Archive",
  trash: "Move to Trash",
  spam: "Move to Spam",
  markRead: "Mark as read",
  notSpam: "Never send to Spam",
};

const opLabels: Record<Op, string> = {
  contains: "contains",
  equals: "is",
  domain: "domain is",
  exists: "exists",
};

const valueErrors: Record<ConditionType, string | null> = {
  from: "Enter an address, part of one, or a domain",
  recipient: "Enter an address or part of one",
  subject: "Enter some text",
  listId: "Enter part of the list ID",
  hasAttachment: null,
};

function opsFor(type: ConditionType) {
  switch (type) {
    case "listId": {
      return ["exists", "contains"] satisfies readonly Op[];
    }

    case "from": {
      return ["contains", "equals", "domain"] satisfies readonly Op[];
    }

    case "hasAttachment": {
      return [] satisfies readonly Op[];
    }

    default: {
      return ["contains", "equals"] satisfies readonly Op[];
    }
  }
}

const needsValue = (condition: ConditionDraft) =>
  condition.type !== "hasAttachment" && condition.op !== "exists";

function defaultCondition(type: ConditionType) {
  return {
    type,
    op: opsFor(type)[0] ?? "contains",
    value: "",
  } satisfies ConditionDraft;
}

function placeholder(condition: ConditionDraft) {
  if (condition.type === "subject") return "invoice";

  if (condition.type === "listId") return "news.example.com";

  if (condition.op === "domain") return "example.com";

  if (condition.op === "equals") return "name@example.com";

  return condition.type === "from" ? "@example.com" : "billing@";
}

function draftOf(rule: {
  readonly name: string;
  readonly match: "all" | "any";
  readonly conditions: readonly RuleCondition[];
  readonly actions: readonly RuleAction[];
  readonly stopProcessing: boolean;
}) {
  return {
    name: rule.name,
    match: rule.match,
    conditions: rule.conditions.map((condition) => ({
      type: condition.type,
      op: "op" in condition ? condition.op : "contains",
      value: "value" in condition ? condition.value : "",
    })),
    actions: rule.actions.map((action) => ({
      type: action.type,
      folderId: action.type === "moveToFolder" ? action.folderId : "",
    })),
    stopProcessing: rule.stopProcessing,
  } satisfies RuleDraft;
}

export const emptyDraft: RuleDraft = {
  name: "",
  match: "all",
  conditions: [{ type: "from", op: "contains", value: "" }],
  actions: [{ type: "archive", folderId: "" }],
  stopProcessing: false,
};

/** A new rule for mail like this message: its sender, and its list if any. */
export function filterDraft(message: MessageDetail) {
  return {
    ...emptyDraft,
    name: `Mail from ${message.listId ?? message.fromAddress}`,
    conditions: [
      { type: "from", op: "equals", value: message.fromAddress },
      ...(message.listId
        ? [
            {
              type: "listId" as const,
              op: "contains" as const,
              value: message.listId,
            },
          ]
        : []),
    ],
  } satisfies RuleDraft;
}

function conditionInput(condition: ConditionDraft) {
  const value = condition.value.trim();

  switch (condition.type) {
    case "hasAttachment": {
      return { type: "hasAttachment" } satisfies RuleCondition;
    }

    case "listId": {
      return (
        condition.op === "exists"
          ? { type: "listId", op: "exists" }
          : { type: "listId", op: "contains", value }
      ) satisfies RuleCondition;
    }

    case "from": {
      return {
        type: "from",
        op: condition.op === "exists" ? "contains" : condition.op,
        value,
      } satisfies RuleCondition;
    }

    default: {
      return {
        type: condition.type,
        op: condition.op === "equals" ? "equals" : "contains",
        value,
      } satisfies RuleCondition;
    }
  }
}

function actionInput(action: ActionDraft) {
  return (
    action.type === "moveToFolder"
      ? { type: "moveToFolder", folderId: action.folderId }
      : { type: action.type }
  ) satisfies RuleAction;
}

function inputOf(draft: RuleDraft) {
  return {
    name: draft.name.trim(),
    enabled: true,
    match: draft.match,
    conditions: draft.conditions.map(conditionInput),
    actions: draft.actions.map(actionInput),
    stopProcessing: draft.stopProcessing,
  } satisfies RuleInput;
}

/** What's wrong with a draft, by field: `name`, `condition-<i>`, `action-<i>`. */
function problemsOf(draft: RuleDraft, folders: readonly MailFolder[]) {
  const problems: Record<string, string> = {};

  if (!draft.name.trim()) problems.name = "Give the rule a name";
  draft.conditions.forEach((condition, index) => {
    const message = valueErrors[condition.type];

    if (message && needsValue(condition) && !condition.value.trim()) {
      problems[`condition-${index}`] = message;
    }
  });
  draft.actions.forEach((action, index) => {
    const conflict = ruleActionConflict(
      action.type,
      draft.actions.slice(0, index).map(actionInput)
    );

    if (conflict) problems[`action-${index}`] = conflict;
    else if (
      action.type === "moveToFolder" &&
      !folders.some((folder) => folder.id === action.folderId)
    ) {
      problems[`action-${index}`] = "Pick a folder";
    }
  });

  return problems;
}

const criteriaKey = (draft: RuleDraft) =>
  JSON.stringify({
    match: draft.match,
    conditions: draft.conditions.map(conditionInput),
  });

const replaceAt = <A>(list: readonly A[], index: number, value: A) =>
  list.map((item, i) => (i === index ? value : item));

/* The editor --------------------------------------------------------- */

export const RuleEditorMessage = UiSchema.TaggedEnum({
  UpdatedName: { value: Schema.String },
  PickedMatch: { value: Schema.String },
  PickedConditionType: { index: Schema.Number, value: Schema.String },
  PickedConditionOp: { index: Schema.Number, value: Schema.String },
  UpdatedConditionValue: { index: Schema.Number, value: Schema.String },
  ClickedRemoveCondition: { index: Schema.Number },
  ClickedAddCondition: {},
  PickedActionType: { index: Schema.Number, value: Schema.String },
  PickedActionFolder: { index: Schema.Number, value: Schema.String },
  ClickedRemoveAction: { index: Schema.Number },
  ClickedAddAction: {},
  ToggledStopProcessing: { checked: Schema.Boolean },
  ClickedTest: {},
  SucceededTest: {
    key: Schema.String,
    scanned: Schema.Number,
    matches: Schema.Number,
  },
  FailedTest: { key: Schema.String, message: Schema.String },
  SubmittedRule: {},
  SucceededSaveRule: {},
  FailedSaveRule: { message: Schema.String },
  ClickedCancel: {},
});

export const RuleEditorEvents = UiSchema.TaggedEnum({
  Saved: { created: Schema.Boolean },
  /** Something in it was changed. */
  Edited: {},
  Cancelled: {},
});

const RuleForm = Html.ref("RuleForm", "form");

export const RuleEditorNoDeps = Html.component({
  name: "RuleEditor",
  props: Schema.Struct({
    mailboxId: Schema.String,
    /** The rule being edited; null for a new one. */
    ruleId: Schema.NullOr(Schema.String),
    initial: RuleDraft,
  }),
  model: Schema.Struct({
    draft: RuleDraft,
    /** Errors show once the person tried to save or test, then follow edits. */
    checked: Schema.Boolean,
    saving: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    test: Schema.NullOr(
      Schema.Struct({ key: Schema.String, text: Schema.String })
    ),
    testing: Schema.Boolean,
  }),
  message: RuleEditorMessage,
  events: RuleEditorEvents,
  queries: {
    folders: {
      query: GetFolders,
      args: ({ props }) => ({ mailboxId: props.mailboxId }),
    },
  },
  restore: (model) => ({ ...model, saving: false, testing: false }),
}).make({
  init: ($) => ({
    draft: $.props.initial,
    checked: false,
    saving: false,
    error: null,
    test: null,
    testing: false,
  }),
  update: ($, message) => {
    const draft: RuleDraft = $.model.draft;

    const customFolders = () =>
      AsyncResult.isSuccess($.queries.folders)
        ? orderedFolders($.queries.folders.value.folders).filter(
            (folder) => folder.kind === "custom"
          )
        : [];

    const edit = (next: RuleDraft) =>
      $.evolve({ draft: next, error: null }).emit(RuleEditorEvents.Edited());

    switch (message._tag) {
      case "UpdatedName": {
        return edit({ ...draft, name: message.value });
      }

      case "PickedMatch": {
        return edit({
          ...draft,
          match: message.value === "any" ? "any" : "all",
        });
      }

      case "PickedConditionType": {
        return Schema.is(ConditionType)(message.value)
          ? edit({
              ...draft,
              conditions: replaceAt(
                draft.conditions,
                message.index,
                defaultCondition(message.value)
              ),
            })
          : $.model;
      }

      case "PickedConditionOp": {
        const condition = draft.conditions[message.index];

        return condition && Schema.is(Op)(message.value)
          ? edit({
              ...draft,
              conditions: replaceAt(draft.conditions, message.index, {
                ...condition,
                op: message.value,
              }),
            })
          : $.model;
      }

      case "UpdatedConditionValue": {
        const condition = draft.conditions[message.index];

        return condition
          ? edit({
              ...draft,
              conditions: replaceAt(draft.conditions, message.index, {
                ...condition,
                value: message.value,
              }),
            })
          : $.model;
      }

      case "ClickedRemoveCondition": {
        return draft.conditions.length > 1
          ? edit({
              ...draft,
              conditions: draft.conditions.filter(
                (_, i) => i !== message.index
              ),
            })
          : $.model;
      }

      case "ClickedAddCondition": {
        return draft.conditions.length < 10
          ? edit({
              ...draft,
              conditions: [...draft.conditions, defaultCondition("subject")],
            })
          : $.model;
      }

      case "PickedActionType": {
        if (!Schema.is(ActionType)(message.value)) return $.model;

        const folderId =
          message.value === "moveToFolder"
            ? (customFolders()[0]?.id ?? "")
            : "";

        return edit({
          ...draft,
          actions: replaceAt(draft.actions, message.index, {
            type: message.value,
            folderId,
          }),
        });
      }

      case "PickedActionFolder": {
        const action = draft.actions[message.index];

        return action
          ? edit({
              ...draft,
              actions: replaceAt(draft.actions, message.index, {
                ...action,
                folderId: message.value,
              }),
            })
          : $.model;
      }

      case "ClickedRemoveAction": {
        return draft.actions.length > 1
          ? edit({
              ...draft,
              actions: draft.actions.filter((_, i) => i !== message.index),
            })
          : $.model;
      }

      case "ClickedAddAction": {
        const next = unusedActions(draft, customFolders().length > 0)[0];

        if (!next || draft.actions.length >= 10) return $.model;

        return edit({
          ...draft,
          actions: [
            ...draft.actions,
            {
              type: next,
              folderId:
                next === "moveToFolder" ? (customFolders()[0]?.id ?? "") : "",
            },
          ],
        });
      }

      case "ToggledStopProcessing": {
        return edit({ ...draft, stopProcessing: message.checked });
      }

      case "ClickedTest": {
        const problems = problemsOf(draft, customFolders());

        if (Object.keys(problems).some((key) => key.startsWith("condition-"))) {
          return $.evolve({ checked: true }).run(
            FormFocusInvalid.make({ ref: RuleForm })
          );
        }

        const key = criteriaKey(draft);
        const input = inputOf(draft);

        return $.evolve({ testing: true }).run(
          TestRule.make({
            params: { id: $.props.mailboxId },
            payload: { match: input.match, conditions: input.conditions },
          }).pipe(
            Command.match({
              onSuccess: ({ scanned, matches }) =>
                RuleEditorMessage.SucceededTest({ key, scanned, matches }),
              onFailure: (error) =>
                RuleEditorMessage.FailedTest({
                  key,
                  message: failureText(error),
                }),
            })
          )
        );
      }

      case "SucceededTest": {
        return $.evolve({
          testing: false,
          test: {
            key: message.key,
            text: `Matches ${message.matches} of the last ${message.scanned} incoming messages.`,
          },
        });
      }

      case "FailedTest": {
        return $.evolve({
          testing: false,
          test: { key: message.key, text: message.message },
        });
      }

      case "SubmittedRule": {
        if ($.model.saving) return $.model;

        if (Object.keys(problemsOf(draft, customFolders())).length > 0) {
          return $.evolve({ checked: true }).run(
            FormFocusInvalid.make({ ref: RuleForm })
          );
        }

        return $.evolve({ saving: true, checked: true, error: null }).run(
          SaveRule.make({
            mailboxId: $.props.mailboxId,
            ruleId: $.props.ruleId,
            rule: inputOf(draft),
          }).pipe(
            Command.match({
              onSuccess: () => RuleEditorMessage.SucceededSaveRule(),
              onFailure: (error) =>
                RuleEditorMessage.FailedSaveRule({ message: error.message }),
            })
          )
        );
      }

      case "SucceededSaveRule": {
        return $.evolve({ saving: false }).emit(
          RuleEditorEvents.Saved({ created: $.props.ruleId === null })
        );
      }

      case "FailedSaveRule": {
        return $.evolve({ saving: false, error: message.message });
      }

      case "ClickedCancel": {
        return $.emit(RuleEditorEvents.Cancelled());
      }

      default: {
        return message satisfies never;
      }
    }
  },
  view: (h, model) => {
    const folders = AsyncResult.isSuccess(h.queries.folders)
      ? orderedFolders(h.queries.folders.value.folders).filter(
          (folder) => folder.kind === "custom"
        )
      : [];

    const { draft } = model;
    const problems = model.checked ? problemsOf(draft, folders) : {};
    const id = (field: string) => `rule-${h.props.ruleId ?? "new"}-${field}`;

    // The last test's answer, while the criteria are still the ones it tested.
    const shownTest =
      model.test !== null && model.test.key === criteriaKey(draft)
        ? model.test
        : null;

    const nextAction = unusedActions(draft, folders.length > 0)[0];

    return h.form
      .ref(RuleForm)
      .class("mx-rule-form")
      .attrs({ novalidate: "", "aria-label": "Rule" })
      .on("submit", RuleEditorMessage.SubmittedRule())
      .children(
        model.error !== null && ActionFailed(h, { message: model.error }),
        h.div.class("f", problems.name !== undefined && "bad").children(
          h.label.class("l").attr("for", id("name")).children("Name"),
          h.input
            .id(id("name"))
            .attrs({
              type: "text",
              maxlength: "120",
              placeholder: "Receipts to Archive",
              "aria-invalid": problems.name === undefined ? undefined : "true",
              "aria-describedby":
                problems.name === undefined ? undefined : id("name-error"),
            })
            .value(draft.name)
            .on("input", ({ value }) =>
              RuleEditorMessage.UpdatedName({ value })
            ),
          problems.name !== undefined &&
            h.span.id(id("name-error")).class("err").children(problems.name)
        ),
        h.fieldset.class("mx-rule-set").children(
          h.legend.children(
            "When ",
            RuleSelect(h, {
              key: "match",
              label: "Match",
              value: draft.match,
              options: [
                ["all", "all"],
                ["any", "any"],
              ],
              onPick: (value) => RuleEditorMessage.PickedMatch({ value }),
            }),
            " of these are true:"
          ),
          draft.conditions.map((condition, index) => {
            const error = problems[`condition-${index}`];
            const errorId = id(`condition-${index}-error`);
            const ops = opsFor(condition.type);

            return h.div
              .key(`c${index}`)
              .class("mx-rule-row")
              .children(
                RuleSelect(h, {
                  key: `c${index}-type`,
                  label: "Condition",
                  value: condition.type,
                  options: Object.entries(conditionLabels),
                  onPick: (value) =>
                    RuleEditorMessage.PickedConditionType({ index, value }),
                }),
                ops.length > 0 &&
                  RuleSelect(h, {
                    key: `c${index}-op`,
                    label: "Comparison",
                    value: condition.op,
                    options: ops.map((op) => [op, opLabels[op]] as const),
                    onPick: (value) =>
                      RuleEditorMessage.PickedConditionOp({ index, value }),
                  }),
                h.div
                  .class(
                    needsValue(condition) ? "mx-rule-end" : "mx-rule-cross"
                  )
                  .children(
                    needsValue(condition) &&
                      h.input
                        .class("input mx-rule-value")
                        .attrs({
                          type: "text",
                          "aria-label": "Value",
                          maxlength: "320",
                          placeholder: placeholder(condition),
                          ...verbatim,
                          "aria-invalid":
                            error === undefined ? undefined : "true",
                          "aria-describedby":
                            error === undefined ? undefined : errorId,
                        })
                        .value(condition.value)
                        .on("input", ({ value }) =>
                          RuleEditorMessage.UpdatedConditionValue({
                            index,
                            value,
                          })
                        ),
                    h.button
                      .class("mx-icon-btn")
                      .attrs({
                        type: "button",
                        "aria-label": "Remove condition",
                      })
                      .disabled(draft.conditions.length === 1)
                      .on(
                        "click",
                        RuleEditorMessage.ClickedRemoveCondition({ index })
                      )
                      .children(Icon(h, X))
                  ),
                error !== undefined &&
                  h.span.id(errorId).class("err mx-rule-err").children(error)
              );
          }),
          h.button
            .class("btn btn-quiet btn-sm")
            .attr("type", "button")
            .disabled(draft.conditions.length >= 10)
            .on("click", RuleEditorMessage.ClickedAddCondition())
            .children(Icon(h, Plus), "Condition")
        ),
        h.fieldset.class("mx-rule-set").children(
          h.legend("Then:"),
          draft.actions.map((action, index) => {
            const error = problems[`action-${index}`];
            const errorId = id(`action-${index}-error`);
            const options = actionChoices(draft, index, folders.length > 0);

            return h.div
              .key(`a${index}`)
              .class("mx-rule-row")
              .children(
                RuleSelect(h, {
                  key: `a${index}-type`,
                  label: "Action",
                  value: action.type,
                  options,
                  invalid: error !== undefined,
                  describedBy: error === undefined ? undefined : errorId,
                  onPick: (value) =>
                    RuleEditorMessage.PickedActionType({ index, value }),
                }),
                action.type === "moveToFolder" &&
                  RuleSelect(h, {
                    key: `a${index}-folder`,
                    label: "Folder",
                    value: action.folderId,
                    placeholder: "Pick a folder",
                    options: folders.map(
                      (folder) => [folder.id, folder.name] as const
                    ),
                    invalid: error !== undefined,
                    describedBy: error === undefined ? undefined : errorId,
                    onPick: (value) =>
                      RuleEditorMessage.PickedActionFolder({ index, value }),
                  }),
                h.button
                  .class("mx-icon-btn")
                  .attrs({ type: "button", "aria-label": "Remove action" })
                  .disabled(draft.actions.length === 1)
                  .on("click", RuleEditorMessage.ClickedRemoveAction({ index }))
                  .children(Icon(h, X)),
                error !== undefined &&
                  h.span.id(errorId).class("err mx-rule-err").children(error)
              );
          }),
          h.button
            .class("btn btn-quiet btn-sm")
            .attr("type", "button")
            .disabled(nextAction === undefined)
            .on("click", RuleEditorMessage.ClickedAddAction())
            .children(Icon(h, Plus), "Action"),
          h.p
            .class("help")
            .children(
              "Moving and archiving apply to new conversations, as AI sorting does."
            )
        ),
        Switch(h, {
          props: { checked: draft.stopProcessing },
          onToggle: ({ checked }) =>
            RuleEditorMessage.ToggledStopProcessing({ checked }),
          view: (parts) =>
            h.label
              .class("mx-switch-row")
              .children(
                parts
                  .root(h.button.class("switch"))
                  .children(parts.thumb(h.span.class("thumb"))),
                h.span("Stop running later rules when this one matches")
              ),
        }),
        shownTest !== null &&
          h.p
            .class("mx-rule-test")
            .attr("role", "status")
            .children(shownTest.text),
        h.footer.class("mx-rule-actions").children(
          h.button
            .class("btn btn-quiet")
            .attr("type", "button")
            .on("click", RuleEditorMessage.ClickedCancel())
            .children("Cancel"),
          h.button
            .class("btn btn-quiet")
            .attr("type", "button")
            .disabled(model.testing)
            .on("click", RuleEditorMessage.ClickedTest())
            .children(
              Icon(h, FlaskConical),
              model.testing ? "Testing…" : "Test on recent mail"
            ),
          h.button
            .class("btn btn-primary")
            .attr("type", "submit")
            .disabled(model.saving)
            .children(
              model.saving
                ? "Saving…"
                : h.props.ruleId === null
                  ? "Create rule"
                  : "Save rule"
            )
        )
      );
  },
});

/** The actions a row may pick: its own, and those that don't clash with the others. */
function actionChoices(draft: RuleDraft, index: number, hasFolders: boolean) {
  const others = draft.actions.filter((_, i) => i !== index).map(actionInput);
  const current = draft.actions[index]?.type;

  return ActionType.literals
    .map((type) => [type, actionLabels[type]] as const)
    .filter(
      ([type]) =>
        type === current ||
        (!ruleActionConflict(type, others) &&
          (type !== "moveToFolder" || hasFolders))
    );
}

function unusedActions(draft: RuleDraft, hasFolders: boolean) {
  const all = draft.actions.map(actionInput);

  return ActionType.literals.filter(
    (type) =>
      !ruleActionConflict(type, all) && (type !== "moveToFolder" || hasFolders)
  );
}

/** A rule's picker: the kit select, compact, named for screen readers. */
const RuleSelect = <M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly label: string;
    readonly value: string;
    readonly options: readonly (readonly [string, string])[];
    readonly placeholder?: string;
    readonly invalid?: boolean;
    readonly describedBy?: string | undefined;
    readonly onPick: (value: string) => M;
  }
) =>
  SelectField(h, {
    ...options,
    // A value no longer listed (a deleted folder) shows the placeholder.
    value: options.options.some(([value]) => value === options.value)
      ? options.value
      : "",
    class: "select-compact",
  });

export const RuleEditor = RuleEditorNoDeps.pipe(
  Component.provide(OrganizeLayer)
);

/* The list ----------------------------------------------------------- */

function describeCondition(condition: RuleCondition) {
  if (condition.type === "hasAttachment") return "it has an attachment";

  if (condition.type === "listId" && condition.op === "exists") {
    return "it comes from a mailing list";
  }

  const label = conditionLabels[condition.type].toLowerCase();

  return `${label} ${opLabels[condition.op]} “${"value" in condition ? condition.value : ""}”`;
}

function describeAction(action: RuleAction, folders: readonly MailFolder[]) {
  if (action.type === "moveToFolder") {
    const folder = folders.find((item) => item.id === action.folderId);

    return `move to ${folder?.name ?? "a deleted folder"}`;
  }

  return actionLabels[action.type].toLowerCase();
}

/**
 * The editor takes the list's place, and with it the button that had focus:
 * its title gets it (not the first field, which would open a phone's keyboard).
 */
const FocusTitle = Mount.make("mail/FocusRuleTitle", {}, (title: HTMLElement) =>
  Effect.sync(() => title.focus()).pipe(Effect.as(Component.noop))
);

const RetryRules = RefetchQuery("mail/RetryRules", GetRules);

export const RulesTabMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
  ClickedNewRule: {},
  ClickedEditRule: { ruleId: Schema.String },
  ToggledRule: { ruleId: Schema.String, enabled: Schema.Boolean },
  ClickedMoveRule: {
    index: Schema.Number,
    direction: Schema.Literals([-1, 1]),
  },
  ClickedDeleteRule: { ruleId: Schema.String },
  SavedRule: { created: Schema.Boolean },
  CancelledEditor: {},
  FailedChangeRules: { message: Schema.String },
});

/** Rules tab: ordered deterministic rules for new mail, with the editor in place of the list. */
export const RulesTabNoDeps = Html.component({
  name: "RulesTab",
  props: Schema.Struct({ mailboxId: Schema.String }),
  model: Schema.Struct({
    editing: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: RulesTabMessage,
  queries: {
    rules: {
      query: GetRules,
      args: ({ props }) => ({ params: { id: props.mailboxId } }),
    },
    folders: {
      query: GetFolders,
      args: ({ props }) => ({ mailboxId: props.mailboxId }),
    },
  },
  restore: (model) => ({ ...model, notice: null }),
}).make({
  init: () => ({ editing: null, notice: null, error: null }),
  update: {
    ClickedRetry: ($) => $.run(RetryRules.make()),
    ClickedNewRule: ($) =>
      $.evolve({ editing: "new", notice: null, error: null }),
    ClickedEditRule: ($, { ruleId }) =>
      $.evolve({ editing: ruleId, notice: null, error: null }),
    ToggledRule: ($, { ruleId, enabled }) =>
      $.evolve({ error: null }).run(
        ChangeRules.make({
          mailboxId: $.props.mailboxId,
          change: { type: "toggle", ruleId, enabled },
        }).pipe(
          Command.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              RulesTabMessage.FailedChangeRules({ message: error.message }),
          })
        )
      ),
    ClickedMoveRule: ($, { index, direction }) => {
      const { rules } = $.queries;

      if (!AsyncResult.isSuccess(rules)) return $.model;
      const ids = rules.value.rules.map((rule) => rule.id);
      const [moved] = ids.splice(index, 1);

      if (!moved) return $.model;
      ids.splice(index + direction, 0, moved);

      return $.evolve({ error: null }).run(
        ChangeRules.make({
          mailboxId: $.props.mailboxId,
          change: { type: "order", ruleIds: ids },
        }).pipe(
          Command.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              RulesTabMessage.FailedChangeRules({ message: error.message }),
          })
        )
      );
    },
    ClickedDeleteRule: ($, { ruleId }) =>
      $.evolve({ error: null, notice: null }).run(
        ChangeRules.make({
          mailboxId: $.props.mailboxId,
          change: { type: "delete", ruleId },
        }).pipe(
          Command.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              RulesTabMessage.FailedChangeRules({ message: error.message }),
          })
        )
      ),
    SavedRule: ($, { created }) =>
      $.evolve({
        editing: null,
        notice: created ? "Rule created" : "Rule updated",
      }),
    CancelledEditor: ($) => $.evolve({ editing: null }),
    FailedChangeRules: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const folders = AsyncResult.isSuccess(h.queries.folders)
      ? h.queries.folders.value.folders.filter(
          (folder) => folder.kind === "custom"
        )
      : [];

    const rules = keepLoaded(h.queries.rules);

    if (model.editing !== null && AsyncResult.isSuccess(rules)) {
      const rule =
        model.editing === "new"
          ? null
          : (rules.value.rules.find((item) => item.id === model.editing) ??
            null);

      return h.div.class("mx-tab-body").children(
        h.h4
          .class("mx-tab-title")
          .attr("tabindex", "-1")
          .onMount(FocusTitle({}))
          .children(rule ? `Edit ${rule.name}` : "New rule"),
        RuleEditor(h, {
          key: `editor-${model.editing}`,
          props: {
            mailboxId: h.props.mailboxId,
            ruleId: rule?.id ?? null,
            initial: rule ? draftOf(rule) : emptyDraft,
          },
          onEmit: {
            Saved: ({ created }) => RulesTabMessage.SavedRule({ created }),
            Edited: () => undefined,
            Cancelled: () => RulesTabMessage.CancelledEditor(),
          },
          fallback: () => h.span.attr("hidden", ""),
        })
      );
    }

    return AsyncResult.match(rules, {
      onInitial: () =>
        h.div
          .class("mx-tab-body")
          .attr("aria-busy", "true")
          .children(h.div.class("mx-skel"), h.div.class("mx-skel")),
      onFailure: (failure) => {
        const error = AsyncResult.error(failure);

        return LoadFailed(
          h,
          "rules",
          error._tag === "Some" ? failureText(error.value) : undefined,
          RulesTabMessage.ClickedRetry()
        );
      },
      onSuccess: ({ value }) =>
        h.div.class("mx-tab-body").children(
          h.div
            .class("mx-tab-intro")
            .children(
              h.p
                .class("help")
                .children(
                  "Rules run in order on each new message. A matching rule decides the folder instead of AI sorting; blocked senders still go to Spam.",
                  value.canEdit
                    ? ""
                    : " Only people who manage teams can change a shared inbox's rules."
                ),
              value.canEdit &&
                h.button
                  .class("btn btn-quiet btn-sm")
                  .attr("type", "button")
                  .on("click", RulesTabMessage.ClickedNewRule())
                  .children(Icon(h, Plus), "New rule")
            ),
          model.notice !== null &&
            h.p
              .class("mx-tab-ok")
              .attr("role", "status")
              .children(model.notice),
          model.error !== null &&
            h.p
              .class("mx-tab-error")
              .attr("role", "alert")
              .children(model.error),
          value.rules.length === 0
            ? h.div
                .class("dashed")
                .children(
                  h.p.children(
                    h.b("No rules yet"),
                    "Sort or mark read new mail by sender, recipient, subject or mailing list."
                  ),
                  value.canEdit &&
                    h.button
                      .class("btn btn-primary btn-sm")
                      .attr("type", "button")
                      .on("click", RulesTabMessage.ClickedNewRule())
                      .children("New rule")
                )
            : h.ol
                .class("mx-org-list")
                .attr("aria-label", "Rules")
                .children(
                  value.rules.map((rule, index) =>
                    RuleRow(
                      h,
                      rule,
                      index,
                      value.rules.length,
                      value.canEdit,
                      folders
                    )
                  )
                )
        ),
    });
  },
});

function RuleRow(
  h: Html.H<typeof RulesTabMessage.Type>,
  rule: MailRule,
  index: number,
  count: number,
  canEdit: boolean,
  folders: readonly MailFolder[]
) {
  return h.li
    .key(rule.id)
    .class("mx-org-row mx-rule")
    .children(
      Switch(h, {
        props: { checked: rule.enabled, disabled: !canEdit },
        onToggle: ({ checked }) =>
          RulesTabMessage.ToggledRule({ ruleId: rule.id, enabled: checked }),
        view: (parts) =>
          parts
            .root(
              h.button
                .class("switch")
                .attr(
                  "aria-label",
                  `${rule.enabled ? "Turn off" : "Turn on"} ${rule.name}`
                )
            )
            .children(parts.thumb(h.span.class("thumb"))),
      }),
      h.div
        .class("grow")
        .children(
          h.b.children(
            rule.name,
            rule.folderDeleted === true &&
              h.span.class("chip chip-warn").children("Folder deleted"),
            rule.stopProcessing && h.span.class("chip").children("stops")
          ),
          h.small(
            `If ${rule.conditions
              .map(describeCondition)
              .join(rule.match === "all" ? " and " : " or ")}: ${rule.actions
              .map((action) => describeAction(action, folders))
              .join(", ")}.`
          )
        ),
      canEdit &&
        h.span.class("mx-org-tools").children(
          h.button
            .class("mx-icon-btn")
            .attrs({ type: "button", "aria-label": `Move ${rule.name} up` })
            .disabled(index === 0)
            .on(
              "click",
              RulesTabMessage.ClickedMoveRule({ index, direction: -1 })
            )
            .children(Icon(h, ArrowUp)),
          h.button
            .class("mx-icon-btn")
            .attrs({ type: "button", "aria-label": `Move ${rule.name} down` })
            .disabled(index === count - 1)
            .on(
              "click",
              RulesTabMessage.ClickedMoveRule({ index, direction: 1 })
            )
            .children(Icon(h, ArrowDown)),
          h.button
            .class("mx-icon-btn")
            .attrs({ type: "button", "aria-label": `Edit ${rule.name}` })
            .on("click", RulesTabMessage.ClickedEditRule({ ruleId: rule.id }))
            .children(Icon(h, Pencil)),
          h.button
            .class("mx-icon-btn danger")
            .attrs({ type: "button", "aria-label": `Delete ${rule.name}` })
            .on("click", RulesTabMessage.ClickedDeleteRule({ ruleId: rule.id }))
            .children(Icon(h, Trash2))
        )
    );
}

export const RulesTab = RulesTabNoDeps.pipe(Component.provide(OrganizeLayer));
