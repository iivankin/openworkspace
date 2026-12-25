import { CoreApi, SessionUser } from "@open-workspace/core/shared/api";
import { Function, Layer, Option, Schema } from "effect";
import type { Types } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  Command,
  Component,
  Router,
  UiHttpApi,
  UiSchema,
  Validation,
} from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, FormFocusInvalid, Switch, ToastProvider } from "effect/ui/kit";
import {
  ChevronLeft,
  KeyRound,
  Link2Off,
  Monitor,
  ShieldCheck,
  Smartphone,
  Trash2,
  UsersRound,
} from "lucide";

import type { AppPassword } from "../../../shared/api/groups/account.ts";
import type {
  AdminPermission,
  AdminSession,
  AdminState,
  AdminTeam,
  AdminUser,
  UserChange,
} from "../../../shared/api/groups/admin-people.ts";
import { avatarPath } from "../../../shared/avatar.ts";
import { userTargetRefusalReason } from "../../../shared/workspace.ts";
import { Avatar } from "../../components/avatar.ts";
import { Icon } from "../../components/icon.ts";
import { clientModules } from "../../modules/registry.ts";
import { AppRoute } from "../../routes.ts";
import { CoreClient } from "../../services/core-client.ts";
import { ActionFailed } from "../../ui/action-failed.ts";
import {
  Banner,
  Chip,
  EmptyState,
  Facts,
  Group,
  LoadFailed,
  LoadingRows,
  PageHeader,
  Row,
} from "../../ui/blocks.ts";
import { ConfirmDialog } from "../../ui/confirm-dialog.ts";
import { CopyButton } from "../../ui/copy-button.ts";
import { dialogOf, StepDialog } from "../../ui/dialog-route.ts";
import { FailedLoad } from "../../ui/failed-load.ts";
import { FormDialog } from "../../ui/form-dialog.ts";
import { RefetchQuery } from "../../ui/refetch-query.ts";
import { RefreshFailed } from "../../ui/refresh-failed.ts";
import { TextField } from "../../ui/text-field.ts";
import { addToast } from "../../ui/toast.ts";
import {
  AdminStateTag,
  GetAdminState,
  GetPersonAppPasswords,
  GetPersonSessions,
  PersonAppPasswordsTag,
  PersonSessionsTag,
} from "../admin-queries.ts";
import {
  AdminContext,
  failureMessage,
  formatDate,
  formatDateTime,
} from "../context.ts";
import { AccessLinkCard } from "./access-link-card.ts";

const PersonAppPasswordsFailed = FailedLoad(
  "admin/PersonAppPasswordsFailed",
  GetPersonAppPasswords
);

const PersonSessionsFailed = FailedLoad(
  "admin/PersonSessionsFailed",
  GetPersonSessions
);

/** PATCH /api/admin/users/:id */
export class UpdatePerson extends UiHttpApi.CommandService<UpdatePerson>()(
  "admin/UpdatePerson",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminPeople",
    endpoint: "updateUser",
    // Disabling someone ends their sessions and app passwords.
    invalidates: () => [
      AdminStateTag,
      PersonSessionsTag,
      PersonAppPasswordsTag,
    ],
  }
) {}

/** POST /api/admin/users/:id/access-link: a new invitation or recovery link; the old one stops working. */
export class CreateAccessLink extends UiHttpApi.CommandService<CreateAccessLink>()(
  "admin/CreateAccessLink",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminPeople",
    endpoint: "createAccessLink",
  }
) {}

/** DELETE /api/admin/users/:id: only once the account is disabled. */
export class DeletePerson extends UiHttpApi.CommandService<DeletePerson>()(
  "admin/DeletePerson",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminPeople",
    endpoint: "deleteUser",
    invalidates: () => [AdminStateTag],
  }
) {}

/** PATCH /api/admin/teams/person/:userId: only the teams this administrator changed. */
export class ChangePersonTeams extends UiHttpApi.CommandService<ChangePersonTeams>()(
  "admin/ChangePersonTeams",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminTeams",
    endpoint: "changePersonTeams",
    invalidates: () => [AdminStateTag],
  }
) {}

/** DELETE /api/admin/users/:userId/sessions/:sessionId */
export class SignOutPersonSession extends UiHttpApi.CommandService<SignOutPersonSession>()(
  "admin/SignOutPersonSession",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminPeople",
    endpoint: "revokeUserSession",
    invalidates: () => [PersonSessionsTag],
  }
) {}

/** DELETE /api/admin/users/:userId/app-passwords/:id */
export class RevokePersonAppPassword extends UiHttpApi.CommandService<RevokePersonAppPassword>()(
  "admin/RevokePersonAppPassword",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminPeople",
    endpoint: "revokeUserAppPassword",
    invalidates: () => [PersonAppPasswordsTag],
  }
) {}

/** Loads the directory again after its refresh failed. */
const RetryDirectory = RefetchQuery("admin/RetryDirectory", GetAdminState);

export const EditValidation = Validation.make({
  name: {
    required: "Enter their name",
    rules: [
      [
        (value: string) => value.trim().length >= 2,
        "Use at least 2 characters",
      ],
      Validation.Rule.maxLength(80, "Use at most 80 characters"),
    ],
  },
});

const Link = Schema.Struct({
  kind: Schema.Literals(["invitation", "recovery"]),
  url: Schema.String,
  expiresAt: Schema.String,
});

const Confirm = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal("RevokeInvitation") }),
  Schema.Struct({ _tag: Schema.Literal("Delete") }),
  Schema.Struct({
    _tag: Schema.Literal("SignOut"),
    sessionId: Schema.String,
    label: Schema.String,
  }),
  Schema.Struct({
    _tag: Schema.Literal("RevokeAppPassword"),
    id: Schema.String,
    name: Schema.String,
  }),
]);

/** Ids checked (true) or unchecked (false) here, over what is saved. */
const Checks = Schema.Record(Schema.String, Schema.Boolean);

/** `saved` with the checks made here. */
const withChecks = (saved: readonly string[], checks: typeof Checks.Type) => [
  ...saved.filter((id) => checks[id] !== false),
  ...Object.keys(checks).filter((id) => checks[id] && !saved.includes(id)),
];

export const PersonMessage = UiSchema.TaggedEnum({
  ClickedEdit: {},
  /** `?dialog=edit` opened or closed, or the person loaded under it: the form starts from them. */
  OpenedEditDialog: {},
  RequestedCloseEditDialog: {},
  UpdatedName: { value: Schema.String },
  BlurredName: {},
  ToggledAccountAccess: { active: Schema.Boolean },
  SubmittedEditForm: {},
  SucceededUpdatePerson: { toast: Schema.String, clearLink: Schema.Boolean },
  SucceededSavePermissions: { toast: Schema.String },
  FailedUpdatePerson: { message: Schema.String },
  ClickedCreateAccessLink: {},
  ClickedEnableAccount: {},
  SucceededCreateAccessLink: { link: Link },
  FailedCreateAccessLink: { message: Schema.String },
  ClickedRevokeInvitation: {},
  ClickedDelete: {},
  ClickedSignOut: { sessionId: Schema.String, label: Schema.String },
  ClickedRevokeAppPassword: { id: Schema.String, name: Schema.String },
  SucceededRevokeAppPassword: { name: Schema.String },
  RequestedCloseConfirmDialog: {},
  ClickedConfirm: {},
  SucceededDeletePerson: {},
  FailedDeletePerson: { message: Schema.String },
  ToggledTeam: { teamId: Schema.String, checked: Schema.Boolean },
  ClickedSaveTeams: {},
  SucceededChangePersonTeams: {},
  FailedChangePersonTeams: { message: Schema.String },
  ToggledAdministrator: { checked: Schema.Boolean },
  ToggledPermission: { permission: Schema.String, checked: Schema.Boolean },
  ClickedSavePermissions: {},
  SucceededSignOutSession: { current: Schema.Boolean },
  ClickedRetryDirectory: {},
  FailedSignOutSession: { message: Schema.String },
});

type Msg = typeof PersonMessage.Type;

const PersonModel = Schema.Struct({
  /** The person the edit form was filled from (null until it opens). */
  formFor: Schema.NullOr(Schema.String),
  form: EditValidation.State,
  /** The account switch in the edit dialog. */
  active: Schema.Boolean,
  saving: Schema.Boolean,
  editError: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  link: Schema.NullOr(Link),
  confirming: Schema.NullOr(Confirm),
  /*
   * Only the changes made here: the rest is as saved, so a team or a
   * permission someone else changes meanwhile is neither shown stale nor
   * undone by a save here.
   */
  /** Teams checked or unchecked here and not saved yet. */
  teamChecks: Checks,
  savingTeams: Schema.Boolean,
  /** The role picked here (null: as saved) and permissions checked here, not saved yet. */
  powerChecks: Schema.Struct({
    role: Schema.NullOr(Schema.Literals(["admin", "member"])),
    permissions: Checks,
  }),
});

type Model = typeof PersonModel.Type;

const EditForm = Html.ref("EditPersonForm", "form");

function personOf(
  state: AsyncResult.AsyncResult<AdminState, unknown>,
  id: string
) {
  // A failed refresh keeps the directory it had.
  return Option.getOrUndefined(AsyncResult.value(state))?.users.find(
    (user) => user.id === id
  );
}

/** The teams one can be put on (Everyone needs nobody), by name, and those this person is on. */
function listedTeams(teams: readonly AdminTeam[]) {
  return teams
    .filter((team) => !team.everyone)
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

const savedTeams = (teams: readonly AdminTeam[], userId: string) =>
  listedTeams(teams)
    .filter((team) => team.members.some((member) => member.userId === userId))
    .map((team) => team.id);

/** The teams shown checked: as saved, with the checks made here (of teams that still exist). */
const pickedTeams = (
  teams: readonly AdminTeam[],
  saved: readonly string[],
  checks: typeof Checks.Type
) => {
  const listed = new Set(listedTeams(teams).map((team) => team.id));

  return withChecks(saved, checks).filter((id) => listed.has(id));
};

const noPowerChecks = { role: null, permissions: {} };

/** The role and permissions shown: as saved, with the changes made here. */
const powersOf = (
  person: AdminUser,
  checks: typeof PersonModel.Type.powerChecks
) => ({
  role: checks.role ?? person.role,
  permissions: withChecks(person.permissions, checks.permissions),
});

const powersChanged = (
  person: AdminUser,
  powers: ReturnType<typeof powersOf>
) =>
  powers.role !== person.role ||
  (powers.role === "member" &&
    !sameSet(powers.permissions, person.permissions));

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value) => b.includes(value));

/**
 * Administration → a person: who they are (read first, Edit to change),
 * their sign-in (access links, disabling, deleting), teams, what they may
 * manage, where they're signed in, and modules' panels.
 */
export const PersonPageNoDeps = Html.component({
  name: "PersonPage",
  props: Schema.Struct({
    personId: Schema.String,
    user: SessionUser,
    context: AdminContext,
  }),
  model: PersonModel,
  message: PersonMessage,
  queries: {
    state: {
      query: GetAdminState,
      args: () => ({}),
      onChange: () => PersonMessage.OpenedEditDialog(),
    },
    sessions: {
      query: GetPersonSessions,
      args: ({ props }) => ({ params: { userId: props.personId } }),
    },
    appPasswords: {
      query: GetPersonAppPasswords,
      args: ({ props }) => ({ params: { userId: props.personId } }),
    },
  },
  restore: (model) => ({
    ...model,
    saving: false,
    savingTeams: false,
    confirming: null,
    link: null,
  }),
}).make({
  init: () => ({
    formFor: null,
    form: EditValidation.init({ name: "" }),
    active: true,
    saving: false,
    editError: null,
    error: null,
    link: null,
    confirming: null,
    teamChecks: {},
    savingTeams: false,
    powerChecks: noPowerChecks,
  }),
  onPropsChange: (props, previous) =>
    editing(props) === editing(previous)
      ? undefined
      : PersonMessage.OpenedEditDialog(),
  update: {
    ClickedEdit: ($) => $.run(StepDialog.make({ dialog: "edit" })),
    OpenedEditDialog: ($) => {
      const person = personOf($.queries.state, $.props.personId);

      // Filled once per opening: a refresh doesn't undo what is typed.
      if (!person || !editing($.props)) return $.evolve({ formFor: null });

      if ($.model.formFor === person.id) return $.model;

      return $.evolve({
        formFor: person.id,
        editError: null,
        form: EditValidation.init({ name: person.name }),
        active: person.status !== "disabled",
      });
    },
    RequestedCloseEditDialog: ($) =>
      $.model.saving ? $.model : $.run(StepDialog.make({ dialog: null })),
    UpdatedName: ($, { value }) =>
      $.evolve({
        form: (form) => EditValidation.change(form, "name", value),
        editError: null,
      }),
    BlurredName: ($) =>
      $.evolve({ form: (form) => EditValidation.blur(form, "name") }),
    ToggledAccountAccess: ($, { active }) => $.evolve({ active }),
    SubmittedEditForm: ($) => {
      const person = personOf($.queries.state, $.props.personId);

      if ($.model.saving || !person) return $.model;
      const form = EditValidation.submit($.model.form);
      const values = EditValidation.validate(form).value;

      if (Option.isNone(values)) {
        return $.evolve({ form }).run(FormFocusInvalid.make({ ref: EditForm }));
      }

      const name = values.value.name.trim();

      // Only what this administrator changed, so another's change meanwhile stays.
      const status =
        person.status === "invited" ||
        $.model.active === (person.status === "active")
          ? undefined
          : $.model.active
            ? ("active" as const)
            : ("disabled" as const);

      const payload: Types.Mutable<UserChange> = {};

      if (name !== person.name) payload.name = name;

      if (status !== undefined) payload.status = status;

      if (Object.keys(payload).length === 0) {
        return $.evolve({ form }).run(StepDialog.make({ dialog: null }));
      }

      return $.evolve({ form, saving: true }).run(
        UpdatePerson.make({ params: { id: person.id }, payload }).pipe(
          Command.match({
            onSuccess: () =>
              PersonMessage.SucceededUpdatePerson({
                toast:
                  status === "disabled"
                    ? "Account disabled"
                    : status === "active"
                      ? "Account enabled"
                      : "Changes saved",
                clearLink: status === "disabled",
              }),
            onFailure: (error) =>
              PersonMessage.FailedUpdatePerson({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    SucceededUpdatePerson: ($, { toast, clearLink }) => {
      // Permissions changed and not saved yet stay: this saved something else.
      const saved = $.evolve({
        saving: false,
        confirming: null,
        link: (link) => (clearLink ? null : link),
      }).send(ToastProvider, addToast(`person-${toast}`, toast));

      return editing($.props)
        ? saved.run(StepDialog.make({ dialog: null }))
        : saved;
    },
    SucceededSavePermissions: ($, { toast }) =>
      $.evolve({ saving: false, powerChecks: noPowerChecks, link: null }).send(
        ToastProvider,
        addToast(`person-${toast}`, toast)
      ),
    FailedUpdatePerson: ($, { message }) =>
      editing($.props)
        ? $.evolve({ saving: false, editError: message })
        : $.evolve({ saving: false, error: message, confirming: null }),
    ClickedCreateAccessLink: ($) =>
      $.evolve({ error: null }).run(
        CreateAccessLink.make({ params: { id: $.props.personId } }).pipe(
          Command.match({
            onSuccess: ({ accessLink }) =>
              PersonMessage.SucceededCreateAccessLink({ link: accessLink }),
            onFailure: (error) =>
              PersonMessage.FailedCreateAccessLink({
                message: failureMessage(error),
              }),
          })
        )
      ),
    ClickedEnableAccount: ($) =>
      $.model.saving
        ? $.model
        : $.evolve({ saving: true, error: null }).run(
            UpdatePerson.make({
              params: { id: $.props.personId },
              payload: { status: "active" },
            }).pipe(
              Command.match({
                onSuccess: () =>
                  PersonMessage.SucceededUpdatePerson({
                    toast:
                      "Account enabled. If they have no passkey, create a link below.",
                    clearLink: false,
                  }),
                onFailure: (error) =>
                  PersonMessage.FailedUpdatePerson({
                    message: failureMessage(error),
                  }),
              })
            )
          ),
    SucceededCreateAccessLink: ($, { link }) => $.evolve({ link }),
    FailedCreateAccessLink: ($, { message }) => $.evolve({ error: message }),
    ClickedRevokeInvitation: ($) =>
      $.evolve({ confirming: { _tag: "RevokeInvitation" } }),
    ClickedDelete: ($) => $.evolve({ confirming: { _tag: "Delete" } }),
    ClickedSignOut: ($, { sessionId, label }) =>
      $.evolve({ confirming: { _tag: "SignOut", sessionId, label } }),
    ClickedRevokeAppPassword: ($, { id, name }) =>
      $.evolve({ confirming: { _tag: "RevokeAppPassword", id, name } }),
    SucceededRevokeAppPassword: ($, { name }) =>
      $.send(
        ToastProvider,
        addToast("app-password-revoked", `${name} signed out`)
      ),
    RequestedCloseConfirmDialog: ($) => $.evolve({ confirming: null }),
    ClickedConfirm: ($) => {
      const { confirming } = $.model;
      const id = $.props.personId;

      if (confirming === null || $.model.saving) return $.model;

      switch (confirming._tag) {
        case "RevokeInvitation": {
          return $.evolve({ saving: true, error: null }).run(
            UpdatePerson.make({
              params: { id },
              payload: { status: "disabled" },
            }).pipe(
              Command.match({
                onSuccess: () =>
                  PersonMessage.SucceededUpdatePerson({
                    toast: "Invitation revoked",
                    clearLink: true,
                  }),
                onFailure: (error) =>
                  PersonMessage.FailedUpdatePerson({
                    message: failureMessage(error),
                  }),
              })
            )
          );
        }

        case "Delete": {
          return $.evolve({ saving: true, error: null }).run(
            DeletePerson.make({ params: { id } }).pipe(
              Command.match({
                onSuccess: () => PersonMessage.SucceededDeletePerson(),
                onFailure: (error) =>
                  PersonMessage.FailedDeletePerson({
                    message: failureMessage(error),
                  }),
              })
            )
          );
        }

        case "SignOut": {
          return $.evolve({ confirming: null, error: null }).run(
            SignOutPersonSession.make({
              params: { userId: id, sessionId: confirming.sessionId },
            }).pipe(
              Command.match({
                onSuccess: ({ current }) =>
                  PersonMessage.SucceededSignOutSession({ current }),
                onFailure: (error) =>
                  PersonMessage.FailedSignOutSession({
                    message: failureMessage(error),
                  }),
              })
            )
          );
        }

        case "RevokeAppPassword": {
          const { name } = confirming;

          return $.evolve({ confirming: null, error: null }).run(
            RevokePersonAppPassword.make({
              params: { userId: id, id: confirming.id },
            }).pipe(
              Command.match({
                onSuccess: () =>
                  PersonMessage.SucceededRevokeAppPassword({ name }),
                onFailure: (error) =>
                  PersonMessage.FailedSignOutSession({
                    message: failureMessage(error),
                  }),
              })
            )
          );
        }

        default: {
          return Function.absurd<never>(confirming);
        }
      }
    },
    SucceededDeletePerson: ($) =>
      $.evolve({ saving: false, confirming: null })
        .send(ToastProvider, addToast("person-deleted", "Person deleted"))
        .run(
          Router.replace(
            AppRoute,
            AppRoute.AdminSection({ params: { section: "people" } })
          ).pipe(Command.asNoop)
        ),
    FailedDeletePerson: ($, { message }) =>
      $.evolve({ saving: false, confirming: null, error: message }),
    ToggledTeam: ($, { teamId, checked }) =>
      $.evolve({ teamChecks: (checks) => ({ ...checks, [teamId]: checked }) }),
    ClickedSaveTeams: ($) => {
      const state = Option.getOrUndefined(AsyncResult.value($.queries.state));

      if (state === undefined || $.model.savingTeams) return $.model;

      const before = savedTeams(state.teams, $.props.personId);
      const draft = pickedTeams(state.teams, before, $.model.teamChecks);

      if (sameSet(draft, before)) return $.model;

      return $.evolve({ savingTeams: true, error: null }).run(
        // The checks stay until the list has them, so they don't flicker back.
        Command.afterRefetch(
          ChangePersonTeams.make({
            params: { userId: $.props.personId },
            payload: {
              add: draft.filter((id) => !before.includes(id)),
              remove: before.filter((id) => !draft.includes(id)),
            },
          }).pipe(
            Command.match({
              onSuccess: () => PersonMessage.SucceededChangePersonTeams(),
              onFailure: (error) =>
                PersonMessage.FailedChangePersonTeams({
                  message: failureMessage(error),
                }),
            })
          ),
          "5 seconds"
        )
      );
    },
    SucceededChangePersonTeams: ($) =>
      $.evolve({ savingTeams: false, teamChecks: {} }).send(
        ToastProvider,
        addToast("teams-updated", "Teams updated")
      ),
    FailedChangePersonTeams: ($, { message }) =>
      $.evolve({ savingTeams: false, error: message }),
    ToggledAdministrator: ($, { checked }) =>
      $.evolve({
        powerChecks: (checks) => ({
          ...checks,
          role: checked ? "admin" : "member",
        }),
      }),
    ToggledPermission: ($, { permission, checked }) =>
      $.evolve({
        powerChecks: (checks) => ({
          ...checks,
          permissions: { ...checks.permissions, [permission]: checked },
        }),
      }),
    ClickedSavePermissions: ($) => {
      const person = personOf($.queries.state, $.props.personId);

      if (!person || $.model.saving) return $.model;

      const draft = powersOf(person, $.model.powerChecks);

      if (!powersChanged(person, draft)) return $.model;

      // Promotion clears individual grants: administrators hold everything.
      const payload: Types.Mutable<UserChange> = {};

      if (draft.role === "admin") {
        payload.role = "admin";
        payload.permissions = [];
      } else {
        if (draft.role !== person.role) payload.role = draft.role;

        if (!sameSet(draft.permissions, person.permissions)) {
          payload.permissions = draft.permissions;
        }
      }

      const toast =
        person.status === "invited"
          ? "Permissions updated. Create a new invitation link."
          : $.model.link === null
            ? "Permissions updated"
            : "Permissions updated. Create a new recovery link if needed.";

      return $.evolve({ saving: true, error: null }).run(
        UpdatePerson.make({ params: { id: person.id }, payload }).pipe(
          Command.match({
            onSuccess: () => PersonMessage.SucceededSavePermissions({ toast }),
            onFailure: (error) =>
              PersonMessage.FailedUpdatePerson({
                message: failureMessage(error),
              }),
          })
        )
      );
    },
    // Signing out this browser's own session ends it: the shell shows sign-in.
    SucceededSignOutSession: ($, { current }) =>
      current
        ? $.model
        : $.send(ToastProvider, addToast("session-signed-out", "Signed out")),
    FailedSignOutSession: ($, { message }) => $.evolve({ error: message }),
    ClickedRetryDirectory: ($) => $.run(RetryDirectory.make({})),
  },
  view: (h, model) =>
    AsyncResult.match(h.queries.state, {
      onInitial: () =>
        h.div.class("section-body").children(backLink(h), LoadingRows(h, 4)),
      onFailure: (failure) => {
        // A refresh that failed keeps the person on screen, and what's being edited.
        const stale = Option.getOrUndefined(AsyncResult.value(failure));

        const person = stale?.users.find(
          (user) => user.id === h.props.personId
        );

        if (stale !== undefined && person !== undefined) {
          return personView(
            h,
            model,
            stale,
            person,
            h.props,
            h.queries.sessions,
            h.queries.appPasswords,
            RefreshFailed(h, {
              message: "Couldn’t refresh the directory.",
              busy: h.isRunning(RetryDirectory),
              onRetry: PersonMessage.ClickedRetryDirectory(),
            })
          );
        }

        return h.div.class("section-body").children(
          backLink(h),
          LoadFailed(
            h,
            "this person",
            Option.match(AsyncResult.error(failure), {
              onNone: () => undefined,
              onSome: failureMessage,
            }),
            PersonMessage.ClickedRetryDirectory()
          )
        );
      },
      onSuccess: ({ value: state }) => {
        const person = state.users.find((user) => user.id === h.props.personId);

        if (!person) {
          return h.div.class("section-body").children(
            backLink(h),
            EmptyState(h, {
              title: "This person isn't here",
              detail:
                "They may have been deleted. Go back to People to find someone else.",
              action: h.a
                .class("btn btn-quiet")
                .attr(
                  "href",
                  AppRoute.AdminSection.href({ params: { section: "people" } })
                )
                .children("Back to list"),
            })
          );
        }

        return personView(
          h,
          model,
          state,
          person,
          h.props,
          h.queries.sessions,
          h.queries.appPasswords
        );
      },
    }),
});

const backLink = (h: Html.H<Msg>) =>
  h.a
    .class("back-to-list")
    .attr("href", AppRoute.AdminSection.href({ params: { section: "people" } }))
    .children(Icon(h, ChevronLeft), "Back to list");

const statusLabel = (person: AdminUser) =>
  person.status === "invited"
    ? "Invited, hasn't joined yet"
    : person.status === "disabled"
      ? "Disabled"
      : "Active";

type Props = {
  readonly personId: string;
  readonly user: SessionUser;
  readonly context: AdminContext;
};

type Sessions = AsyncResult.AsyncResult<
  { readonly sessions: readonly AdminSession[] },
  unknown
>;

type AppPasswordsResult = AsyncResult.AsyncResult<
  { readonly passwords: readonly AppPassword[] },
  unknown
>;

function personView(
  h: Html.H<Msg>,
  model: Model,
  state: AdminState,
  person: AdminUser,
  props: Props,
  sessions: Sessions,
  appPasswords: AppPasswordsResult,
  refreshFailed: ReturnType<typeof RefreshFailed<Msg>> | null = null
) {
  const actor = props.user;
  const refusal = userTargetRefusalReason(actor, person);
  const manageable = refusal === null;
  const self = actor.id === person.id;
  const busy = model.saving;
  const linkBusy = h.isRunning(CreateAccessLink);

  const photo =
    person.avatarId === null
      ? null
      : avatarPath(person.id, person.avatarId, 256);

  return h.div.class("section-body person").children(
    backLink(h),
    PageHeader(h, "Person"),
    refreshFailed,
    model.error !== null &&
      ActionFailed(h, { title: "That didn't work", message: model.error }),
    !manageable &&
      Banner(h, {
        title:
          refusal === "administrator"
            ? "Only an administrator can manage this person"
            : "You can only manage people whose permissions you also hold",
        detail: "You can see who they are, but not change their account.",
      }),
    h.section.class("card3").children(
      h.header.children(
        Avatar(h, { name: person.name, src: photo, size: "lg" }),
        h.div.class("grow").children(h.b(person.name), h.small(person.email)),
        manageable &&
          h.button
            .class("link")
            .attr("type", "button")
            .attr("aria-label", `Edit ${person.name}`)
            .on("click", PersonMessage.ClickedEdit())
            .children("Edit")
      ),
      Facts(h, [
        {
          label: "Address",
          value: person.email,
          trail: CopyButton(h, {
            key: "copy-email",
            props: { text: person.email, label: "Copy address" },
          }),
        },
        {
          label: "Role",
          value: person.role === "admin" ? "Administrator" : "Member",
          half: true,
        },
        { label: "Account", value: statusLabel(person), half: true },
        { label: "Added", value: formatDate(person.createdAt) },
      ])
    ),
    manageable && accessCard(h, model, person, busy, linkBusy),
    model.link !== null &&
      AccessLinkCard(h, {
        kind: model.link.kind,
        url: model.link.url,
        expiresAt: model.link.expiresAt,
        recipient: person.email,
      }),
    clientModules.flatMap((module) =>
      (module.person ?? []).map((panel) =>
        h.section
          .key(`${module.name}-${panel.id}`)
          .class("module-panel")
          .children(
            panel.view(h, { ...props.context, seed: null, personId: person.id })
          )
      )
    ),
    teamsCard(h, model, state, person, actor),
    permissionsCard(
      h,
      model,
      state.availablePermissions,
      person,
      manageable && actor.role === "admin" && !self,
      busy
    ),
    manageable && sessionsCard(h, sessions),
    manageable && appPasswordsCard(h, appPasswords),
    editDialog(h, model, editing(props), person, self),
    ConfirmDialog(h, {
      key: "confirm",
      open: model.confirming !== null,
      title:
        model.confirming?._tag === "RevokeInvitation"
          ? `Revoke the invitation for ${person.name}?`
          : model.confirming?._tag === "Delete"
            ? `Delete ${person.name} for good?`
            : model.confirming?._tag === "RevokeAppPassword"
              ? `Revoke the app password “${model.confirming.name}”?`
              : `Sign out ${model.confirming?._tag === "SignOut" ? model.confirming.label : "this session"}?`,
      detail:
        model.confirming?._tag === "RevokeInvitation"
          ? "This disables the account and the invitation link stops working."
          : model.confirming?._tag === "Delete"
            ? erasureCopy()
            : model.confirming?._tag === "RevokeAppPassword"
              ? `The app that uses it is signed out. ${person.name} needs a new app password to sign it in again.`
              : `${person.name} is signed out on that device and has to sign in again.`,
      confirm:
        model.confirming?._tag === "RevokeInvitation"
          ? "Revoke invitation"
          : model.confirming?._tag === "Delete"
            ? "Delete person"
            : model.confirming?._tag === "RevokeAppPassword"
              ? "Revoke"
              : "Sign out",
      danger: true,
      busy,
      onConfirm: PersonMessage.ClickedConfirm(),
      onCancel: PersonMessage.RequestedCloseConfirmDialog(),
    })
  );
}

/** What "Delete person" says goes with them: core's part, then each module's. */
function erasureCopy() {
  return [
    "Their passkeys and app sign-ins are deleted, with what the workspace's apps keep for them.",
    ...clientModules.flatMap((module) =>
      module.personErasure === undefined ? [] : [module.personErasure]
    ),
    "What's deleted can't be restored. Teams, team addresses and apps they set up stay.",
  ].join(" ");
}

function accessCard(
  h: Html.H<Msg>,
  model: Model,
  person: AdminUser,
  busy: boolean,
  linkBusy: boolean
) {
  const linkLabel =
    person.status === "invited"
      ? "New invitation link"
      : person.status === "disabled"
        ? "Enable account"
        : "Recovery link";

  return h.section
    .class("card3 access")
    .attr("aria-label", "Sign-in")
    .children(
      h.header.children(
        h.span.class("ic2").children(Icon(h, KeyRound)),
        h.div
          .class("grow")
          .children(
            h.b("Sign-in"),
            h.small(
              person.status === "invited"
                ? "They join with an invitation link. It stops working once there's a new one, or their permissions change."
                : person.status === "disabled"
                  ? "Disabled: they're signed out everywhere and can't sign in. Once enabled, their passkey works again, and you can create a recovery link."
                  : "They sign in with a passkey. Lost them all? A recovery link lets them save a new one, which replaces the old."
            )
          )
      ),
      h.div.class("access-actions").children(
        person.status === "disabled"
          ? h.button
              .class("btn btn-quiet btn-sm")
              .attr("type", "button")
              .disabled(busy)
              .on("click", PersonMessage.ClickedEnableAccount())
              .children(linkLabel)
          : Button(h, {
              props: {
                disabled: busy || linkBusy,
                focusableWhenDisabled: true,
              },
              onPress: PersonMessage.ClickedCreateAccessLink(),
            })
              .class("btn btn-quiet btn-sm")
              .children(linkBusy ? "Creating…" : linkLabel),
        person.status === "invited" &&
          h.button
            .class("btn btn-quiet btn-sm")
            .attr("type", "button")
            .disabled(busy)
            .on("click", PersonMessage.ClickedRevokeInvitation())
            .children(Icon(h, Link2Off), "Revoke invitation"),
        person.status === "disabled" &&
          h.button
            .class("btn btn-danger btn-sm")
            .attr("type", "button")
            .disabled(busy)
            .on("click", PersonMessage.ClickedDelete())
            .children(Icon(h, Trash2), "Delete person")
      )
    );
}

function teamsCard(
  h: Html.H<Msg>,
  model: Model,
  state: AdminState,
  person: AdminUser,
  actor: SessionUser
) {
  const editable =
    actor.role === "admin" || actor.permissions.includes("manage_teams");

  const listed = listedTeams(state.teams);
  const saved = savedTeams(state.teams, person.id);
  const picked = pickedTeams(state.teams, saved, model.teamChecks);
  const dirty = !sameSet(picked, saved);

  return h.section
    .class("card3")
    .attr("aria-label", "Teams")
    .children(
      h.header.children(
        h.span.class("ic2").children(Icon(h, UsersRound)),
        h.div
          .class("grow")
          .children(
            h.b("Teams"),
            h.small(
              `Teams give access to what they hold, such as mailboxes, and to single sign-on apps. ${
                person.status === "active"
                  ? "Everyone includes this person automatically."
                  : "Everyone includes active people only."
              }${editable ? "" : " Changing them takes the permission to manage teams."}`
            )
          )
      ),
      listed.length === 0
        ? h.p
            .class("card-empty")
            .children("No teams yet. Create one under Teams.")
        : h.div.class("checks").children(
            listed.map((team) =>
              h.label
                .key(team.id)
                .class("check-row")
                .children(
                  h.input
                    .attrs({ type: "checkbox" })
                    .checked(picked.includes(team.id))
                    .disabled(!editable)
                    .on("change", ({ checked }) =>
                      PersonMessage.ToggledTeam({ teamId: team.id, checked })
                    ),
                  h.span
                    .class("grow")
                    .children(h.b(team.name), h.small(`@${team.slug}`))
                )
            )
          ),
      editable &&
        listed.length > 0 &&
        h.footer.class("card-foot").children(
          Button(h, {
            props: {
              disabled: !dirty || model.savingTeams,
              focusableWhenDisabled: true,
            },
            onPress: PersonMessage.ClickedSaveTeams(),
          })
            .class("btn btn-primary btn-sm")
            .children(model.savingTeams ? "Saving…" : "Save teams")
        )
    );
}

function permissionsCard(
  h: Html.H<Msg>,
  model: Model,
  available: readonly AdminPermission[],
  person: AdminUser,
  editable: boolean,
  busy: boolean
) {
  const powers = powersOf(person, model.powerChecks);
  const dirty = powersChanged(person, powers);

  return h.section
    .class("card3")
    .attr("aria-label", "Permissions")
    .children(
      h.header.children(
        h.span.class("ic2").children(Icon(h, ShieldCheck)),
        h.div
          .class("grow")
          .children(
            h.b("Permissions"),
            h.small(
              powers.role === "admin"
                ? "Administrators manage everything in the workspace."
                : editable
                  ? "Members use the workspace's apps. Give them parts of the workspace to manage here."
                  : "What they may manage here. Only an administrator can change it."
            )
          )
      ),
      h.div.class("checks").children(
        Switch(h, {
          props: { checked: powers.role === "admin", disabled: !editable },
          onToggle: ({ checked }) =>
            PersonMessage.ToggledAdministrator({ checked }),
          view: (parts) =>
            h.div
              .class("check-row")
              .children(
                h.span
                  .class("grow")
                  .children(
                    h.b.id("administrator-label").children("Administrator"),
                    h.small(
                      "Workspace settings, sign-in, and everything below."
                    )
                  ),
                parts
                  .root(
                    h.button
                      .class("switch")
                      .attr("aria-labelledby", "administrator-label")
                  )
                  .children(parts.thumb(h.span.class("thumb")))
              ),
        }),
        powers.role === "member" &&
          available.map((permission) =>
            h.label
              .key(permission.id)
              .class("check-row")
              .children(
                h.input
                  .attrs({ type: "checkbox" })
                  .checked(powers.permissions.includes(permission.id))
                  .disabled(!editable)
                  .on("change", ({ checked }) =>
                    PersonMessage.ToggledPermission({
                      permission: permission.id,
                      checked,
                    })
                  ),
                h.span
                  .class("grow")
                  .children(
                    h.b(permission.label),
                    h.small(permission.description)
                  )
              )
          )
      ),
      editable &&
        h.footer.class("card-foot").children(
          h.button
            .class("btn btn-primary btn-sm")
            .attr("type", "button")
            .disabled(!dirty || busy)
            .on("click", PersonMessage.ClickedSavePermissions())
            .children("Save permissions")
        )
    );
}

function sessionDevice(userAgent: string | null) {
  const agent = userAgent ?? "";
  const mobile = /iPhone|Android|Mobile/u.test(agent);

  const browser = /Edg\//u.test(agent)
    ? "Edge"
    : /Chrome\//u.test(agent)
      ? "Chrome"
      : /Firefox\//u.test(agent)
        ? "Firefox"
        : /Safari\//u.test(agent)
          ? "Safari"
          : null;

  const system = /iPhone|iPad/u.test(agent)
    ? "iOS"
    : /Android/u.test(agent)
      ? "Android"
      : /Mac OS X/u.test(agent)
        ? "macOS"
        : /Windows/u.test(agent)
          ? "Windows"
          : /Linux/u.test(agent)
            ? "Linux"
            : null;

  const label =
    browser && system
      ? `${browser} on ${system}`
      : (browser ?? system ?? (agent ? "An app" : "Unknown device"));

  return { mobile, label };
}

function sessionsCard(
  h: Html.H<Msg>,
  sessions: AsyncResult.AsyncResult<
    { readonly sessions: readonly AdminSession[] },
    unknown
  >
) {
  return h.section
    .class("person-sessions")
    .attr("aria-label", "Signed in now")
    .children(
      h.h5("Signed in now"),
      AsyncResult.match(sessions, {
        onInitial: () => LoadingRows(h, 2),
        onFailure: () =>
          PersonSessionsFailed(h, {
            key: "failed",
            props: { what: "their sessions" },
          }),
        onSuccess: ({ value }) =>
          value.sessions.length === 0
            ? h.p
                .class("card-empty")
                .children("Not signed in anywhere right now.")
            : Group(h).children(
                value.sessions.map((session) => {
                  const device = sessionDevice(session.userAgent);

                  const where = [session.location, session.ipAddress]
                    .filter((part) => part !== null)
                    .join(", ");

                  return Row(h, {
                    key: session.id,
                    lead: h.span
                      .class("ic2")
                      .children(Icon(h, device.mobile ? Smartphone : Monitor)),
                    title: device.label,
                    detail: `${where ? `${where}. ` : ""}Signed in ${formatDateTime(session.createdAt)}`,
                    trail: h.div.class("row-trail").children(
                      session.isCurrent && Chip(h, "You're here", "ok"),
                      h.button
                        .class("link link-danger")
                        .attrs({
                          type: "button",
                          "aria-label": `Sign out ${device.label}`,
                        })
                        .on(
                          "click",
                          PersonMessage.ClickedSignOut({
                            sessionId: session.id,
                            label: device.label,
                          })
                        )
                        .children("Sign out")
                    ),
                  });
                })
              ),
      })
    );
}

/** The person's app passwords, when they have any: what each reaches, and revoking one. */
function appPasswordsCard(h: Html.H<Msg>, passwords: AppPasswordsResult) {
  return AsyncResult.match(passwords, {
    onInitial: () => null,
    onFailure: () =>
      h.section
        .class("person-sessions")
        .attr("aria-label", "App passwords")
        .children(
          h.h5("App passwords"),
          PersonAppPasswordsFailed(h, {
            key: "failed",
            props: { what: "their app passwords" },
          })
        ),
    onSuccess: ({ value }) =>
      value.passwords.length === 0
        ? null
        : h.section
            .class("person-sessions")
            .attr("aria-label", "App passwords")
            .children(
              h.h5("App passwords"),
              Group(h).children(
                value.passwords.map((password) =>
                  Row(h, {
                    key: password.id,
                    lead: h.span.class("ic2").children(Icon(h, KeyRound)),
                    title: password.name,
                    detail: [
                      password.resources
                        .map((resource) => resource.name)
                        .join(", "),
                      password.lastUsedAt === null
                        ? "Never used"
                        : `Last used ${formatDateTime(password.lastUsedAt)}`,
                    ]
                      .filter((part) => part !== "")
                      .join(". "),
                    trail: h.button
                      .class("link link-danger")
                      .attrs({
                        type: "button",
                        "aria-label": `Revoke ${password.name}`,
                      })
                      .on(
                        "click",
                        PersonMessage.ClickedRevokeAppPassword({
                          id: password.id,
                          name: password.name,
                        })
                      )
                      .children("Revoke"),
                  })
                )
              )
            ),
  });
}

/** Whether Edit is open: the URL's `?dialog=edit`. */
const editing = (props: { readonly context: AdminContext }) =>
  dialogOf(props.context.route) === "edit";

function editDialog(
  h: Html.H<Msg>,
  model: Model,
  open: boolean,
  person: AdminUser,
  self: boolean
) {
  const validated = EditValidation.validate(model.form);

  return FormDialog(h, {
    key: "edit",
    open,
    title: `Edit ${person.name}`,
    detail: person.email,
    submit: model.saving ? "Saving…" : "Save changes",
    busy: model.saving,
    error: model.editError,
    formRef: EditForm,
    onSubmit: PersonMessage.SubmittedEditForm(),
    onCancel: PersonMessage.RequestedCloseEditDialog(),
    fields: h.div.style({ display: "contents" }).children(
      TextField(h, {
        key: "edit-name",
        label: "Name",
        value: model.form.values.name,
        field: validated.fields.name,
        autocomplete: "off",
        onUpdate: (value) => PersonMessage.UpdatedName({ value }),
        onBlur: PersonMessage.BlurredName(),
      }),
      person.status !== "invited" &&
        Switch(h, {
          props: { checked: model.active, disabled: self },
          onToggle: ({ checked }) =>
            PersonMessage.ToggledAccountAccess({ active: checked }),
          view: (parts) =>
            h.div
              .class("f row2")
              .children(
                h.span.children(
                  h.b.id("account-access-label").children("Account access"),
                  h.small(
                    "Turning it off signs them out on every device and ends their apps' access."
                  )
                ),
                parts
                  .root(
                    h.button
                      .class("switch")
                      .attr("aria-labelledby", "account-access-label")
                  )
                  .children(parts.thumb(h.span.class("thumb")))
              ),
        })
    ),
  });
}

export const PersonPage = PersonPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetAdminState.layer,
      GetPersonSessions.layer,
      GetPersonAppPasswords.layer,
      UpdatePerson.layer,
      CreateAccessLink.layer,
      DeletePerson.layer,
      ChangePersonTeams.layer,
      SignOutPersonSession.layer,
      RevokePersonAppPassword.layer
    ).pipe(Layer.provide(CoreClient.layer), Layer.merge(StepDialog.layer))
  )
);
