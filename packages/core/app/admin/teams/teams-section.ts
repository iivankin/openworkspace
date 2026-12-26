import { CoreApi, SessionUser } from "@open-workspace/core/shared/api";
import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiHttpApi, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid, ToastProvider } from "effect/ui/kit";
import { ChevronRight, Plus, UsersRound } from "lucide";

import type {
  AdminTeam,
  AdminUser,
} from "../../../shared/api/groups/admin-people.ts";
import { Icon } from "../../components/icon.ts";
import { AppRoute } from "../../routes.ts";
import { CoreClient } from "../../services/core-client.ts";
import {
  Chip,
  EmptyState,
  Group,
  LoadingRows,
  PageHeader,
} from "../../ui/blocks.ts";
import { StepDialog } from "../../ui/dialog-route.ts";
import { FailedLoad } from "../../ui/failed-load.ts";
import { FormDialog } from "../../ui/form-dialog.ts";
import { keepLoaded } from "../../ui/keep-loaded.ts";
import { addToast } from "../../ui/toast.ts";
import { AdminStateTag, GetAdminState } from "../admin-queries.ts";
import { failureMessage } from "../context.ts";
import {
  isHandleRefusal,
  teamFields,
  TeamValidation,
  toSlug,
} from "./team-form.ts";

const TeamsFailed = FailedLoad("admin/TeamsFailed", GetAdminState);

/** POST /api/admin/teams */
export class CreateTeam extends UiHttpApi.CommandService<CreateTeam>()(
  "admin/CreateTeam",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminTeams",
    endpoint: "createTeam",
    invalidates: () => [AdminStateTag],
  }
) {}

export const TeamsMessage = UiSchema.TaggedEnum({
  ClickedNewTeam: {},
  /** `?dialog=new` opened: New team starts empty. */
  OpenedTeamDialog: {},
  RequestedCloseTeamDialog: {},
  UpdatedTeamField: {
    name: Schema.Literals(["name", "slug", "description"]),
    value: Schema.String,
  },
  BlurredTeamField: { name: Schema.Literals(["name", "slug", "description"]) },
  ToggledEveryone: { checked: Schema.Boolean },
  SubmittedTeamForm: {},
  SucceededCreateTeam: { teamId: Schema.String, name: Schema.String },
  FailedCreateTeam: { message: Schema.String },
});

const TeamForm = Html.ref("NewTeamForm", "form");

/** People on a team; a team for everyone counts the active workspace. */
export function memberCount(team: AdminTeam, users: readonly AdminUser[]) {
  const count = team.everyone
    ? users.filter((user) => user.status === "active").length
    : team.members.length;

  return count === 1 ? "1 member" : `${count} members`;
}

/** Administration → Teams: groups of people, for apps and for what the modules give a team. */
export const TeamsSectionNoDeps = Html.component({
  name: "TeamsSection",
  props: Schema.Struct({
    user: SessionUser,
    /** The open dialog: the URL's `?dialog=` (`new`). */
    dialog: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    form: TeamValidation.State,
    slugEdited: Schema.Boolean,
    everyone: Schema.Boolean,
    submitting: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: TeamsMessage,
  queries: { state: { query: GetAdminState, args: () => ({}) } },
  restore: (model) => ({ ...model, submitting: false }),
}).make({
  init: () => ({
    form: TeamValidation.init({ name: "", slug: "", description: "" }),
    slugEdited: false,
    everyone: false,
    submitting: false,
    error: null,
  }),
  onPropsChange: (props, previous) =>
    props.dialog === "new" && previous.dialog !== "new"
      ? TeamsMessage.OpenedTeamDialog()
      : undefined,
  update: {
    ClickedNewTeam: ($) => $.run(StepDialog.make({ dialog: "new" })),
    OpenedTeamDialog: ($) =>
      $.evolve({
        form: TeamValidation.init({ name: "", slug: "", description: "" }),
        slugEdited: false,
        everyone: false,
        error: null,
      }),
    RequestedCloseTeamDialog: ($) =>
      $.model.submitting ? $.model : $.run(StepDialog.make({ dialog: null })),
    UpdatedTeamField: ($, { name, value }) => {
      // The handle follows the name until someone types one of their own.
      const form = TeamValidation.change(
        $.model.form,
        name,
        name === "slug" ? value.toLowerCase() : value
      );

      return $.evolve({
        form:
          name === "name" && !$.model.slugEdited
            ? TeamValidation.change(form, "slug", toSlug(value))
            : form,
        slugEdited: (edited) => edited || name === "slug",
        error: null,
      });
    },
    BlurredTeamField: ($, { name }) =>
      $.evolve({ form: (form) => TeamValidation.blur(form, name) }),
    ToggledEveryone: ($, { checked }) => $.evolve({ everyone: checked }),
    SubmittedTeamForm: ($) => {
      if ($.model.submitting) return $.model;
      const form = TeamValidation.submit($.model.form);
      const values = TeamValidation.validate(form).value;

      if (Option.isNone(values)) {
        return $.evolve({ form }).run(FormFocusInvalid.make({ ref: TeamForm }));
      }

      const name = values.value.name.trim();

      return $.evolve({ form, submitting: true, error: null }).run(
        CreateTeam.make({
          payload: {
            name,
            slug: values.value.slug.trim(),
            description: values.value.description.trim() || null,
            everyone: $.model.everyone,
            members: [],
          },
        }).pipe(
          Command.match({
            onSuccess: ({ teamId }) =>
              TeamsMessage.SucceededCreateTeam({ teamId, name }),
            onFailure: (error) =>
              TeamsMessage.FailedCreateTeam({ message: failureMessage(error) }),
          })
        )
      );
    },
    // The team's page takes the dialog's entry: Back returns to the list.
    SucceededCreateTeam: ($, { teamId, name }) =>
      $.evolve({ submitting: false })
        .send(ToastProvider, addToast(`team-${teamId}`, `${name} created`))
        .run(
          Router.replace(
            AppRoute,
            AppRoute.AdminItem({ params: { section: "teams", id: teamId } })
          ).pipe(Command.asNoop)
        ),
    FailedCreateTeam: ($, { message }) =>
      isHandleRefusal(message)
        ? $.evolve({
            submitting: false,
            form: (form) => TeamValidation.reject(form, { slug: [message] }),
          }).run(FormFocusInvalid.make({ ref: TeamForm }))
        : $.evolve({ submitting: false, error: message }),
  },
  view: (h, model) =>
    h.div.class("section-body").children(
      h.div
        .class("ph-row")
        .children(
          PageHeader(
            h,
            "Teams",
            "Groups of people, with access to apps and to what the workspace's apps give a team."
          ),
          h.button
            .class("btn btn-primary btn-sm")
            .attr("type", "button")
            .on("click", TeamsMessage.ClickedNewTeam())
            .children(Icon(h, Plus), "New team")
        ),
      AsyncResult.match(keepLoaded(h.queries.state), {
        onInitial: () => LoadingRows(h, 3),
        onFailure: (failure) =>
          TeamsFailed(h, {
            key: "failed",
            props: {
              what: "teams",
              message: Option.match(AsyncResult.error(failure), {
                onNone: () => undefined,
                onSome: failureMessage,
              }),
            },
          }),
        onSuccess: ({ value: state }) =>
          state.teams.length === 0
            ? EmptyState(h, {
                icon: UsersRound,
                title: "No teams yet",
                detail:
                  "Teams group people, for apps and for what the workspace's apps give a team, such as a shared inbox.",
                action: h.button
                  .class("btn btn-quiet")
                  .attr("type", "button")
                  .on("click", TeamsMessage.ClickedNewTeam())
                  .children("New team"),
              })
            : Group(h)
                .attr("aria-label", "Teams")
                .children(
                  state.teams.map((team) =>
                    h.a
                      .key(team.id)
                      .class("row row-link")
                      .attrs({
                        href: AppRoute.AdminItem.href({
                          params: { section: "teams", id: team.id },
                        }),
                        "aria-label": team.name,
                      })
                      .children(
                        h.span
                          .class("sq")
                          .attr("aria-hidden", "true")
                          .children(team.name.charAt(0).toUpperCase()),
                        h.div
                          .class("grow")
                          .children(
                            h.b(team.name),
                            h.small(team.description || `@${team.slug}`)
                          ),
                        h.span
                          .class("row-trail")
                          .children(
                            team.managedBy === "deployment" &&
                              Chip(h, "Managed by deployment", "blue"),
                            h.span
                              .class("team-count")
                              .children(
                                team.everyone
                                  ? "Everyone"
                                  : memberCount(team, state.users)
                              ),
                            h.span.class("chev").children(Icon(h, ChevronRight))
                          )
                      )
                  )
                ),
      }),
      FormDialog(h, {
        key: "new-team",
        open: h.props.dialog === "new",
        title: "New team",
        detail: "Add people from the team's page once it's created.",
        submit: model.submitting ? "Creating…" : "Create team",
        busy: model.submitting,
        unsaved:
          model.everyone || Object.values(model.form.values).some(Boolean),
        error: model.error,
        formRef: TeamForm,
        onSubmit: TeamsMessage.SubmittedTeamForm(),
        onCancel: TeamsMessage.RequestedCloseTeamDialog(),
        fields: teamFields(h, {
          form: model.form,
          everyone: model.everyone,
          declared: false,
          onUpdate: (name, value) =>
            TeamsMessage.UpdatedTeamField({ name, value }),
          onBlur: (name) => TeamsMessage.BlurredTeamField({ name }),
          onToggleEveryone: (checked) =>
            TeamsMessage.ToggledEveryone({ checked }),
        }),
      })
    ),
});

export const TeamsSection = TeamsSectionNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      Layer.mergeAll(GetAdminState.layer, CreateTeam.layer).pipe(
        Layer.provide(CoreClient.layer)
      ),
      StepDialog.layer
    )
  )
);
