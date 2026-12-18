import { CoreApi } from "@open-workspace/core/shared/api";
import { Effect, Layer, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { Command, Component, UiHttpApi, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid, ToastProvider } from "effect/ui/kit";
import { ImageUp, Trash2 } from "lucide";

import { workspaceLogo, workspaceName } from "../../shared/workspace.ts";
import { Brand } from "../components/brand.ts";
import { Icon } from "../components/icon.ts";
import { CoreClient } from "../services/core-client.ts";
import { SessionTag } from "../session/get-bootstrap.ts";
import { Facts, PageHeader } from "../ui/blocks.ts";
import { StepDialog } from "../ui/dialog-route.ts";
import { FormDialog } from "../ui/form-dialog.ts";
import { TextField } from "../ui/text-field.ts";
import { addToast } from "../ui/toast.ts";
import { failureMessage } from "./context.ts";

/** PUT /api/admin/branding/name. The name comes back with the session check, which the shell reads. */
export class RenameWorkspace extends UiHttpApi.CommandService<RenameWorkspace>()(
  "admin/RenameWorkspace",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminWorkspace",
    endpoint: "renameWorkspace",
    invalidates: () => [SessionTag],
  }
) {}

export const BrandingMessage = UiSchema.TaggedEnum({
  /** `?dialog=name` opened: the form starts from the saved name. */
  OpenedNameDialog: {},
  ClickedEditName: {},
  RequestedCloseNameDialog: {},
  UpdatedName: { value: Schema.String },
  SubmittedNameForm: {},
  SucceededRenameWorkspace: { name: Schema.NullOr(Schema.String) },
  FailedRenameWorkspace: { message: Schema.String },
  ChoseLogo: { file: Schema.instanceOf(File) },
  ClickedRemoveLogo: {},
  SucceededChangeLogo: { removed: Schema.Boolean },
  FailedChangeLogo: { message: Schema.String },
});

const decodeRefusal = Schema.decodeUnknownOption(
  Schema.Struct({ error: Schema.Struct({ message: Schema.String }) })
);

/** Reads the `{ ok: false, error }` sentence of a refusal the Hono routes answered with. */
const refusal = (cause: unknown) =>
  Option.match(decodeRefusal(cause), {
    onNone: () => "The logo wasn't changed. Try again.",
    onSome: (body) => body.error.message,
  });

function logoForm(file: File) {
  const form = new FormData();
  form.set("file", file);

  return form;
}

/**
 * Uploads a new logo (multipart, served by the Hono route) or removes it.
 * The new URL comes with the session check, which the shell and the
 * sign-in screens read.
 */
export class ChangeLogo extends Command.Service<ChangeLogo>()(
  "admin/ChangeLogo",
  {
    args: { file: Schema.NullOr(Schema.instanceOf(File)) },
    success: BrandingMessage,
    invalidates: () => [SessionTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      return ({ file }) => {
        const request =
          file === null
            ? HttpClientRequest.delete("/api/admin/branding/logo")
            : HttpClientRequest.post("/api/admin/branding/logo").pipe(
                HttpClientRequest.bodyFormData(logoForm(file))
              );

        return client.execute(request).pipe(
          Effect.flatMap((response) =>
            response.status < 400
              ? Effect.succeed<typeof BrandingMessage.Type>(
                  BrandingMessage.SucceededChangeLogo({
                    removed: file === null,
                  })
                )
              : response.json.pipe(
                  Effect.map((body) =>
                    BrandingMessage.FailedChangeLogo({ message: refusal(body) })
                  ),
                  Effect.orElseSucceed(() =>
                    BrandingMessage.FailedChangeLogo({ message: refusal(null) })
                  )
                )
          ),
          Effect.catch(() =>
            Effect.succeed<typeof BrandingMessage.Type>(
              BrandingMessage.FailedChangeLogo({
                message:
                  "Couldn't reach the workspace. Check your connection and try again.",
              })
            )
          )
        );
      };
    })
  );
}

export const NameValidation = Validation.make({
  name: {
    rules: [
      Validation.Rule.maxLength(
        workspaceName.maxLength,
        `Use at most ${workspaceName.maxLength} characters`
      ),
      [
        (value: string) => /^[^\p{Cc}]*$/u.test(value),
        "Use plain text, without control characters",
      ],
    ],
  },
});

const NameForm = Html.ref("WorkspaceNameForm", "form");

/** Why the file can't be the logo, or null when it can. */
function logoProblem(file: File) {
  if (!workspaceLogo.types.some((type) => type === file.type)) {
    return "The logo must be a PNG, JPEG, or WebP image.";
  }

  if (file.size <= 0 || file.size > workspaceLogo.maxBytes) {
    return "The logo must be at most 1 MB.";
  }

  return null;
}

/** Administration → Branding: the workspace's name, then its logo. */
export const BrandingSectionNoDeps = Html.component({
  name: "BrandingSection",
  props: Schema.Struct({
    workspaceName: Schema.NullOr(Schema.String),
    logoUrl: Schema.NullOr(Schema.String),
    /** The open dialog: the URL's `?dialog=` (`name`). */
    dialog: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    form: NameValidation.State,
    saving: Schema.Boolean,
    nameError: Schema.NullOr(Schema.String),
    logoError: Schema.NullOr(Schema.String),
  }),
  message: BrandingMessage,
  restore: (model) => ({ ...model, saving: false }),
}).make({
  init: ($) => ({
    form: NameValidation.init({ name: $.props.workspaceName ?? "" }),
    saving: false,
    nameError: null,
    logoError: null,
  }),
  onPropsChange: (props, previous) =>
    props.dialog === "name" && previous.dialog !== "name"
      ? BrandingMessage.OpenedNameDialog()
      : undefined,
  update: {
    ClickedEditName: ($) => $.run(StepDialog.make({ dialog: "name" })),
    OpenedNameDialog: ($) =>
      $.evolve({
        nameError: null,
        form: NameValidation.init({ name: $.props.workspaceName ?? "" }),
      }),
    RequestedCloseNameDialog: ($) =>
      $.model.saving ? $.model : $.run(StepDialog.make({ dialog: null })),
    UpdatedName: ($, { value }) =>
      $.evolve({
        form: (form) => NameValidation.change(form, "name", value),
        nameError: null,
      }),
    SubmittedNameForm: ($) => {
      if ($.model.saving) return $.model;
      const form = NameValidation.submit($.model.form);
      const values = NameValidation.validate(form).value;

      if (Option.isNone(values)) {
        return $.evolve({ form }).run(FormFocusInvalid.make({ ref: NameForm }));
      }

      return $.evolve({ form, saving: true }).run(
        RenameWorkspace.make({
          payload: { name: values.value.name.trim() },
        }).pipe(
          Command.match({
            onSuccess: ({ name }) =>
              BrandingMessage.SucceededRenameWorkspace({ name }),
            onFailure: (error) =>
              BrandingMessage.FailedRenameWorkspace({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    SucceededRenameWorkspace: ($, { name }) =>
      $.evolve({ saving: false })
        .run(StepDialog.make({ dialog: null }))
        .send(
          ToastProvider,
          addToast("workspace-name", name ? "Name saved" : "Name removed")
        ),
    FailedRenameWorkspace: ($, { message }) =>
      $.evolve({ saving: false, nameError: message }),
    ChoseLogo: ($, { file }) => {
      const problem = logoProblem(file);

      return problem === null
        ? $.evolve({ logoError: null }).run(ChangeLogo.make({ file }))
        : $.evolve({ logoError: problem });
    },
    ClickedRemoveLogo: ($) =>
      $.evolve({ logoError: null }).run(ChangeLogo.make({ file: null })),
    SucceededChangeLogo: ($, { removed }) =>
      $.send(
        ToastProvider,
        addToast("workspace-logo", removed ? "Logo removed" : "Logo updated")
      ),
    FailedChangeLogo: ($, { message }) => $.evolve({ logoError: message }),
  },
  view: (h, model) => {
    const busy = h.isRunning(ChangeLogo);
    const validated = NameValidation.validate(model.form);

    return h.div.class("section-body").children(
      PageHeader(
        h,
        "Branding",
        "Your workspace's name and logo, in the app and the browser tab; the logo is on the sign-in screen too."
      ),
      h.section
        .class("card3")
        .attr("aria-label", "Workspace name")
        .children(
          Facts(h, [
            {
              label: "Workspace name",
              value: h.props.workspaceName ?? "Not set: OpenWorkspace is shown",
              trail: h.button
                .class("link")
                .attrs({ type: "button", "aria-label": "Edit workspace name" })
                .on("click", BrandingMessage.ClickedEditName())
                .children("Edit"),
            },
          ])
        ),
      h.section
        .class("card3 logo-card")
        .attr("aria-label", "Logo")
        .children(
          h.header.children(
            h.span
              .class("logo-preview")
              .children(Brand(h, { logoUrl: h.props.logoUrl, size: 56 })),
            h.div
              .class("grow")
              .children(
                h.b(h.props.logoUrl ? "Your logo" : "No logo yet"),
                h.small(
                  h.props.logoUrl
                    ? "Shown in the app and on the sign-in screen."
                    : "The OpenWorkspace mark is shown. Use a square PNG, JPEG or WebP, at most 1 MB."
                )
              )
          ),
          model.logoError !== null &&
            h.div
              .class("banner banner-warn")
              .attr("role", "alert")
              .children(h.div.children(h.small(model.logoError))),
          h.div.class("access-actions").children(
            h.label
              .class("btn btn-quiet btn-sm file-button", busy && "disabled")
              .children(
                Icon(h, ImageUp),
                busy
                  ? "Uploading…"
                  : h.props.logoUrl
                    ? "Replace logo"
                    : "Upload logo",
                h.input
                  .class("visually-hidden")
                  .attrs({
                    type: "file",
                    accept: workspaceLogo.types.join(","),
                    "aria-label": "Logo image",
                  })
                  .disabled(busy)
                  .value("")
                  .on("change", ({ files }) =>
                    files[0]
                      ? BrandingMessage.ChoseLogo({ file: files[0] })
                      : undefined
                  )
              ),
            h.props.logoUrl !== null &&
              h.button
                .class("btn btn-quiet btn-sm")
                .attr("type", "button")
                .disabled(busy)
                .on("click", BrandingMessage.ClickedRemoveLogo())
                .children(Icon(h, Trash2), "Remove logo")
          )
        ),
      FormDialog(h, {
        key: "workspace-name",
        open: h.props.dialog === "name",
        title: "Workspace name",
        detail:
          "Shown in the app's header and the browser tab, in place of OpenWorkspace. Leave it empty to show OpenWorkspace.",
        submit: model.saving ? "Saving…" : "Save name",
        busy: model.saving,
        error: model.nameError,
        formRef: NameForm,
        onSubmit: BrandingMessage.SubmittedNameForm(),
        onCancel: BrandingMessage.RequestedCloseNameDialog(),
        fields: TextField(h, {
          key: "workspace-name",
          label: "Workspace name",
          value: model.form.values.name,
          field: validated.fields.name,
          autocomplete: "organization",
          placeholder: "Acme",
          onUpdate: (value) => BrandingMessage.UpdatedName({ value }),
        }),
      })
    );
  },
});

export const BrandingSection = BrandingSectionNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      RenameWorkspace.layer.pipe(Layer.provide(CoreClient.layer)),
      ChangeLogo.layer,
      StepDialog.layer
    )
  )
);
