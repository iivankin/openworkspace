import { Validation } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Switch } from "effect/ui/kit";

import { TextField } from "../../ui/text-field.ts";

/** A handle suggested from a display name: "Team lead" becomes "team-lead". */
export function toSlug(value: string) {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");
}

/** The team's own fields, with the API's limits (shared/api/groups/admin-teams.ts). */
export const TeamValidation = Validation.make({
  name: {
    required: "Enter the team's name",
    rules: [
      [
        (value: string) => value.trim().length >= 2,
        "Use at least 2 characters",
      ],
      Validation.Rule.maxLength(80, "Use at most 80 characters"),
    ],
  },
  slug: {
    required: "Enter a handle",
    rules: [
      [
        (value: string) => value.trim().length >= 2,
        "Use at least 2 characters",
      ],
      Validation.Rule.maxLength(64, "Use at most 64 characters"),
      [
        (value: string) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value.trim()),
        "Use lowercase letters and digits, with single hyphens between them",
      ],
    ],
  },
  description: {
    rules: [
      [
        (value: string) => value.trim().length <= 240,
        "Use at most 240 characters",
      ],
    ],
  },
});

/** Whether a refusal is about the handle: it goes under that field. */
export const isHandleRefusal = (message: string) =>
  /\bhandle\b/iu.test(message);

export type TeamField = "name" | "slug" | "description";

/** Name, handle, description and "everyone", for the new-team and edit dialogs. */
export const teamFields = <M>(
  h: Html.H<M>,
  options: {
    readonly form: typeof TeamValidation.State.Type;
    readonly everyone: boolean;
    /** Declared in alchemy.run.ts: these fields change there. */
    readonly declared: boolean;
    readonly onUpdate: (name: TeamField, value: string) => M;
    readonly onBlur: (name: TeamField) => M;
    readonly onToggleEveryone: (checked: boolean) => M;
  }
) => {
  const validated = TeamValidation.validate(options.form);
  const { description } = validated.fields;

  const descriptionError =
    description._tag === "Invalid" ? description.errors[0] : undefined;

  return h.div.style({ display: "contents" }).children(
    TextField(h, {
      key: "team-name",
      label: "Name",
      value: options.form.values.name,
      field: validated.fields.name,
      placeholder: "Design",
      disabled: options.declared,
      onUpdate: (value) => options.onUpdate("name", value),
      onBlur: options.onBlur("name"),
    }),
    TextField(h, {
      key: "team-slug",
      label: "Handle",
      value: options.form.values.slug,
      field: validated.fields.slug,
      disabled: options.declared,
      help: "Shared with single sign-on apps you allow, in the groups claim.",
      autocomplete: "off",
      verbatim: true,
      onUpdate: (value) => options.onUpdate("slug", value),
      onBlur: options.onBlur("slug"),
    }),
    h.div.class("f", descriptionError !== undefined && "bad").children(
      h.label
        .class("l")
        .attr("for", "team-description")
        .children("Description"),
      h.textarea
        .id("team-description")
        .attrs({
          rows: "3",
          placeholder: "What this team does",
          "aria-invalid": descriptionError === undefined ? undefined : "true",
        })
        .disabled(options.declared)
        .value(options.form.values.description)
        .on("input", ({ value }) => options.onUpdate("description", value))
        .on("blur", options.onBlur("description")),
      descriptionError !== undefined &&
        h.span.class("err").children(descriptionError)
    ),
    Switch(h, {
      props: { checked: options.everyone, disabled: options.declared },
      onToggle: ({ checked }) => options.onToggleEveryone(checked),
      view: (parts) =>
        h.div
          .class("f row2")
          .children(
            h.span.children(
              h.b
                .id("team-everyone-label")
                .children("Everyone in the workspace"),
              h.small(
                "People join when they're activated and leave when they're disabled."
              )
            ),
            parts
              .root(
                h.button
                  .class("switch")
                  .attr("aria-labelledby", "team-everyone-label")
              )
              .children(parts.thumb(h.span.class("thumb")))
          ),
    })
  );
};
