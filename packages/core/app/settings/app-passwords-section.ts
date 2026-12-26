import { CoreApi } from "@open-workspace/core/shared/api";
import { Layer, Option, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiHttpApi, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { KeyRound, Plus } from "lucide";

import "../styles/admin-apps.css";

import type {
  AppPassword,
  AppPasswords,
} from "../../shared/api/groups/account.ts";
import { Icon } from "../components/icon.ts";
import { CoreClient } from "../services/core-client.ts";
import { failureMessage } from "../session/sign-in-page.ts";
import { ActionFailed } from "../ui/action-failed.ts";
import {
  DashedPrompt,
  EmptyState,
  LoadingRows,
  PageHeader,
} from "../ui/blocks.ts";
import { ConfirmDialog } from "../ui/confirm-dialog.ts";
import { StepDialog } from "../ui/dialog-route.ts";
import { FailedLoad } from "../ui/failed-load.ts";
import { FormDialog } from "../ui/form-dialog.ts";
import { keepLoaded } from "../ui/keep-loaded.ts";
import { OneTimeSecretDialog, Secret } from "../ui/one-time-secret-dialog.ts";
import { TextField } from "../ui/text-field.ts";
import { addToast } from "../ui/toast.ts";
import { AppPasswordsTag, GetAppPasswords } from "./account-queries.ts";
import { fullDate, shortDate } from "./format.ts";

const AppPasswordsFailed = FailedLoad(
  "settings/AppPasswordsFailed",
  GetAppPasswords
);

/** POST /api/auth/app-passwords: the password comes back once. */
export class CreateAppPassword extends UiHttpApi.CommandService<CreateAppPassword>()(
  "settings/CreateAppPassword",
  {
    api: CoreApi,
    client: CoreClient,
    group: "account",
    endpoint: "createAppPassword",
    invalidates: () => [AppPasswordsTag],
  }
) {}

/** DELETE /api/auth/app-passwords/:id: the app is signed out at its next request. */
export class RevokeAppPassword extends UiHttpApi.CommandService<RevokeAppPassword>()(
  "settings/RevokeAppPassword",
  {
    api: CoreApi,
    client: CoreClient,
    group: "account",
    endpoint: "revokeAppPassword",
    invalidates: () => [AppPasswordsTag],
  }
) {}

const PasswordForm = Validation.make({
  name: {
    required: "Name the app, such as “iPhone Calendar”",
    isEmpty: (name: string) => name.trim() === "",
    rules: [
      [
        (name) => name.trim().length <= 60,
        "The name can be at most 60 characters",
      ],
    ],
  },
  /** The paths of what the app may use. */
  chosen: {
    value: Schema.Array(Schema.String),
    required: "Choose what the app may use",
  },
});

/** `?dialog=` of the form that makes one. */
const CREATE_DIALOG = "new";

const Confirming = Schema.Struct({ id: Schema.String, name: Schema.String });

const Created = Schema.Struct({
  password: Secret,
  username: Schema.String,
});

export const AppPasswordsMessage = UiSchema.TaggedEnum({
  ClickedCreate: {},
  /** `?dialog=new` opened: the form starts empty, with everything chosen. */
  OpenedCreateDialog: {},
  /** What may be chosen loaded or changed: chosen, if the open form wasn't yet. */
  LoadedAppPasswords: {},
  RequestedCloseCreateDialog: {},
  UpdatedName: { value: Schema.String },
  ToggledResource: { path: Schema.String, checked: Schema.Boolean },
  SubmittedCreateForm: {},
  SucceededCreateAppPassword: { password: Secret },
  FailedCreateAppPassword: { message: Schema.String },
  ClosedSecretDialog: {},
  ClickedRevoke: { password: Confirming },
  RequestedCloseRevokeDialog: {},
  ClickedConfirmRevoke: {},
  SucceededRevokeAppPassword: { name: Schema.String },
  FailedRevokeAppPassword: { message: Schema.String },
});

type Msg = typeof AppPasswordsMessage.Type;

/** What had loaded; a failed refresh keeps it. */
const loaded = (result: AsyncResult.AsyncResult<AppPasswords, unknown>) =>
  Option.getOrNull(AsyncResult.value(result));

/**
 * Settings → App passwords: passwords for apps that can't sign in with
 * OAuth (Apple Calendar over CalDAV), each for what the person chose. A
 * new one is shown once, with the user name and server to type beside it.
 */
export const AppPasswordsSectionNoDeps = Html.component({
  name: "AppPasswordsSection",
  props: Schema.Struct({
    dialog: Schema.NullOr(Schema.String),
    origin: Schema.String,
    /** The time, to the minute, for the dates' years. */
    now: Schema.Number,
  }),
  model: Schema.Struct({
    form: PasswordForm.State,
    createError: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
    secret: Schema.NullOr(Created),
    confirming: Schema.NullOr(Confirming),
    revokeError: Schema.NullOr(Schema.String),
    /** Whether the open form's choices were filled: once per opening, and once what may be chosen has loaded. */
    filled: Schema.Boolean,
  }),
  message: AppPasswordsMessage,
  queries: {
    passwords: {
      query: GetAppPasswords,
      args: () => ({}),
      onChange: () => AppPasswordsMessage.LoadedAppPasswords(),
    },
  },
  // A password is shown once: never from history.
  restore: (model) => ({
    ...model,
    saving: false,
    secret: null,
    confirming: null,
  }),
}).make({
  init: () => ({
    form: PasswordForm.init({ name: "", chosen: [] }),
    createError: null,
    saving: false,
    secret: null,
    confirming: null,
    revokeError: null,
    filled: false,
  }),
  onPropsChange: (props, previous) =>
    props.dialog === CREATE_DIALOG && previous.dialog !== CREATE_DIALOG
      ? AppPasswordsMessage.OpenedCreateDialog()
      : undefined,
  update: {
    ClickedCreate: ($) =>
      $.run(StepDialog.make({ dialog: CREATE_DIALOG }).pipe(Command.asNoop)),
    OpenedCreateDialog: ($) => {
      const value = loaded($.queries.passwords);

      return $.evolve({
        form: PasswordForm.init({
          name: "",
          chosen: (value?.resources ?? []).map((resource) => resource.path),
        }),
        filled: value !== null,
        createError: null,
      });
    },
    // Opened from a link before the list loaded: everything chosen once it has.
    LoadedAppPasswords: ($) => {
      const value = loaded($.queries.passwords);

      if ($.props.dialog !== CREATE_DIALOG || $.model.filled || !value) {
        return $.model;
      }

      return $.evolve({
        form: PasswordForm.change(
          "chosen",
          value.resources.map((resource) => resource.path)
        ),
        filled: true,
      });
    },
    RequestedCloseCreateDialog: ($) =>
      $.model.saving
        ? $.model
        : $.run(StepDialog.make({ dialog: null }).pipe(Command.asNoop)),
    UpdatedName: ($, { value }) =>
      $.evolve({ form: PasswordForm.change("name", value) }),
    ToggledResource: ($, { path, checked }) => {
      const others = $.model.form.values.chosen.filter((item) => item !== path);

      return $.evolve({
        form: PasswordForm.change(
          "chosen",
          checked ? [...others, path] : others
        ),
      });
    },
    SubmittedCreateForm: ($) => {
      if ($.model.saving) return $.model;
      const form = PasswordForm.submit($.model.form);
      const values = PasswordForm.validate(form).value;

      if (Option.isNone(values)) return $.evolve({ form });

      const { name, chosen } = values.value;

      return $.evolve({ form, saving: true, createError: null }).run(
        CreateAppPassword.make({
          payload: { name: name.trim(), resources: chosen },
        }).pipe(
          Command.match({
            onSuccess: ({ password }) =>
              AppPasswordsMessage.SucceededCreateAppPassword({
                password: Redacted.make(password),
              }),
            onFailure: (error) =>
              AppPasswordsMessage.FailedCreateAppPassword({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    SucceededCreateAppPassword: ($, { password }) =>
      $.evolve({
        saving: false,
        secret: {
          password,
          username: loaded($.queries.passwords)?.username ?? "",
        },
      }).run(StepDialog.make({ dialog: null }).pipe(Command.asNoop)),
    FailedCreateAppPassword: ($, { message }) =>
      $.evolve({ saving: false, createError: message }),
    ClosedSecretDialog: ($) => $.evolve({ secret: null }),
    ClickedRevoke: ($, { password }) =>
      $.evolve({ confirming: password, revokeError: null }),
    RequestedCloseRevokeDialog: ($) => $.evolve({ confirming: null }),
    ClickedConfirmRevoke: ($) => {
      const password = $.model.confirming;

      if (password === null) return $.model;

      return $.evolve({ confirming: null }).run(
        RevokeAppPassword.make({ params: { id: password.id } }).pipe(
          Command.match({
            onSuccess: () =>
              AppPasswordsMessage.SucceededRevokeAppPassword({
                name: password.name,
              }),
            onFailure: (error) =>
              AppPasswordsMessage.FailedRevokeAppPassword({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    SucceededRevokeAppPassword: ($, { name }) =>
      $.send(
        ToastProvider,
        addToast("app-password-revoked", `${name} signed out`)
      ),
    FailedRevokeAppPassword: ($, { message }) =>
      $.evolve({ revokeError: message }),
  },
  view: (h, model) => {
    const busy = h.isRunning(RevokeAppPassword);
    const value = loaded(h.queries.passwords);
    const server = new URL(h.props.origin).host;
    const { fields } = PasswordForm.validate(model.form);

    return h.div.class("settings-section").children(
      PageHeader(
        h,
        "App passwords",
        "For apps that can't sign in with your account, such as Apple Calendar. Each works only for what you chose, and you can revoke it at any time."
      ),
      model.revokeError !== null &&
        ActionFailed(h, {
          title: "The app password wasn't revoked",
          message: model.revokeError,
        }),
      AsyncResult.match(keepLoaded(h.queries.passwords), {
        onInitial: () => LoadingRows(h, 2),
        onFailure: () =>
          AppPasswordsFailed(h, {
            key: "failed",
            props: { what: "your app passwords" },
          }),
        onSuccess: ({ value: passwords }) =>
          passwordsView(h, passwords, server, busy, h.props.now),
      }),
      FormDialog(h, {
        key: "create-app-password",
        open: h.props.dialog === CREATE_DIALOG && value !== null,
        title: "New app password",
        detail:
          "Name it after the app and device, so you know which to revoke later.",
        submit: model.saving ? "Creating…" : "Create password",
        busy: model.saving,
        error: model.createError,
        onSubmit: AppPasswordsMessage.SubmittedCreateForm(),
        onCancel: AppPasswordsMessage.RequestedCloseCreateDialog(),
        fields: h.div.style({ display: "contents" }).children(
          TextField(h, {
            key: "app-password-name",
            label: "Name",
            value: model.form.values.name,
            field: fields.name,
            placeholder: "iPhone Calendar",
            autocomplete: "off",
            onUpdate: (text) =>
              AppPasswordsMessage.UpdatedName({ value: text }),
          }),
          h.fieldset.class("events").children(
            h.legend("The app may use"),
            h.div.class("group").children(
              (value?.resources ?? []).map((resource) =>
                h.label
                  .key(resource.path)
                  .class("pick")
                  .children(
                    h.input
                      .attr("type", "checkbox")
                      .checked(model.form.values.chosen.includes(resource.path))
                      .disabled(model.saving)
                      .on("change", ({ checked }) =>
                        AppPasswordsMessage.ToggledResource({
                          path: resource.path,
                          checked,
                        })
                      ),
                    h.span
                      .class("grow")
                      .children(
                        h.b(resource.name),
                        h.small
                          .class("code")
                          .children(`${h.props.origin}${resource.path}`)
                      )
                  )
              )
            ),
            fields.chosen._tag === "Invalid" &&
              h.span
                .class("err")
                .attr("role", "alert")
                .children(fields.chosen.errors[0])
          )
        ),
      }),
      OneTimeSecretDialog(h, {
        key: "app-password",
        secret: model.secret?.password ?? null,
        what: "app password",
        where: "the app",
        details:
          model.secret === null
            ? []
            : [
                { label: "Server", value: server },
                { label: "User name", value: model.secret.username },
              ],
        onClose: AppPasswordsMessage.ClosedSecretDialog(),
      }),
      ConfirmDialog(h, {
        key: "revoke-app-password",
        open: model.confirming !== null,
        title: `Revoke ${model.confirming?.name ?? "app password"}?`,
        detail: `The app is signed out at once. To use it again, make a new app password and type it in the app.`,
        confirm: "Revoke",
        danger: true,
        busy,
        onConfirm: AppPasswordsMessage.ClickedConfirmRevoke(),
        onCancel: AppPasswordsMessage.RequestedCloseRevokeDialog(),
      })
    );
  },
});

function passwordsView(
  h: Html.H<Msg>,
  value: AppPasswords,
  server: string,
  busy: boolean,
  now: number
) {
  if (value.resources.length === 0) {
    return h.div.class("group").children(
      EmptyState(h, {
        icon: KeyRound,
        title: "Nothing here takes app passwords",
        detail:
          "None of this workspace's apps lets other apps sign in with a password. Apps that can connect to your account sign in with it instead.",
      })
    );
  }

  const create = h.button
    .class("btn btn-primary btn-sm")
    .attr("type", "button")
    .on("click", AppPasswordsMessage.ClickedCreate())
    .children(Icon(h, Plus), "Create an app password");

  return h.div.children(
    value.passwords.length === 0
      ? DashedPrompt(h, {
          title: "No app passwords",
          detail:
            "Create one for each app and device that asks for a password, such as the calendar on your iPhone.",
          action: create,
        })
      : h.div.children(
          h.ul
            .class("group apps")
            .attr("aria-label", "App passwords")
            .children(
              value.passwords.map((password) =>
                passwordRow(h, password, busy, now)
              )
            ),
          h.div.class("ph-actions").children(create)
        ),
    h.p
      .class("note-plain")
      .children(
        "In the app, sign in at ",
        h.b(server),
        " with your address ",
        h.b(value.username),
        " and the app password."
      )
  );
}

function passwordRow(
  h: Html.H<Msg>,
  password: AppPassword,
  busy: boolean,
  now: number
) {
  return h.li
    .key(password.id)
    .class("connected-app")
    .attr("aria-label", password.name)
    .children(
      h.div.class("row").children(
        h.span.class("ic2").children(Icon(h, KeyRound)),
        h.div.class("grow").children(
          h.b(password.name),
          h.small(
            password.resources.length === 0
              ? "Reaches nothing here any more"
              : password.resources.map((resource) => resource.name).join(", ")
          ),
          h.small(
            "Created ",
            h.time
              .attrs({
                datetime: password.createdAt,
                title: fullDate(password.createdAt),
              })
              .children(shortDate(password.createdAt, now)),
            ", ",
            password.lastUsedAt === null
              ? "not used yet"
              : h.span(
                  "last used ",
                  h.time
                    .attrs({
                      datetime: password.lastUsedAt,
                      title: fullDate(password.lastUsedAt),
                    })
                    .children(shortDate(password.lastUsedAt, now))
                )
          )
        ),
        h.button
          .class("link link-danger")
          .attrs({ type: "button", "aria-label": `Revoke ${password.name}` })
          .disabled(busy)
          .on(
            "click",
            AppPasswordsMessage.ClickedRevoke({
              password: { id: password.id, name: password.name },
            })
          )
          .children("Revoke")
      )
    );
}

export const AppPasswordsSection = AppPasswordsSectionNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetAppPasswords.layer,
      CreateAppPassword.layer,
      RevokeAppPassword.layer
    ).pipe(Layer.provide(CoreClient.layer), Layer.merge(StepDialog.layer))
  )
);
