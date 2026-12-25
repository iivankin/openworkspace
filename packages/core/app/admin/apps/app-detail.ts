import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Router, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  Button,
  FormFocusInvalid,
  Switch,
  Tabs,
  ToastProvider,
} from "effect/ui/kit";
import { ChevronLeft, FileKey2, RotateCw, Shield, Trash2 } from "lucide";

import type {
  AdminOidcClient,
  AdminSamlApplication,
  AdminState,
} from "../../../shared/api/groups/admin-people.ts";
import { Icon } from "../../components/icon.ts";
import type { HostShared } from "../../modules/contract.ts";
import { AppRoute } from "../../routes.ts";
import { failureMessage } from "../../session/sign-in-page.ts";
import { ActionFailed } from "../../ui/action-failed.ts";
import {
  Banner,
  Chip,
  EmptyState,
  Facts,
  LoadingRows,
} from "../../ui/blocks.ts";
import { ConfirmDialog } from "../../ui/confirm-dialog.ts";
import { StepDialog } from "../../ui/dialog-route.ts";
import { FailedLoad } from "../../ui/failed-load.ts";
import { FormDialog } from "../../ui/form-dialog.ts";
import { keepLoaded } from "../../ui/keep-loaded.ts";
import { addToast } from "../../ui/toast.ts";
import { GetAdminState } from "../admin-queries.ts";
import {
  AccessTeamDraft,
  oidcAdvancedInvalid,
  oidcChange,
  OidcForm,
  OidcValuesSchema,
  oidcValuesFromClient,
  refusedField,
  samlAdvancedInvalid,
  samlChange,
  SamlForm,
  SamlValuesSchema,
  samlLaunchUrl,
  samlValuesFromApplication,
  testSignIn,
} from "./app-form.ts";
import type { OidcValues, SamlValues } from "./app-form.ts";
import { AppProvisioning } from "./app-provisioning.ts";
import {
  DeleteOidcClient,
  DeleteSamlApplication,
  GetSamlApplication,
  RotateOidcClientSecret,
  UpdateOidcClient,
  UpdateSamlApplication,
} from "./apps-queries.ts";
import {
  OidcProviderDetails,
  SamlProviderDetails,
  TestSignIn,
} from "./fields.ts";
import {
  changeOidc,
  applyAttributePreset,
  changeSaml,
  OidcAccessFields,
  OidcAdvancedFields,
  OidcFlag,
  OidcNameField,
  OidcRedirectField,
  OidcText,
  SamlAccessFields,
  SamlAdvancedFields,
  SamlConnectionFields,
  SamlFlag,
  SamlText,
} from "./forms.ts";
import type { OidcEdits, SamlEdits } from "./forms.ts";

const AppFailed = FailedLoad("admin/AppFailed", GetAdminState);

const AppNavigation = Router.navigable(AppRoute);
const EditForm = Html.ref("AppEditForm", "form");
const SettingsForm = Html.ref("AppSettingsForm", "form");

const Tab = Schema.Literals(["overview", "access", "provisioning", "advanced"]);

type Tab = typeof Tab.Type;

const tabs: readonly { readonly value: Tab; readonly label: string }[] = [
  { value: "overview", label: "Overview" },
  { value: "access", label: "Access" },
  { value: "provisioning", label: "Provisioning" },
  { value: "advanced", label: "Advanced" },
];

/**
 * The tab to open for what a refused save asks to fix: the open one when
 * the field is there, else the one that has it.
 */
function tabToFix(
  open: Tab,
  invalid: { readonly access: boolean; readonly advanced: boolean }
) {
  if (invalid.access && (open === "access" || !invalid.advanced)) {
    return "access" as const;
  }

  return invalid.advanced ? ("advanced" as const) : open;
}

const Confirming = Schema.Literals(["none", "rotate", "delete"]);

export const AppDetailMessage = UiSchema.TaggedEnum({
  RefreshedApp: {},
  SelectedTab: { value: Schema.String },
  /** The open tab changed: a refused save opened the one with the field to fix. */
  ChangedTab: {},
  UpdatedOidcText: { name: OidcText, value: Schema.String },
  LeftOidcField: { name: OidcText },
  ToggledOidcFlag: { name: OidcFlag, checked: Schema.Boolean },
  PickedClientType: { value: Schema.Literals(["public", "confidential"]) },
  ChangedOidcScopes: { value: Schema.Array(Schema.String) },
  ChangedOidcAccessTeams: { value: Schema.Array(AccessTeamDraft) },
  UpdatedSamlText: { name: SamlText, value: Schema.String },
  LeftSamlField: { name: SamlText },
  ToggledSamlFlag: { name: SamlFlag, checked: Schema.Boolean },
  PickedNameIdFormat: { value: Schema.Literals(["email", "persistent"]) },
  ChangedSamlAccessTeams: { value: Schema.Array(AccessTeamDraft) },
  PickedAttributePreset: {
    value: Schema.Struct({
      emailAttributeName: Schema.String,
      nameAttributeName: Schema.String,
      groupsAttributeName: Schema.String,
      firstNameAttributeName: Schema.String,
      lastNameAttributeName: Schema.String,
    }),
  },
  ClickedEdit: {},
  RequestedCloseEditDialog: {},
  /** Edit closed, by Cancel or Back: what wasn't saved is dropped. */
  ClosedEditDialog: {},
  SubmittedSettings: {},
  ClickedDiscard: {},
  SucceededSaveApp: {},
  FailedSaveApp: { message: Schema.String },
  ToggledSignIn: { enabled: Schema.Boolean },
  SucceededToggleSignIn: { enabled: Schema.Boolean },
  ClickedRotateSecret: {},
  ClickedDelete: {},
  RequestedCloseConfirmDialog: {},
  ConfirmedRotateSecret: {},
  SucceededRotateSecret: { secret: Schema.String },
  ConfirmedDelete: {},
  SucceededDeleteApp: {},
  FailedAppAction: { message: Schema.String },
});

type Message = typeof AppDetailMessage.Type;

export const AppDetailEvents = UiSchema.TaggedEnum({
  ReceivedSecret: { secret: Schema.String },
});

const oidcEdits: OidcEdits<Message> = {
  text: (name, value) => AppDetailMessage.UpdatedOidcText({ name, value }),
  blur: (name) => AppDetailMessage.LeftOidcField({ name }),
  flag: (name, checked) => AppDetailMessage.ToggledOidcFlag({ name, checked }),
  clientType: (value) => AppDetailMessage.PickedClientType({ value }),
  scopes: (value) => AppDetailMessage.ChangedOidcScopes({ value }),
  accessTeams: (value) => AppDetailMessage.ChangedOidcAccessTeams({ value }),
};

const samlEdits: SamlEdits<Message> = {
  text: (name, value) => AppDetailMessage.UpdatedSamlText({ name, value }),
  blur: (name) => AppDetailMessage.LeftSamlField({ name }),
  flag: (name, checked) => AppDetailMessage.ToggledSamlFlag({ name, checked }),
  nameIdFormat: (value) => AppDetailMessage.PickedNameIdFormat({ value }),
  accessTeams: (value) => AppDetailMessage.ChangedSamlAccessTeams({ value }),
  attributes: (value) => AppDetailMessage.PickedAttributePreset({ value }),
};

type Found =
  | { readonly protocol: "oidc"; readonly app: AdminOidcClient }
  | { readonly protocol: "saml"; readonly app: AdminSamlApplication };

function findApp(state: AdminState, id: string) {
  const client = state.oidcClients.find((item) => item.id === id);

  if (client) return { protocol: "oidc", app: client } satisfies Found;
  const application = state.samlApplications.find((item) => item.id === id);

  return application
    ? ({ protocol: "saml", app: application } satisfies Found)
    : null;
}

/**
 * The app's settings form, by protocol: each holds the settings as last
 * loaded or saved (`saved`, what edits are compared with) beside the tabs'
 * form (`state`) and the Edit dialog's (`edit`, null until something in it
 * changes or is submitted). A SAML app waits for its signing certificate
 * (`SamlLoading`).
 */
const AppForm = UiSchema.TaggedEnum({
  Unknown: {},
  SamlLoading: {},
  Oidc: {
    saved: OidcValuesSchema,
    state: OidcForm.State,
    edit: Schema.NullOr(OidcForm.State),
  },
  Saml: {
    saved: SamlValuesSchema,
    state: SamlForm.State,
    edit: Schema.NullOr(SamlForm.State),
  },
});

type AppForm = typeof AppForm.Type;

type OidcState = typeof OidcForm.State.Type;

type SamlState = typeof SamlForm.State.Type;

const isSaml = (form: AppForm) =>
  form._tag === "Saml" || form._tag === "SamlLoading";

type OidcApp = Extract<AppForm, { readonly _tag: "Oidc" }>;

type SamlApp = Extract<AppForm, { readonly _tag: "Saml" }>;

/** What the Edit dialog shows: what was typed in it, over what is saved. */
const oidcDialog = ({ edit, saved }: OidcApp) => edit ?? OidcForm.init(saved);

const samlDialog = ({ edit, saved }: SamlApp) => edit ?? SamlForm.init(saved);

/** Changes an OIDC app's form, the dialog's while it is open; any other form stays. */
const editOidc =
  (inDialog: boolean, change: (state: OidcState) => OidcState) =>
  (form: AppForm) =>
    form._tag === "Oidc"
      ? AppForm.Oidc(
          inDialog
            ? { ...form, edit: change(oidcDialog(form)) }
            : { ...form, state: change(form.state) }
        )
      : form;

/** Changes a SAML app's form, the dialog's while it is open; any other form stays. */
const editSaml =
  (inDialog: boolean, change: (state: SamlState) => SamlState) =>
  (form: AppForm) =>
    form._tag === "Saml"
      ? AppForm.Saml(
          inDialog
            ? { ...form, edit: change(samlDialog(form)) }
            : { ...form, state: change(form.state) }
        )
      : form;

/** What was typed in the Edit dialog, dropped. */
const withoutEdit = (form: AppForm) =>
  AppForm.match(form, {
    Unknown: () => form,
    SamlLoading: () => form,
    Oidc: (app) => AppForm.Oidc({ ...app, edit: null }),
    Saml: (app) => AppForm.Saml({ ...app, edit: null }),
  });

/** The form back as saved: edits dropped. */
const asSaved = (form: AppForm) =>
  AppForm.match(form, {
    Unknown: () => form,
    SamlLoading: () => form,
    Oidc: ({ saved }) =>
      AppForm.Oidc({ saved, state: OidcForm.init(saved), edit: null }),
    Saml: ({ saved }) =>
      AppForm.Saml({ saved, state: SamlForm.init(saved), edit: null }),
  });

/**
 * The form once its save went through. The dialog's fields join the tabs'
 * form, whose own edits stay to be saved; a tab's save leaves nothing.
 */
const afterSave = (form: AppForm) =>
  AppForm.match(form, {
    Unknown: () => form,
    SamlLoading: () => form,
    Oidc: ({ state, edit }) => {
      const saved = (edit ?? state).values;
      const { name, redirectUri } = saved;

      return AppForm.Oidc({
        saved,
        state:
          edit === null
            ? OidcForm.init(saved)
            : { ...state, values: { ...state.values, name, redirectUri } },
        edit: null,
      });
    },
    Saml: ({ state, edit }) => {
      const saved = (edit ?? state).values;
      const { name, entityId, acsUrl } = saved;

      return AppForm.Saml({
        saved,
        state:
          edit === null
            ? SamlForm.init(saved)
            : { ...state, values: { ...state.values, name, entityId, acsUrl } },
        edit: null,
      });
    },
  });

const oidcDirty = (saved: OidcValues, state: OidcState | null) =>
  state !== null && Object.keys(oidcChange(saved, state.values)).length > 0;

const samlDirty = (saved: SamlValues, state: SamlState | null) =>
  state !== null && Object.keys(samlChange(saved, state.values)).length > 0;

const tabOf = (tab: string | null) =>
  Schema.is(Tab)(tab) ? tab : ("overview" as const);

const openTab = (id: string, tab: string) =>
  Router.replace(
    AppRoute,
    AppRoute.AdminItem({
      params: { section: "sso-applications", id },
      search: tab === "overview" ? {} : { tab },
    })
  ).pipe(Command.asNoop);

/** Whether the app's Edit dialog is open: the URL's `?dialog=edit`. */
const editing = (props: { readonly dialog: string | null }) =>
  props.dialog === "edit";

/**
 * One single sign-on app: what to give it, who may sign in, provisioning and
 * advanced settings. Apps declared in alchemy.run.ts are read-only here.
 */
export const AppDetail = Html.component({
  name: "AppDetail",
  props: Schema.Struct({
    id: Schema.String,
    admin: Schema.Boolean,
    /** The open tab: the URL's `?tab=` (Overview when it is missing or unknown). */
    tab: Schema.NullOr(Schema.String),
    /** The open dialog: the URL's `?dialog=` (`edit`). */
    dialog: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    form: AppForm,
    confirming: Confirming,
    submitting: Schema.Boolean,
    /** A refused save is opening the tab with the field to fix, to focus it there. */
    fixing: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: AppDetailMessage,
  events: AppDetailEvents,
  queries: {
    state: {
      query: GetAdminState,
      args: () => ({}),
      onChange: () => AppDetailMessage.RefreshedApp(),
    },
    saml: {
      query: GetSamlApplication,
      args: ({ props, model }) =>
        model.form._tag === "SamlLoading" || model.form._tag === "Saml"
          ? { params: { id: props.id }, query: {} }
          : undefined,
      onChange: () => AppDetailMessage.RefreshedApp(),
    },
  },
  restore: (model) => ({
    ...model,
    submitting: false,
    fixing: false,
    confirming: "none" as const,
  }),
}).make({
  onPropsChange: (props, previous) =>
    editing(previous) && !editing(props)
      ? AppDetailMessage.ClosedEditDialog()
      : props.tab === previous.tab
        ? undefined
        : AppDetailMessage.ChangedTab(),
  init: () => ({
    form: AppForm.Unknown(),
    confirming: "none" as const,
    submitting: false,
    fixing: false,
    error: null,
  }),
  update: {
    // A fresh load seeds the form, unless someone is editing it.
    RefreshedApp: ($) => {
      const { state } = $.queries;

      if (!AsyncResult.isSuccess(state)) return $.model;
      const found = findApp(state.value, $.props.id);

      if (found === null) return $.model;

      const { form } = $.model;

      if (found.protocol === "oidc") {
        if (
          form._tag === "Oidc" &&
          (oidcDirty(form.saved, form.state) ||
            oidcDirty(form.saved, form.edit))
        ) {
          return $.model;
        }

        const values = oidcValuesFromClient(found.app);

        return $.evolve({
          form: AppForm.Oidc({
            saved: values,
            state: OidcForm.init(values),
            edit: null,
          }),
        });
      }

      if (
        form._tag === "Saml" &&
        (samlDirty(form.saved, form.state) || samlDirty(form.saved, form.edit))
      ) {
        return $.model;
      }

      const cert = $.queries.saml;

      // Its signing certificate comes with the app's own query.
      if (!AsyncResult.isSuccess(cert)) {
        return form._tag === "Saml"
          ? $.model
          : $.evolve({ form: AppForm.SamlLoading() });
      }

      const values = samlValuesFromApplication(
        found.app,
        cert.value.spSigningCertificate
      );

      return $.evolve({
        form: AppForm.Saml({
          saved: values,
          state: SamlForm.init(values),
          edit: null,
        }),
      });
    },
    // A look at another tab replaces the entry: Back leaves the app.
    SelectedTab: ($, { value }) => $.run(openTab($.props.id, value)),
    ChangedTab: ($) =>
      $.model.fixing
        ? $.evolve({ fixing: false }).run(
            FormFocusInvalid.make({ ref: SettingsForm })
          )
        : $.model,
    UpdatedOidcText: ($, { name, value }) =>
      $.evolve({
        form: editOidc(editing($.props), (s) => changeOidc(s, name, value)),
      }),
    LeftOidcField: ($, { name }) =>
      $.evolve({
        form: editOidc(editing($.props), (s) => OidcForm.blur(s, name)),
      }),
    ToggledOidcFlag: ($, { name, checked }) =>
      $.evolve({
        form: editOidc(editing($.props), (s) => changeOidc(s, name, checked)),
      }),
    PickedClientType: ($) => $.model,
    ChangedOidcScopes: ($, { value }) =>
      $.evolve({
        form: editOidc(editing($.props), (s) =>
          changeOidc(s, "allowedScopes", value)
        ),
      }),
    ChangedOidcAccessTeams: ($, { value }) =>
      $.evolve({
        form: editOidc(editing($.props), (s) =>
          changeOidc(s, "accessTeams", value)
        ),
      }),
    UpdatedSamlText: ($, { name, value }) =>
      $.evolve({
        form: editSaml(editing($.props), (s) => changeSaml(s, name, value)),
      }),
    LeftSamlField: ($, { name }) =>
      $.evolve({
        form: editSaml(editing($.props), (s) => SamlForm.blur(s, name)),
      }),
    ToggledSamlFlag: ($, { name, checked }) =>
      $.evolve({
        form: editSaml(editing($.props), (s) => changeSaml(s, name, checked)),
      }),
    PickedNameIdFormat: ($, { value }) =>
      $.evolve({
        form: editSaml(editing($.props), (s) =>
          changeSaml(s, "nameIdFormat", value)
        ),
      }),
    ChangedSamlAccessTeams: ($, { value }) =>
      $.evolve({
        form: editSaml(editing($.props), (s) =>
          changeSaml(s, "accessTeams", value)
        ),
      }),
    PickedAttributePreset: ($, { value }) =>
      $.evolve({
        form: editSaml(editing($.props), (s) => applyAttributePreset(s, value)),
      }),
    // Edit is `?dialog=edit`: Back closes it.
    ClickedEdit: ($) =>
      $.evolve({ error: null }).run(StepDialog.make({ dialog: "edit" })),
    RequestedCloseEditDialog: ($) =>
      $.model.submitting ? $.model : $.run(StepDialog.make({ dialog: null })),
    // A save on its way brings what it saved.
    ClosedEditDialog: ($) =>
      $.model.submitting
        ? $.model
        : $.evolve({ error: null, form: withoutEdit }),
    ClickedDiscard: ($) => $.evolve({ error: null, form: asSaved }),
    SubmittedSettings: ($) => {
      if ($.model.submitting) return $.model;
      const { form } = $.model;
      const inDialog = editing($.props);
      const open = tabOf($.props.tab);

      // To what is to be fixed: in the dialog, or in the tab that has it.
      const refuse = (next: AppForm, tab: Tab) =>
        inDialog || tab === open
          ? $.evolve({ form: next }).run(
              FormFocusInvalid.make({ ref: inDialog ? EditForm : SettingsForm })
            )
          : $.evolve({ form: next, fixing: true }).run(
              openTab($.props.id, tab)
            );

      if (form._tag === "Oidc") {
        const state = OidcForm.submit(inDialog ? oidcDialog(form) : form.state);

        const next = AppForm.Oidc(
          inDialog ? { ...form, edit: state } : { ...form, state }
        );

        const validated = OidcForm.validate(state);

        return Option.match(validated.value, {
          onNone: () =>
            refuse(
              next,
              tabToFix(open, {
                access: validated.fields.accessTeams._tag === "Invalid",
                advanced: oidcAdvancedInvalid(state),
              })
            ),
          onSome: (values) => {
            const payload = oidcChange(form.saved, values);

            if (Object.keys(payload).length === 0) {
              return $.evolve({ form: next }).run(
                StepDialog.make({ dialog: null })
              );
            }

            return $.evolve({ form: next, submitting: true, error: null }).run(
              UpdateOidcClient.make({
                params: { id: $.props.id },
                payload,
              }).pipe(
                Command.match({
                  onSuccess: () => AppDetailMessage.SucceededSaveApp(),
                  onFailure: (error) =>
                    AppDetailMessage.FailedSaveApp({
                      message: failureMessage(error),
                    }),
                })
              )
            );
          },
        });
      }

      if (form._tag === "Saml") {
        const state = SamlForm.submit(inDialog ? samlDialog(form) : form.state);

        const next = AppForm.Saml(
          inDialog ? { ...form, edit: state } : { ...form, state }
        );

        const validated = SamlForm.validate(state);

        return Option.match(validated.value, {
          onNone: () =>
            refuse(
              next,
              tabToFix(open, {
                access: validated.fields.accessTeams._tag === "Invalid",
                advanced: samlAdvancedInvalid(state),
              })
            ),
          onSome: (values) => {
            const payload = samlChange(form.saved, values);

            if (Object.keys(payload).length === 0) {
              return $.evolve({ form: next }).run(
                StepDialog.make({ dialog: null })
              );
            }

            return $.evolve({ form: next, submitting: true, error: null }).run(
              UpdateSamlApplication.make({
                params: { id: $.props.id },
                payload,
              }).pipe(
                Command.match({
                  onSuccess: () => AppDetailMessage.SucceededSaveApp(),
                  onFailure: (error) =>
                    AppDetailMessage.FailedSaveApp({
                      message: failureMessage(error),
                    }),
                })
              )
            );
          },
        });
      }

      return $.model;
    },
    SucceededSaveApp: ($) => {
      const saved = $.evolve({ submitting: false, form: afterSave }).send(
        ToastProvider,
        addToast("app-saved", "Changes saved")
      );

      return editing($.props)
        ? saved.run(StepDialog.make({ dialog: null }))
        : saved;
    },
    FailedSaveApp: ($, { message }) => {
      // The fields a refusal names are the dialog's: elsewhere, said above the tabs.
      if (!editing($.props)) {
        return $.evolve({
          submitting: false,
          error: message,
          form: withoutEdit,
        });
      }

      const field = refusedField(message);

      if (
        field !== null &&
        $.model.form._tag === "Oidc" &&
        (field === "name" || field === "redirectUri")
      ) {
        return $.evolve({
          submitting: false,
          form: editOidc(true, (s) =>
            OidcForm.reject(s, { [field]: [message] })
          ),
        }).run(FormFocusInvalid.make({ ref: EditForm }));
      }

      if (
        field !== null &&
        field !== "redirectUri" &&
        $.model.form._tag === "Saml"
      ) {
        return $.evolve({
          submitting: false,
          form: editSaml(true, (s) =>
            SamlForm.reject(s, { [field]: [message] })
          ),
        }).run(FormFocusInvalid.make({ ref: EditForm }));
      }

      return $.evolve({ submitting: false, error: message });
    },
    // Sign-in is turned on and off by its own switch, as it is now, whatever else is being edited.
    ToggledSignIn: ($, { enabled }) => {
      const onFailure = (error: Parameters<typeof failureMessage>[0]) =>
        AppDetailMessage.FailedAppAction({ message: failureMessage(error) });

      const command = isSaml($.model.form)
        ? UpdateSamlApplication.make({
            params: { id: $.props.id },
            payload: { enabled },
          }).pipe(
            Command.match({
              onSuccess: () =>
                AppDetailMessage.SucceededToggleSignIn({ enabled }),
              onFailure,
            })
          )
        : UpdateOidcClient.make({
            params: { id: $.props.id },
            payload: { enabled },
          }).pipe(
            Command.match({
              onSuccess: () =>
                AppDetailMessage.SucceededToggleSignIn({ enabled }),
              onFailure,
            })
          );

      return $.evolve({ error: null }).run(command);
    },
    SucceededToggleSignIn: ($, { enabled }) =>
      $.evolve({
        form: (form) =>
          AppForm.match(form, {
            Unknown: () => form,
            SamlLoading: () => form,
            Oidc: ({ saved, state, edit }) =>
              AppForm.Oidc({
                edit,
                saved: { ...saved, enabled },
                state: changeOidc(state, "enabled", enabled),
              }),
            Saml: ({ saved, state, edit }) =>
              AppForm.Saml({
                edit,
                saved: { ...saved, enabled },
                state: changeSaml(state, "enabled", enabled),
              }),
          }),
      }).send(
        ToastProvider,
        addToast(
          "app-sign-in",
          enabled ? "Sign-in turned on" : "Sign-in turned off"
        )
      ),
    ClickedRotateSecret: ($) => $.evolve({ confirming: "rotate" }),
    ClickedDelete: ($) => $.evolve({ confirming: "delete" }),
    RequestedCloseConfirmDialog: ($) => $.evolve({ confirming: "none" }),
    ConfirmedRotateSecret: ($) =>
      $.evolve({ confirming: "none", error: null }).run(
        RotateOidcClientSecret.make({ params: { id: $.props.id } }).pipe(
          Command.match({
            onSuccess: ({ clientSecret }) =>
              AppDetailMessage.SucceededRotateSecret({ secret: clientSecret }),
            onFailure: (error) =>
              AppDetailMessage.FailedAppAction({
                message: failureMessage(error),
              }),
          })
        )
      ),
    SucceededRotateSecret: ($, { secret }) =>
      $.emit(AppDetailEvents.ReceivedSecret({ secret })).send(
        ToastProvider,
        addToast(
          "app-secret",
          "New client secret created. Update it in the app."
        )
      ),
    ConfirmedDelete: ($) => {
      const onSuccess = () => AppDetailMessage.SucceededDeleteApp();

      const onFailure = (error: Parameters<typeof failureMessage>[0]) =>
        AppDetailMessage.FailedAppAction({ message: failureMessage(error) });

      return $.evolve({ confirming: "none", error: null }).run(
        isSaml($.model.form)
          ? DeleteSamlApplication.make({ params: { id: $.props.id } }).pipe(
              Command.match({ onSuccess, onFailure })
            )
          : DeleteOidcClient.make({ params: { id: $.props.id } }).pipe(
              Command.match({ onSuccess, onFailure })
            )
      );
    },
    // In the removed app's place, so Back doesn't look for it.
    SucceededDeleteApp: ($) =>
      $.send(ToastProvider, addToast("app-deleted", "App removed")).run(
        AppNavigation.AdminSection.replace({
          params: { section: "sso-applications" },
        }).pipe(Command.asNoop)
      ),
    FailedAppAction: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) =>
    AsyncResult.match(keepLoaded(h.queries.state), {
      onInitial: () => LoadingRows(h, 4),
      onFailure: () =>
        AppFailed(h, { key: "failed", props: { what: "this app" } }),
      onSuccess: ({ value: state }) => {
        const found = findApp(state, h.props.id);

        if (found === null) {
          return h.div.class("group").children(
            EmptyState(h, {
              icon: Shield,
              title: "This app wasn't found",
              detail: "It may have been removed.",
              action: h.a
                .class("btn btn-quiet btn-sm")
                .attr(
                  "href",
                  AppRoute.AdminSection.href({
                    params: { section: "sso-applications" },
                  })
                )
                .children("All apps"),
            })
          );
        }

        const { form } = model;

        if (form._tag !== "Oidc" && form._tag !== "Saml") {
          return LoadingRows(h, 4);
        }

        return DetailView(
          h,
          {
            ...model,
            oidc: form._tag === "Oidc" ? form : null,
            saml: form._tag === "Saml" ? form : null,
            tab: tabOf(h.props.tab),
            editing: editing(h.props),
          },
          state,
          found,
          h.props.admin
        );
      },
    }),
});

type DetailModel = {
  readonly tab: Tab;
  readonly oidc: OidcApp | null;
  readonly saml: SamlApp | null;
  readonly editing: boolean;
  readonly confirming: "none" | "rotate" | "delete";
  readonly submitting: boolean;
  readonly error: string | null;
};

function DetailView(
  h: Html.H<Message>,
  model: DetailModel,
  state: AdminState,
  found: Found,
  admin: boolean
) {
  const managed = found.app.managedBy === "deployment";
  const { app } = found;
  const { enabled } = app;
  const busy = model.submitting;

  const toggling =
    h.isRunning(UpdateOidcClient) || h.isRunning(UpdateSamlApplication);

  const dirty =
    (model.oidc !== null && oidcDirty(model.oidc.saved, model.oidc.state)) ||
    (model.saml !== null && samlDirty(model.saml.saved, model.saml.state));

  const saveBar = () =>
    !managed &&
    h.footer.class("save-bar").children(
      h.small
        .class("help")
        .children(dirty ? "You have unsaved changes." : "Nothing to save yet."),
      dirty &&
        h.button
          .class("btn btn-quiet")
          .attr("type", "button")
          .on("click", AppDetailMessage.ClickedDiscard())
          .children("Discard"),
      Button(h, {
        props: {
          type: "submit",
          disabled: !dirty || busy,
          focusableWhenDisabled: true,
        },
      })
        .class("btn btn-primary")
        .children(busy ? "Saving…" : "Save changes")
    );

  const settingsForm = (body: View.Content<Message, HostShared>) =>
    h.form
      .ref(SettingsForm)
      .attrs({ novalidate: "", "aria-label": "App settings" })
      .on("submit", AppDetailMessage.SubmittedSettings())
      .children(h.section.class("group card-pad").children(body), saveBar());

  const signInFacts =
    found.protocol === "oidc"
      ? [
          { label: "Name", value: app.name },
          {
            label: "Redirect URL",
            value: found.app.redirectUris[0] ?? "—",
            mono: true,
          },
        ]
      : [
          { label: "Name", value: app.name },
          { label: "App's entity ID", value: found.app.entityId, mono: true },
          { label: "App's ACS URL", value: found.app.acsUrl, mono: true },
        ];

  const test =
    found.protocol === "oidc"
      ? testSignIn({ appUrls: found.app.redirectUris })
      : testSignIn({
          appUrls: [found.app.acsUrl],
          launchUrl:
            found.app.launchUrl ??
            samlLaunchUrl(state.samlProvider.entityId, app.id),
          allowIdpInitiated: found.app.allowIdpInitiated,
        });

  const overview = h.div.class("form-stack").children(
    found.protocol === "oidc"
      ? OidcProviderDetails(h, {
          provider: state.oidcProvider,
          clientId: app.id,
          clientType: found.app.clientType,
          footer:
            found.app.clientType === "confidential" && !managed
              ? h.div
                  .class("provider-downloads")
                  .children(
                    h.button
                      .class("btn btn-quiet btn-sm")
                      .attr("type", "button")
                      .disabled(h.isRunning(RotateOidcClientSecret))
                      .on("click", AppDetailMessage.ClickedRotateSecret())
                      .children(Icon(h, RotateCw), "New client secret"),
                    h.small("For when the old one was lost or leaked.")
                  )
              : undefined,
        })
      : SamlProviderDetails(
          h,
          state.samlProvider,
          found.app.allowIdpInitiated
            ? (found.app.launchUrl ??
                samlLaunchUrl(state.samlProvider.entityId, app.id))
            : null
        ),
    h.section
      .class("group")
      .attr("aria-label", "Sign-in")
      .children(
        h.header
          .class("card-head")
          .children(
            h.div
              .class("grow")
              .children(
                h.b("Sign-in"),
                h.small(
                  "The app's name and where it receives people after sign-in."
                )
              ),
            !managed &&
              h.button
                .class("btn btn-quiet btn-sm")
                .attr("type", "button")
                .on("click", AppDetailMessage.ClickedEdit())
                .children("Edit")
          ),
        Facts(h, signInFacts),
        h.div
          .class("card-pad")
          .children(
            enabled
              ? TestSignIn(h, test, app.name)
              : h.small
                  .class("help")
                  .children("Turn sign-in on above to test it.")
          )
      ),
    !managed &&
      h.div
        .class("dashed danger-zone")
        .children(
          h.p.children(
            h.b("Remove this app"),
            `People can no longer sign in to ${app.name} with this workspace. Their sessions in it end now.`
          ),
          h.button
            .class("btn btn-danger btn-sm")
            .attr("type", "button")
            .on("click", AppDetailMessage.ClickedDelete())
            .children(Icon(h, Trash2), "Remove app")
        )
  );

  const access =
    found.protocol === "oidc" && model.oidc !== null
      ? OidcAccessFields(h, {
          state: model.oidc.state,
          edits: oidcEdits,
          teams: state.teams,
          scopes: state.availableScopes,
          admin,
          readOnly: managed,
        })
      : model.saml === null
        ? null
        : SamlAccessFields(h, {
            state: model.saml.state,
            edits: samlEdits,
            teams: state.teams,
            readOnly: managed,
          });

  const advanced =
    found.protocol === "oidc" && model.oidc !== null
      ? OidcAdvancedFields(h, {
          state: model.oidc.state,
          edits: oidcEdits,
          creating: false,
          admin,
          disabled: managed || busy,
        })
      : model.saml === null
        ? null
        : SamlAdvancedFields(h, model.saml.state, samlEdits, managed || busy);

  return h.div.class("apps-page detail").children(
    h.a
      .class("sections-back-link")
      .attrs({
        "aria-label": "Back to Apps",
        href: AppRoute.AdminSection.href({
          params: { section: "sso-applications" },
        }),
      })
      .children(Icon(h, ChevronLeft), "Apps"),
    h.header.class("detail-head").children(
      h.span
        .class("app-mark")
        .children(Icon(h, found.protocol === "oidc" ? Shield : FileKey2)),
      h.div
        .class("grow")
        .children(
          h.h1(app.name),
          h.div
            .class("chips")
            .children(
              Chip(h, found.protocol === "oidc" ? "OIDC" : "SAML", "blue"),
              managed && Chip(h, "Managed by deployment", "quiet")
            )
        ),
      Switch(h, {
        props: {
          checked: enabled,
          disabled:
            managed || toggling || (!enabled && app.accessTeams.length === 0),
        },
        onToggle: ({ checked }) =>
          AppDetailMessage.ToggledSignIn({ enabled: checked }),
        view: (parts) =>
          h.label
            .class("sign-in-switch")
            .attr(
              "title",
              !enabled && app.accessTeams.length === 0
                ? "Choose who may sign in before turning on sign-in"
                : undefined
            )
            .children(
              h.span(enabled ? "Sign-in on" : "Sign-in off"),
              parts
                .root(
                  h.button
                    .class("switch")
                    .attr("aria-label", "Allow sign-in to this app")
                )
                .children(parts.thumb(h.span.class("thumb")))
            ),
      })
    ),
    managed &&
      Banner(h, {
        title: "Declared in the deployment",
        detail:
          "This app is declared in alchemy.run.ts and is read-only here. Change it there and deploy again.",
      }),
    model.error !== null &&
      ActionFailed(h, { title: "That didn't work", message: model.error }),
    Tabs(h, {
      key: "tabs",
      props: { value: model.tab, tabs: tabs.map(({ value }) => ({ value })) },
      onEmit: {
        Selected: ({ value }) =>
          AppDetailMessage.SelectedTab({ value: String(value) }),
      },
      view: (t) =>
        t.root(h.div.class("app-tabs")).children(
          t.list(h.div.class("tab-list")).children(
            tabs.map((tab) =>
              t
                .tab({
                  element: h.button.key(tab.value).class("tab"),
                  value: tab.value,
                })
                .children(tab.label)
            )
          ),
          t
            .panel({ element: h.div.class("tab-panel"), value: "overview" })
            ?.children(overview),
          t
            .panel({ element: h.div.class("tab-panel"), value: "access" })
            ?.children(
              settingsForm(
                h.div
                  .class("form-stack")
                  .children(
                    h.p
                      .class("help")
                      .children(
                        "Who may sign in to the app, and what it learns about their teams."
                      ),
                    access
                  )
              )
            ),
          t
            .panel({ element: h.div.class("tab-panel"), value: "provisioning" })
            ?.children(
              AppProvisioning(h, {
                key: `provisioning-${app.id}`,
                props: {
                  kind:
                    found.protocol === "oidc"
                      ? "oidc-clients"
                      : "saml-applications",
                  id: app.id,
                  managed,
                  signInEnabled: enabled,
                },
              })
            ),
          t
            .panel({ element: h.div.class("tab-panel"), value: "advanced" })
            ?.children(
              settingsForm(
                h.div
                  .class("form-stack")
                  .children(
                    h.p
                      .class("help")
                      .children(
                        "Only if the app's instructions mention these."
                      ),
                    advanced
                  )
              )
            )
        ),
    }),
    FormDialog(h, {
      key: "edit",
      open: model.editing,
      title: "Edit sign-in",
      detail:
        found.protocol === "oidc"
          ? "The app's name and where it receives people after sign-in."
          : "The app's name and its SAML addresses.",
      submit: busy ? "Saving…" : "Save changes",
      busy,
      formRef: EditForm,
      error: model.error,
      onSubmit: AppDetailMessage.SubmittedSettings(),
      onCancel: AppDetailMessage.RequestedCloseEditDialog(),
      fields:
        model.oidc === null
          ? model.saml === null
            ? h.div()
            : SamlConnectionFields(h, samlDialog(model.saml), samlEdits, busy)
          : h.div
              .class("form-stack")
              .children(
                OidcNameField(h, oidcDialog(model.oidc), oidcEdits, busy),
                OidcRedirectField(h, oidcDialog(model.oidc), oidcEdits, busy)
              ),
    }),
    ConfirmDialog(h, {
      key: "rotate",
      open: model.confirming === "rotate",
      title: "Create a new client secret?",
      detail: `The old secret stops working at once, so ${app.name} can't sign people in until it has the new one.`,
      confirm: "Create new secret",
      danger: true,
      onConfirm: AppDetailMessage.ConfirmedRotateSecret(),
      onCancel: AppDetailMessage.RequestedCloseConfirmDialog(),
    }),
    ConfirmDialog(h, {
      key: "delete",
      open: model.confirming === "delete",
      title: `Remove ${app.name}?`,
      detail:
        "People can no longer sign in to it with this workspace, and their sessions in it end. This can't be undone.",
      confirm: "Remove app",
      danger: true,
      onConfirm: AppDetailMessage.ConfirmedDelete(),
      onCancel: AppDetailMessage.RequestedCloseConfirmDialog(),
    })
  );
}
