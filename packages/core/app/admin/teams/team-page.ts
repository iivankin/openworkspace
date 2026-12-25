import { CoreApi, SessionUser } from "@open-workspace/core/shared/api";
import { Layer, Option, Predicate, Schema } from "effect";
import type { Types } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiHttpApi, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  Combobox,
  FormFocusInvalid,
  Switch,
  ToastProvider,
} from "effect/ui/kit";
import { ChevronLeft, Trash2, UserPlus } from "lucide";

import type {
  AdminState,
  AdminTeam,
  AdminTeamPermission,
  AdminUser,
} from "../../../shared/api/groups/admin-people.ts";
import type { TeamChange } from "../../../shared/api/groups/admin-teams.ts";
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
  LoadingRows,
  PageHeader,
} from "../../ui/blocks.ts";
import { ConfirmDialog } from "../../ui/confirm-dialog.ts";
import { dialogOf, StepDialog } from "../../ui/dialog-route.ts";
import { FailedLoad } from "../../ui/failed-load.ts";
import { FormDialog } from "../../ui/form-dialog.ts";
import { keepLoaded } from "../../ui/keep-loaded.ts";
import { addToast } from "../../ui/toast.ts";
import { AdminStateTag, GetAdminState } from "../admin-queries.ts";
import { AdminContext, failureMessage } from "../context.ts";
import { isHandleRefusal, teamFields, TeamValidation } from "./team-form.ts";
import { memberCount } from "./teams-section.ts";

const TeamFailed = FailedLoad("admin/TeamFailed", GetAdminState);

/** PATCH /api/admin/teams/:id: only what this administrator changed, so another's change meanwhile stays. */
export class UpdateTeam extends UiHttpApi.CommandService<UpdateTeam>()(
  "admin/UpdateTeam",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminTeams",
    endpoint: "updateTeam",
    invalidates: () => [AdminStateTag],
  }
) {}

/** DELETE /api/admin/teams/:id */
export class DeleteTeam extends UiHttpApi.CommandService<DeleteTeam>()(
  "admin/DeleteTeam",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminTeams",
    endpoint: "deleteTeam",
    invalidates: () => [AdminStateTag],
  }
) {}

const Field = Schema.Literals(["name", "slug", "description"]);

export const TeamMessage = UiSchema.TaggedEnum({
  ClickedEdit: {},
  /** `?dialog=edit` opened or closed, or the team loaded under it: the form starts from the team. */
  OpenedEditDialog: {},
  RequestedCloseEditDialog: {},
  /** Its page was left: it stays bound for a save on its way, and starts over when opened again. */
  LeftTeam: {},
  UpdatedTeamField: { name: Field, value: Schema.String },
  BlurredTeamField: { name: Field },
  ToggledEveryone: { checked: Schema.Boolean },
  SubmittedEditForm: {},
  RequestedOpenPeoplePicker: {},
  RequestedClosePeoplePicker: {},
  UpdatedPeopleSearch: { value: Schema.String },
  PickedPerson: { userId: Schema.String },
  ToggledMemberPermission: {
    userId: Schema.String,
    permission: Schema.String,
    checked: Schema.Boolean,
  },
  ClickedRemoveMember: { userId: Schema.String },
  SucceededUpdateTeam: { toast: Schema.String },
  FailedUpdateTeam: { message: Schema.String },
  ClickedDelete: {},
  RequestedCloseDeleteDialog: {},
  ClickedConfirmDelete: {},
  SucceededDeleteTeam: { name: Schema.String },
  FailedDeleteTeam: { message: Schema.String },
});

type Msg = typeof TeamMessage.Type;

const TeamModel = Schema.Struct({
  /** The team the edit form was filled from (null until it opens). */
  formFor: Schema.NullOr(Schema.String),
  form: TeamValidation.State,
  everyone: Schema.Boolean,
  saving: Schema.Boolean,
  editError: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  pickerOpen: Schema.Boolean,
  pickerText: Schema.String,
  deleting: Schema.Boolean,
});

type Model = typeof TeamModel.Type;

const EditForm = Html.ref("EditTeamForm", "form");

/** Whether Edit team is open: the URL's `?dialog=edit`. */
const editing = (props: { readonly context: AdminContext }) =>
  dialogOf(props.context.route) === "edit";

/** Whether the team's page is the one on screen. */
const shown = (props: {
  readonly teamId: string;
  readonly context: AdminContext;
}) =>
  props.context.route._tag === "AdminItem" &&
  props.context.route.params.id === props.teamId;

function teamOf(
  state: AsyncResult.AsyncResult<AdminState, unknown>,
  id: string
) {
  // A failed refresh keeps the directory it had.
  return Option.getOrUndefined(AsyncResult.value(state))?.teams.find(
    (team) => team.id === id
  );
}

const saveTeam = (teamId: string, payload: TeamChange, toast: string) =>
  UpdateTeam.make({ params: { id: teamId }, payload }).pipe(
    Command.match({
      onSuccess: () => TeamMessage.SucceededUpdateTeam({ toast }),
      onFailure: (error) =>
        TeamMessage.FailedUpdateTeam({ message: failureMessage(error) }),
    })
  );

/**
 * Administration → a team: its name, handle and description (read first,
 * Edit to change), who is on it and what each may do with what it holds,
 * modules' panels, and deleting it.
 */
export const TeamPageNoDeps = Html.component({
  name: "TeamPage",
  props: Schema.Struct({
    teamId: Schema.String,
    user: SessionUser,
    context: AdminContext,
  }),
  model: TeamModel,
  message: TeamMessage,
  queries: {
    state: {
      query: GetAdminState,
      args: () => ({}),
      onChange: () => TeamMessage.OpenedEditDialog(),
    },
  },
  restore: (model) => ({
    ...model,
    saving: false,
    deleting: false,
    pickerOpen: false,
  }),
}).make({
  init: () => ({
    formFor: null,
    form: TeamValidation.init({ name: "", slug: "", description: "" }),
    everyone: false,
    saving: false,
    editError: null,
    error: null,
    pickerOpen: false,
    pickerText: "",
    deleting: false,
  }),
  onPropsChange: (props, previous) =>
    editing(props) === editing(previous)
      ? shown(previous) && !shown(props)
        ? TeamMessage.LeftTeam()
        : undefined
      : TeamMessage.OpenedEditDialog(),
  update: {
    ClickedEdit: ($) => $.run(StepDialog.make({ dialog: "edit" })),
    OpenedEditDialog: ($) => {
      const team = teamOf($.queries.state, $.props.teamId);

      // Filled once per opening: a refresh doesn't undo what is typed.
      if (!team || !editing($.props)) return $.evolve({ formFor: null });

      if ($.model.formFor === team.id) return $.model;

      return $.evolve({
        formFor: team.id,
        editError: null,
        form: TeamValidation.init({
          name: team.name,
          slug: team.slug,
          description: team.description ?? "",
        }),
        everyone: team.everyone,
      });
    },
    LeftTeam: ($) =>
      $.evolve({ error: null, deleting: false, pickerOpen: false }),
    RequestedCloseEditDialog: ($) =>
      $.model.saving ? $.model : $.run(StepDialog.make({ dialog: null })),
    UpdatedTeamField: ($, { name, value }) =>
      $.evolve({
        form: (form) =>
          TeamValidation.change(
            form,
            name,
            name === "slug" ? value.toLowerCase() : value
          ),
        editError: null,
      }),
    BlurredTeamField: ($, { name }) =>
      $.evolve({ form: (form) => TeamValidation.blur(form, name) }),
    ToggledEveryone: ($, { checked }) => $.evolve({ everyone: checked }),
    SubmittedEditForm: ($) => {
      const team = teamOf($.queries.state, $.props.teamId);

      if ($.model.saving || !team) return $.model;
      const form = TeamValidation.submit($.model.form);
      const values = TeamValidation.validate(form).value;

      if (Option.isNone(values)) {
        return $.evolve({ form }).run(FormFocusInvalid.make({ ref: EditForm }));
      }

      const name = values.value.name.trim();
      const slug = values.value.slug.trim();
      const description = values.value.description.trim() || null;

      // Only what this administrator changed, so another's change meanwhile stays.
      const payload: Types.Mutable<TeamChange> = {};

      if (name !== team.name) payload.name = name;

      if (slug !== team.slug) payload.slug = slug;

      if (description !== team.description) payload.description = description;

      if ($.model.everyone !== team.everyone) {
        payload.everyone = $.model.everyone;
      }

      if (Object.keys(payload).length === 0) {
        return $.evolve({ form }).run(StepDialog.make({ dialog: null }));
      }

      return $.evolve({ form, saving: true }).run(
        saveTeam(team.id, payload, "Team updated")
      );
    },
    RequestedOpenPeoplePicker: ($) => $.evolve({ pickerOpen: true }),
    RequestedClosePeoplePicker: ($) => $.evolve({ pickerOpen: false }),
    UpdatedPeopleSearch: ($, { value }) => $.evolve({ pickerText: value }),
    PickedPerson: ($, { userId }) => {
      const { state } = $.queries;

      const directory = Option.getOrUndefined(AsyncResult.value(state));

      if (directory === undefined) return $.model;
      const person = directory.users.find((user) => user.id === userId);

      // Someone added starts with every team permission.
      return $.evolve({ pickerOpen: false, pickerText: "", error: null }).run(
        saveTeam(
          $.props.teamId,
          {
            members: {
              added: [
                {
                  userId,
                  permissions: directory.teamPermissions.map(
                    (permission) => permission.id
                  ),
                },
              ],
            },
          },
          `${person?.name ?? "They"} added`
        )
      );
    },
    ToggledMemberPermission: ($, { userId, permission, checked }) => {
      const team = teamOf($.queries.state, $.props.teamId);

      const member = team?.members.find(
        (candidate) => candidate.userId === userId
      );

      if (!team || !member) return $.model;

      const permissions = checked
        ? [...member.permissions.filter((id) => id !== permission), permission]
        : member.permissions.filter((id) => id !== permission);

      return $.evolve({ error: null }).run(
        saveTeam(
          team.id,
          { members: { added: [{ userId, permissions }] } },
          "Team updated"
        )
      );
    },
    ClickedRemoveMember: ($, { userId }) =>
      $.evolve({ error: null }).run(
        saveTeam(
          $.props.teamId,
          { members: { removed: [userId] } },
          "Removed from the team"
        )
      ),
    SucceededUpdateTeam: ($, { toast }) => {
      const saved = $.evolve({ saving: false }).send(
        ToastProvider,
        addToast(`team-${toast}`, toast)
      );

      return editing($.props)
        ? saved.run(StepDialog.make({ dialog: null }))
        : saved;
    },
    FailedUpdateTeam: ($, { message }) => {
      const failed = $.evolve({ saving: false });

      if (!editing($.props)) return failed.evolve({ error: message });

      return isHandleRefusal(message)
        ? failed
            .evolve({
              form: (form) => TeamValidation.reject(form, { slug: [message] }),
            })
            .run(FormFocusInvalid.make({ ref: EditForm }))
        : failed.evolve({ editError: message });
    },
    ClickedDelete: ($) => $.evolve({ deleting: true }),
    RequestedCloseDeleteDialog: ($) =>
      $.model.saving ? $.model : $.evolve({ deleting: false }),
    ClickedConfirmDelete: ($) => {
      const team = teamOf($.queries.state, $.props.teamId);

      if (!team || $.model.saving) return $.model;

      return $.evolve({ saving: true, error: null }).run(
        DeleteTeam.make({ params: { id: team.id } }).pipe(
          Command.match({
            onSuccess: () =>
              TeamMessage.SucceededDeleteTeam({ name: team.name }),
            onFailure: (error) =>
              TeamMessage.FailedDeleteTeam({ message: failureMessage(error) }),
          })
        )
      );
    },
    SucceededDeleteTeam: ($, { name }) =>
      $.evolve({ saving: false, deleting: false })
        .send(ToastProvider, addToast("team-deleted", `${name} deleted`))
        .run(
          Router.replace(
            AppRoute,
            AppRoute.AdminSection({ params: { section: "teams" } })
          ).pipe(Command.asNoop)
        ),
    FailedDeleteTeam: ($, { message }) =>
      $.evolve({ saving: false, deleting: false, error: message }),
  },
  view: (h, model) =>
    AsyncResult.match(keepLoaded(h.queries.state), {
      onInitial: () =>
        h.div.class("section-body").children(backLink(h), LoadingRows(h, 3)),
      onFailure: (failure) =>
        h.div.class("section-body").children(
          backLink(h),
          TeamFailed(h, {
            key: "failed",
            props: {
              what: "this team",
              message: Option.match(AsyncResult.error(failure), {
                onNone: () => undefined,
                onSome: failureMessage,
              }),
            },
          })
        ),
      onSuccess: ({ value: state }) => {
        const team = state.teams.find(
          (candidate) => candidate.id === h.props.teamId
        );

        return team === undefined
          ? h.div.class("section-body").children(
              backLink(h),
              EmptyState(h, {
                title: "This team isn't here",
                detail:
                  "It may have been deleted. Go back to Teams to find another.",
              })
            )
          : teamView(
              h,
              model,
              state,
              team,
              h.props.context,
              h.isRunning(UpdateTeam)
            );
      },
    }),
});

const backLink = (h: Html.H<Msg>) =>
  h.a
    .class("back-to-list")
    .attr("href", AppRoute.AdminSection.href({ params: { section: "teams" } }))
    .children(Icon(h, ChevronLeft), "Back to list");

function teamView(
  h: Html.H<Msg>,
  model: Model,
  state: AdminState,
  team: AdminTeam,
  context: AdminContext,
  busy: boolean
) {
  const declared = team.managedBy === "deployment";

  return h.div.class("section-body team").children(
    backLink(h),
    PageHeader(h, team.name, team.description ?? undefined),
    model.error !== null &&
      ActionFailed(h, { title: "That didn't work", message: model.error }),
    declared &&
      Banner(h, {
        title: "Declared in the deployment",
        detail:
          "Change its name, handle and description in alchemy.run.ts and deploy again. Its members are managed here.",
      }),
    h.section.class("card3").children(
      h.header.children(
        h.span
          .class("sq big")
          .attr("aria-hidden", "true")
          .children(team.name.charAt(0).toUpperCase()),
        h.div.class("grow").children(h.b(team.name), h.small(`@${team.slug}`)),
        !declared &&
          h.button
            .class("link")
            .attr("type", "button")
            .on("click", TeamMessage.ClickedEdit())
            .children("Edit")
      ),
      Facts(h, [
        { label: "Handle", value: team.slug, mono: true, half: true },
        {
          label: "Members",
          value: team.everyone
            ? `Everyone (${memberCount(team, state.users)})`
            : memberCount(team, state.users),
          half: true,
        },
        { label: "Description", value: team.description ?? "None yet" },
      ])
    ),
    team.everyone
      ? h.div
          .class("dashed")
          .children(
            h.p.children(
              h.b("Everyone in the workspace is on this team"),
              "People join when they're activated and leave when they're disabled."
            )
          )
      : membersCard(h, model, state, team, context.user, busy),
    clientModules.flatMap((module) =>
      (module.team ?? []).map((panel) =>
        h.section
          .key(`${module.name}-${panel.id}`)
          .class("module-panel")
          .children(panel.view(h, { ...context, seed: null, teamId: team.id }))
      )
    ),
    !declared &&
      h.div
        .class("dashed danger-zone")
        .children(
          h.p.children(
            h.b("Delete this team"),
            "It's removed for everyone. Its members keep their accounts."
          ),
          h.button
            .class("btn btn-quiet btn-sm danger")
            .attr("type", "button")
            .on("click", TeamMessage.ClickedDelete())
            .children(Icon(h, Trash2), "Delete team")
        ),
    FormDialog(h, {
      key: "edit-team",
      open: editing({ context }),
      title: `Edit ${team.name}`,
      submit: model.saving ? "Saving…" : "Save team",
      busy: model.saving,
      error: model.editError,
      formRef: EditForm,
      onSubmit: TeamMessage.SubmittedEditForm(),
      onCancel: TeamMessage.RequestedCloseEditDialog(),
      fields: teamFields(h, {
        form: model.form,
        everyone: model.everyone,
        declared,
        onUpdate: (name, value) =>
          TeamMessage.UpdatedTeamField({ name, value }),
        onBlur: (name) => TeamMessage.BlurredTeamField({ name }),
        onToggleEveryone: (checked) => TeamMessage.ToggledEveryone({ checked }),
      }),
    }),
    ConfirmDialog(h, {
      key: "delete-team",
      open: model.deleting,
      title: `Delete ${team.name}?`,
      detail:
        "The team is removed for everyone. Its members keep their accounts.",
      confirm: "Delete team",
      danger: true,
      busy: model.saving,
      onConfirm: TeamMessage.ClickedConfirmDelete(),
      onCancel: TeamMessage.RequestedCloseDeleteDialog(),
    })
  );
}

function membersCard(
  h: Html.H<Msg>,
  model: Model,
  state: AdminState,
  team: AdminTeam,
  actor: AdminContext["user"],
  busy: boolean
) {
  /** The server refuses the rest: people with more than this person may do. */
  const manageable = (user: AdminUser) =>
    userTargetRefusalReason(actor, user) === null;

  const byId = new Map(state.users.map((user) => [user.id, user]));

  const members = team.members
    .map((member) => ({ member, user: byId.get(member.userId) }))
    .filter(
      (
        entry
      ): entry is { member: (typeof team.members)[number]; user: AdminUser } =>
        entry.user !== undefined
    )
    .toSorted((a, b) => a.user.name.localeCompare(b.user.name));

  const candidates = state.users
    .filter(
      (user) =>
        user.status !== "disabled" &&
        manageable(user) &&
        !team.members.some((member) => member.userId === user.id)
    )
    .map((user) => ({ value: user.id, label: `${user.name} (${user.email})` }));

  return h.section
    .class("card3 members")
    .attr("aria-label", "Members")
    .children(
      h.header.children(
        h.div
          .class("grow")
          .children(
            h.b("Members"),
            h.small(
              "Someone added can do everything the team allows; switch off what they shouldn't."
            )
          )
      ),
      h.div.class("picker").children(
        Combobox(h, {
          key: "people-picker",
          props: {
            open: model.pickerOpen,
            value: null,
            inputValue: model.pickerText,
            items: candidates,
            // Enter adds the first match. Not disabled while one is added:
            // it would lose focus, and the next name typed with it.
            autoHighlight: true,
          },
          onEmit: {
            RequestedOpen: () => TeamMessage.RequestedOpenPeoplePicker(),
            RequestedClose: () => TeamMessage.RequestedClosePeoplePicker(),
            Picked: ({ value }) =>
              Predicate.isString(value)
                ? TeamMessage.PickedPerson({ userId: value })
                : undefined,
            RequestedInputValue: ({ inputValue }) =>
              TeamMessage.UpdatedPeopleSearch({ value: inputValue }),
            Highlighted: () => undefined,
            Settled: () => undefined,
          },
          view: (combobox) =>
            h.div.class("picker-field").children(
              combobox.inputGroup(h.div.class("picker-input")).children(
                h.span.class("picker-icon").children(Icon(h, UserPlus)),
                combobox.input(
                  h.input.attrs({
                    placeholder: "Add people by name or address",
                    "aria-label": "Add people",
                  })
                )
              ),
              combobox.positioner(h.div.class("pop")).children(
                combobox.popup(h.div.class("menu picker-menu")).children(
                  combobox
                    .empty(h.div.class("menu-empty"))
                    .children("Nobody else to add"),
                  combobox.list(h.div).children(
                    combobox.items.map(({ label, value }) =>
                      combobox
                        .item({
                          element: h.div.class("menu-item"),
                          value,
                        })
                        .children(label)
                    )
                  )
                )
              )
            ),
        })
      ),
      members.length === 0
        ? h.p.class("card-empty").children("No members yet. Add people above.")
        : h.ul
            .class("member-list")
            .attr("aria-label", "Team members")
            .children(
              members.map(({ member, user }) =>
                h.li
                  .key(user.id)
                  .class("member")
                  .children(
                    Avatar(h, {
                      name: user.name,
                      src:
                        user.avatarId === null
                          ? null
                          : avatarPath(user.id, user.avatarId, 128),
                      size: "sm",
                    }),
                    h.div
                      .class("grow")
                      .children(
                        h.b(user.name),
                        h.small(user.email),
                        user.status === "invited" && Chip(h, "Invited", "blue")
                      ),
                    h.div
                      .class("member-perms")
                      .children(
                        state.teamPermissions.map((permission) =>
                          memberPermission(
                            h,
                            user,
                            member.permissions,
                            permission,
                            manageable(user),
                            busy
                          )
                        )
                      ),
                    manageable(user) &&
                      h.button
                        .class("link link-danger")
                        .attrs({
                          type: "button",
                          "aria-label": `Remove ${user.name}`,
                        })
                        .disabled(busy)
                        .on(
                          "click",
                          TeamMessage.ClickedRemoveMember({ userId: user.id })
                        )
                        .children("Remove")
                  )
              )
            )
    );
}

function memberPermission(
  h: Html.H<Msg>,
  user: AdminUser,
  held: readonly string[],
  permission: AdminTeamPermission,
  manageable: boolean,
  busy: boolean
) {
  return Switch(h, {
    // Read-only while it saves, not disabled: it would lose focus.
    props: {
      checked: held.includes(permission.id),
      readOnly: busy,
      disabled: !manageable,
    },
    onToggle: ({ checked }) =>
      TeamMessage.ToggledMemberPermission({
        userId: user.id,
        permission: permission.id,
        checked,
      }),
    view: (parts) =>
      h.label
        .key(permission.id)
        .class("perm")
        .attr("title", permission.description)
        .children(
          parts
            .root(
              h.button
                .class("switch switch-sm")
                .attr("aria-label", `${permission.label}: ${user.name}`)
            )
            .children(parts.thumb(h.span.class("thumb"))),
          h.span(permission.label)
        ),
  });
}

export const TeamPage = TeamPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      Layer.mergeAll(
        GetAdminState.layer,
        UpdateTeam.layer,
        DeleteTeam.layer
      ).pipe(Layer.provide(CoreClient.layer)),
      StepDialog.layer
    )
  )
);
