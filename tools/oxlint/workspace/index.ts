import { defineRule, eslintCompatPlugin } from "@oxlint/plugins";

/**
 * `Effect.promise` says the promise never rejects: a rejection becomes a
 * defect, past every `catch`, `orElse` and `orElseSucceed`, and a query
 * built on it fails in a way its error type doesn't name. A page waiting
 * on it can wait forever (the share page did).
 */
const noEffectPromiseRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Effect.promise: a rejection becomes a defect no error handler sees.",
    },
    messages: {
      effectPromise:
        "Use Effect.tryPromise: Effect.promise turns a rejection into a defect, which catch/orElse/orElseSucceed don't see.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;

        if (
          callee.type === "MemberExpression" &&
          !callee.computed &&
          callee.object.type === "Identifier" &&
          callee.object.name === "Effect" &&
          callee.property.type === "Identifier" &&
          callee.property.name === "promise"
        ) {
          context.report({ node, messageId: "effectPromise" });
        }
      },
    };
  },
});

/** This repository's own lint rules. */
const workspacePlugin = eslintCompatPlugin({
  meta: { name: "workspace" },
  rules: { "no-effect-promise": noEffectPromiseRule },
});

export default workspacePlugin;
