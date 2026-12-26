import { Option, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid, ToastProvider } from "effect/ui/kit";
import { CheckCircle2, LoaderCircle } from "lucide";

import type { ProvisioningStatus } from "../../../shared/api/groups/admin-apps.ts";
import { AppKind } from "../../../shared/api/groups/admin-apps.ts";
import { Icon } from "../../components/icon.ts";
import { failureMessage } from "../../session/sign-in-page.ts";
import { ActionFailed } from "../../ui/action-failed.ts";
import { Chip, LoadingRows } from "../../ui/blocks.ts";
import { ConfirmDialog } from "../../ui/confirm-dialog.ts";
import { dateLocale } from "../../ui/date-locale.ts";
import { FailedLoad } from "../../ui/failed-load.ts";
import { keepLoaded } from "../../ui/keep-loaded.ts";
import { Secret } from "../../ui/one-time-secret-dialog.ts";
import { TextField } from "../../ui/text-field.ts";
import { addToast } from "../../ui/toast.ts";
import {
  GetOidcProvisioning,
  GetSamlProvisioning,
  RemoveOidcProvisioning,
  RemoveSamlProvisioning,
  SaveOidcProvisioning,
  SaveSamlProvisioning,
  SyncOidcProvisioning,
  SyncSamlProvisioning,
  TestOidcProvisioning,
  TestSamlProvisioning,
} from "./apps-queries.ts";
import { SwitchRow } from "./fields.ts";

const OidcProvisioningFailed = FailedLoad(
  "admin/OidcProvisioningFailed",
  GetOidcProvisioning
);

const SamlProvisioningFailed = FailedLoad(
  "admin/SamlProvisioningFailed",
  GetSamlProvisioning
);

const ProvisioningForm = Validation.make(
  {
    baseUrl: {
      required: "Add the application's SCIM base URL",
      rules: [
        [
          (value: string) => value.trim().startsWith("https://"),
          "The SCIM URL must start with https://",
        ],
      ],
    },
    token: { value: Secret },
    enabled: { value: Schema.Boolean },
  },
  { mode: "onBlur" }
);

const FormRef = Html.ref("ProvisioningForm", "form");
const Field = Schema.Literals(["baseUrl", "token"]);

export const AppProvisioningMessage = UiSchema.TaggedEnum({
  UpdatedBaseUrl: { value: Schema.String },
  UpdatedToken: { token: Secret },
  LeftField: { name: Field },
  ToggledEnabled: { checked: Schema.Boolean },
  SubmittedProvisioning: {},
  SucceededSaveProvisioning: {},
  ClickedTest: {},
  SucceededTest: {
    reachable: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  },
  ClickedSync: {},
  SucceededSync: {},
  ClickedStop: {},
  RequestedCloseStopDialog: {},
  ConfirmedStop: {},
  SucceededStop: {},
  FailedProvisioning: { message: Schema.String },
});

const sameServer = (a: string, b: string) => {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
};

const when = (value: string | null) =>
  value === null
    ? "never"
    : new Date(value).toLocaleString(dateLocale, {
        dateStyle: "medium",
        timeStyle: "short",
      });

/**
 * Provisioning (SCIM): creates people and teams in the application before
 * they sign in, and deactivates people who lose access.
 */
export const AppProvisioning = Html.component({
  name: "AppProvisioning",
  props: Schema.Struct({
    kind: AppKind,
    id: Schema.String,
    managed: Schema.Boolean,
    signInEnabled: Schema.Boolean,
  }),
  model: Schema.Struct({
    /** The edited form; null until the first edit, showing what's saved. */
    form: Schema.NullOr(ProvisioningForm.State),
    submitting: Schema.Boolean,
    confirmingStop: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: AppProvisioningMessage,
  queries: {
    oidc: {
      query: GetOidcProvisioning,
      args: ({ props }) =>
        props.kind === "oidc-clients"
          ? { params: { id: props.id } }
          : undefined,
    },
    saml: {
      query: GetSamlProvisioning,
      args: ({ props }) =>
        props.kind === "saml-applications"
          ? { params: { id: props.id } }
          : undefined,
    },
  },
  // The token never goes into history.
  restore: (model) => ({
    ...model,
    submitting: false,
    confirmingStop: false,
    form: null,
  }),
}).make({
  init: () => ({
    form: null,
    submitting: false,
    confirmingStop: false,
    error: null,
  }),
  update: {
    UpdatedBaseUrl: ($, { value }) =>
      $.evolve({ form: ProvisioningForm.change(current($), "baseUrl", value) }),
    UpdatedToken: ($, { token }) =>
      $.evolve({ form: ProvisioningForm.change(current($), "token", token) }),
    LeftField: ($, { name }) =>
      $.evolve({ form: ProvisioningForm.blur(current($), name) }),
    ToggledEnabled: ($, { checked }) =>
      $.evolve({
        form: ProvisioningForm.change(current($), "enabled", checked),
      }),
    SubmittedProvisioning: ($) => {
      if ($.model.submitting) return $.model;
      const form = ProvisioningForm.submit(current($));

      return Option.match(ProvisioningForm.validate(form).value, {
        onNone: () =>
          $.evolve({ form }).run(FormFocusInvalid.make({ ref: FormRef })),
        onSome: ({ baseUrl, token, enabled }) => {
          const newToken = Redacted.value(token).trim();

          // A blank token keeps the saved one, so it isn't sent.
          const payload =
            newToken === ""
              ? { baseUrl: baseUrl.trim(), enabled }
              : { baseUrl: baseUrl.trim(), enabled, token: newToken };

          const params = { id: $.props.id };

          const match = Command.match({
            onSuccess: () => AppProvisioningMessage.SucceededSaveProvisioning(),
            onFailure: (error: Parameters<typeof failureMessage>[0]) =>
              AppProvisioningMessage.FailedProvisioning({
                message: failureMessage(error),
              }),
          });

          return $.evolve({ form, submitting: true, error: null }).run(
            $.props.kind === "oidc-clients"
              ? SaveOidcProvisioning.make({ params, payload }).pipe(match)
              : SaveSamlProvisioning.make({ params, payload }).pipe(match)
          );
        },
      });
    },
    SucceededSaveProvisioning: ($) =>
      $.evolve({ submitting: false, form: null }).send(
        ToastProvider,
        addToast("provisioning-saved", "Provisioning saved")
      ),
    ClickedTest: ($) => {
      const { baseUrl, token } = current($).values;

      const form = ProvisioningForm.submit(current($));

      if (ProvisioningForm.validate(form).fields.baseUrl._tag === "Invalid") {
        return $.evolve({ form }).run(FormFocusInvalid.make({ ref: FormRef }));
      }

      const params = { id: $.props.id };

      const newToken = Redacted.value(token).trim();

      // A blank token tests with the saved one, so it isn't sent.
      const payload =
        newToken === ""
          ? { baseUrl: baseUrl.trim() }
          : { baseUrl: baseUrl.trim(), token: newToken };

      const match = Command.match({
        onSuccess: (result: {
          readonly reachable: boolean;
          readonly error: string | null;
        }) =>
          AppProvisioningMessage.SucceededTest({
            reachable: result.reachable,
            error: result.error,
          }),
        onFailure: (error: Parameters<typeof failureMessage>[0]) =>
          AppProvisioningMessage.FailedProvisioning({
            message: failureMessage(error),
          }),
      });

      return $.evolve({ error: null }).run(
        $.props.kind === "oidc-clients"
          ? TestOidcProvisioning.make({ params, payload }).pipe(match)
          : TestSamlProvisioning.make({ params, payload }).pipe(match)
      );
    },
    SucceededTest: ($, { reachable, error }) =>
      reachable
        ? $.send(
            ToastProvider,
            addToast(
              "provisioning-test",
              "The application accepted the URL and token"
            )
          )
        : $.evolve({ error: error ?? "The application did not respond" }),
    ClickedSync: ($) => {
      const params = { id: $.props.id };

      const match = Command.match({
        onSuccess: () => AppProvisioningMessage.SucceededSync(),
        onFailure: (error: Parameters<typeof failureMessage>[0]) =>
          AppProvisioningMessage.FailedProvisioning({
            message: failureMessage(error),
          }),
      });

      return $.evolve({ error: null }).run(
        $.props.kind === "oidc-clients"
          ? SyncOidcProvisioning.make({ params }).pipe(match)
          : SyncSamlProvisioning.make({ params }).pipe(match)
      );
    },
    SucceededSync: ($) =>
      $.send(ToastProvider, addToast("provisioning-sync", "Sync requested")),
    ClickedStop: ($) => $.evolve({ confirmingStop: true }),
    RequestedCloseStopDialog: ($) => $.evolve({ confirmingStop: false }),
    ConfirmedStop: ($) => {
      const params = { id: $.props.id };

      const match = Command.match({
        onSuccess: () => AppProvisioningMessage.SucceededStop(),
        onFailure: (error: Parameters<typeof failureMessage>[0]) =>
          AppProvisioningMessage.FailedProvisioning({
            message: failureMessage(error),
          }),
      });

      return $.evolve({ confirmingStop: false, error: null }).run(
        $.props.kind === "oidc-clients"
          ? RemoveOidcProvisioning.make({ params }).pipe(match)
          : RemoveSamlProvisioning.make({ params }).pipe(match)
      );
    },
    SucceededStop: ($) =>
      $.evolve({ form: null }).send(
        ToastProvider,
        addToast("provisioning-removed", "Provisioning removed")
      ),
    FailedProvisioning: ($, { message }) =>
      $.evolve({ submitting: false, error: message }),
  },
  view: (h, model) => {
    const result = keepLoaded(
      h.props.kind === "oidc-clients" ? h.queries.oidc : h.queries.saml
    );

    return AsyncResult.match(result, {
      onInitial: () => LoadingRows(h, 2),
      onFailure: () =>
        (h.props.kind === "oidc-clients"
          ? OidcProvisioningFailed
          : SamlProvisioningFailed)(h, {
          key: "failed",
          props: { what: "provisioning" },
        }),
      onSuccess: ({ value }) =>
        view(
          h,
          { ...model, form: model.form ?? savedForm(value.provisioning) },
          value.provisioning,
          h.props
        ),
    });
  },
});

/** The form showing what's saved, before any edit. */
function savedForm(saved: ProvisioningStatus | null) {
  return ProvisioningForm.init({
    baseUrl: saved?.baseUrl ?? "",
    token: Redacted.make(""),
    enabled: saved?.enabled ?? true,
  });
}

/** An app as its query answers it: what matters here is its provisioning. */
type Provisioned = { readonly provisioning: ProvisioningStatus | null };

/** The form as edited, or as saved. */
function current<E>($: {
  readonly model: { readonly form: typeof ProvisioningForm.State.Type | null };
  readonly props: { readonly kind: AppKind };
  readonly queries: {
    readonly oidc: AsyncResult.AsyncResult<Provisioned, E>;
    readonly saml: AsyncResult.AsyncResult<Provisioned, E>;
  };
}) {
  if ($.model.form !== null) return $.model.form;

  const result = keepLoaded(
    $.props.kind === "oidc-clients" ? $.queries.oidc : $.queries.saml
  );

  return savedForm(
    AsyncResult.isSuccess(result) ? result.value.provisioning : null
  );
}

type Model = {
  readonly form: typeof ProvisioningForm.State.Type;
  readonly submitting: boolean;
  readonly confirmingStop: boolean;
  readonly error: string | null;
};

type Message = typeof AppProvisioningMessage.Type;

type Props = { readonly managed: boolean; readonly signInEnabled: boolean };

function view(
  h: Html.H<Message>,
  model: Model,
  saved: ProvisioningStatus | null,
  props: Props
) {
  const { managed } = props;
  const validated = ProvisioningForm.validate(model.form);

  const moved =
    saved !== null &&
    model.form.values.baseUrl.trim() !== "" &&
    !sameServer(saved.baseUrl, model.form.values.baseUrl);

  const syncing =
    h.isRunning(SyncOidcProvisioning) || h.isRunning(SyncSamlProvisioning);

  const testing =
    h.isRunning(TestOidcProvisioning) || h.isRunning(TestSamlProvisioning);

  const status =
    saved === null
      ? null
      : saved.paused
        ? h.p
            .class("inline-warn")
            .attr("role", "status")
            .children("Sync paused while sign-in is off")
        : saved.syncing
          ? h.p
              .class("status-line")
              .attr("role", "status")
              .children(Icon(h, LoaderCircle), "Sync in progress")
          : saved.lastError === null
            ? saved.enabled && saved.lastSuccessAt !== null
              ? h.p
                  .class("status-line ok")
                  .children(Icon(h, CheckCircle2), "In sync")
              : null
            : h.p.class("err").attr("role", "alert").children(saved.lastError);

  return h.form
    .ref(FormRef)
    .attrs({ novalidate: "", "aria-label": "Provisioning" })
    .on("submit", AppProvisioningMessage.SubmittedProvisioning())
    .children(
      h.section.class("group").children(
        h.header
          .class("card-head")
          .children(
            h.div
              .class("grow")
              .children(
                h.b("Provisioning (SCIM)"),
                h.small(
                  "Creates people and teams in the application before they sign in, and deactivates people who lose access."
                )
              ),
            saved !== null &&
              Chip(
                h,
                saved.enabled ? "On" : "Off",
                saved.enabled && !saved.paused ? "blue" : "quiet"
              )
          ),
        managed &&
          h.p
            .class("card-pad help")
            .children(
              saved === null
                ? "This app is declared in alchemy.run.ts. To provision it, add provisioning to its declaration there and deploy."
                : "This app's provisioning is managed by alchemy.run.ts (its provisioning option): change the URL, token or switch there and deploy. Sync now still works here."
            ),
        saved !== null &&
          h.div
            .class("card-pad")
            .children(
              h.dl
                .class("stats")
                .children(
                  h.div.children(h.dt("People"), h.dd(String(saved.users))),
                  h.div.children(
                    h.dt("Deactivated"),
                    h.dd(String(saved.deactivatedUsers))
                  ),
                  h.div.children(h.dt("Groups"), h.dd(String(saved.groups)))
                ),
              h.small
                .class("help")
                .children(
                  `Last sync ${when(saved.lastSyncAt)}${saved.lastSuccessAt === null ? "" : `, last complete ${when(saved.lastSuccessAt)}`}.`
                ),
              status
            ),
        h.div.class("card-pad form-stack").children(
          TextField(h, {
            key: "baseUrl",
            label: "SCIM base URL",
            type: "url",
            placeholder: "https://app.example.com/scim/v2",
            value: model.form.values.baseUrl,
            field: validated.fields.baseUrl,
            disabled: managed || model.submitting,
            onUpdate: (value) =>
              AppProvisioningMessage.UpdatedBaseUrl({ value }),
            onBlur: AppProvisioningMessage.LeftField({ name: "baseUrl" }),
          }),
          TextField(h, {
            key: "token",
            label: "Bearer token",
            type: "password",
            autocomplete: "off",
            placeholder: managed
              ? saved === null
                ? ""
                : "Kept as a deployment secret"
              : moved
                ? "Needed for the new server"
                : saved === null
                  ? "From the application's SCIM settings"
                  : "Saved; enter a new one to replace it",
            help: moved
              ? "The URL is on another server, so the saved token won't be sent to it."
              : undefined,
            value: Redacted.value(model.form.values.token),
            field: validated.fields.token,
            disabled: managed || model.submitting,
            onUpdate: (value) =>
              AppProvisioningMessage.UpdatedToken({
                token: Redacted.make(value),
              }),
            onBlur: AppProvisioningMessage.LeftField({ name: "token" }),
          }),
          h.small
            .class("help")
            .children(
              "People with access get an account in the application. Losing access deactivates the account. Teams that grant access are synced as groups, except Everyone. Workspace changes sync within a minute and are checked hourly. Sync now reapplies users and groups to the application."
            ),
          SwitchRow(h, {
            label: "Sync changes to this application",
            detail: props.signInEnabled
              ? "Turn off to pause provisioning."
              : "Sync waits until sign-in is on.",
            checked: model.form.values.enabled,
            disabled: managed,
            onToggle: (checked) =>
              AppProvisioningMessage.ToggledEnabled({ checked }),
          })
        ),
        model.error !== null &&
          ActionFailed(h, {
            title: "Provisioning needs attention",
            message: model.error,
          }),
        h.footer.class("card-foot").children(
          saved !== null &&
            !managed &&
            h.button
              .class("btn btn-quiet btn-danger-text")
              .attr("type", "button")
              .on("click", AppProvisioningMessage.ClickedStop())
              .children("Stop provisioning"),
          h.span.class("grow"),
          saved !== null &&
            h.button
              .class("btn btn-quiet")
              .attr("type", "button")
              .disabled(
                syncing || saved.syncing || saved.paused || !saved.enabled
              )
              .on("click", AppProvisioningMessage.ClickedSync())
              .children("Sync now"),
          !managed &&
            h.button
              .class("btn btn-quiet")
              .attr("type", "button")
              .disabled(testing)
              .on("click", AppProvisioningMessage.ClickedTest())
              .children(testing ? "Testing…" : "Test connection"),
          !managed &&
            h.button
              .class("btn btn-primary")
              .attr("type", "submit")
              .disabled(model.submitting)
              .children(
                saved === null
                  ? "Set up provisioning"
                  : model.submitting
                    ? "Saving…"
                    : "Save"
              )
        )
      ),
      ConfirmDialog(h, {
        key: "stop",
        open: model.confirmingStop,
        title: "Stop provisioning?",
        detail:
          "Changes to people and teams are no longer sent to the application. People already created in it stay there.",
        confirm: "Stop provisioning",
        danger: true,
        onConfirm: AppProvisioningMessage.ConfirmedStop(),
        onCancel: AppProvisioningMessage.RequestedCloseStopDialog(),
      })
    );
}
