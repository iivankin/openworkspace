import { SessionUser } from "@open-workspace/core/shared/api";
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";
import { Check, ChevronRight, UserPlus, Users } from "lucide";

import type {
  AdminTeam,
  AdminUser,
} from "../../../shared/api/groups/admin-people.ts";
import { avatarPath } from "../../../shared/avatar.ts";
import { Avatar } from "../../components/avatar.ts";
import { Icon } from "../../components/icon.ts";
import { AppRoute } from "../../routes.ts";
import { CoreClient } from "../../services/core-client.ts";
import { failureMessage } from "../../session/sign-in-page.ts";
import {
  Banner,
  Chip,
  EmptyState,
  Group,
  LoadFailed,
  LoadingRows,
  PageHeader,
} from "../../ui/blocks.ts";
import {
  emptyDomainAddress,
  resolveDomainAddress,
  settleAddressText,
} from "../../ui/domain-address.ts";
import type { DomainAddressState } from "../../ui/domain-address.ts";
import { FormDialog } from "../../ui/form-dialog.ts";
import { keepLoaded } from "../../ui/keep-loaded.ts";
import { RefetchQuery } from "../../ui/refetch-query.ts";
import { SelectField } from "../../ui/select-field.ts";
import { TextField, verbatim } from "../../ui/text-field.ts";
import { AdminStateTag, GetAdminState } from "../admin-queries.ts";
import { AccessLinkCard } from "./access-link-card.ts";

const { Rule } = Validation;

export const InviteValidation = Validation.make({
  name: {
    required: "Enter their name",
    rules: [
      [
        (value: string) => value.trim().length >= 2,
        "Use at least 2 characters",
      ],
      Rule.maxLength(80, "Use at most 80 characters"),
    ],
  },
});

const Invited = Schema.Struct({
  name: Schema.String,
  email: Schema.String,
  url: Schema.String,
  expiresAt: Schema.String,
  /** Why the teams picked weren't set, if they weren't. */
  teamsRefused: Schema.NullOr(Schema.String),
});

const DomainAddress = Schema.Struct({
  text: Schema.String,
  domain: Schema.String,
  rejectedDomain: Schema.NullOr(Schema.String),
});

export const PeopleMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { value: Schema.String },
  ClickedShowMore: {},
  ClickedInvite: {},
  /** /admin/people/invite opened: Invite person starts empty. */
  OpenedInvite: {},
  /** The search (`?q=`) changed: the list starts at its first page. */
  ChangedSearch: {},
  RequestedCloseInviteDialog: {},
  UpdatedInviteName: { value: Schema.String },
  BlurredInviteName: {},
  UpdatedInviteAddress: { value: Schema.String },
  BlurredInviteAddress: {},
  PickedInviteDomain: { domain: Schema.String },
  ToggledInviteTeam: { teamId: Schema.String },
  SubmittedInviteForm: {},
  SucceededInvitePerson: { invited: Invited },
  FailedInvitePerson: {
    field: Schema.NullOr(Schema.Literals(["name", "email"])),
    message: Schema.String,
  },
  ClickedDoneInvite: {},
  ClickedRetry: {},
});

/** Loads the directory again after it couldn't be loaded. */
const RetryDirectory = RefetchQuery("admin/RetryPeople", GetAdminState);

/**
 * Invites someone: their account (invited) and its one-time link, then puts
 * them on the teams picked. A refusal names the field it's about.
 */
export class InvitePerson extends Command.Service<InvitePerson>()(
  "admin/InvitePerson",
  {
    args: {
      name: Schema.String,
      email: Schema.String,
      teamIds: Schema.Array(Schema.String),
    },
    success: PeopleMessage,
    invalidates: () => [AdminStateTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* CoreClient;

      return ({ name, email, teamIds }) =>
        Effect.gen(function* () {
          const { accessLink } = yield* client.adminPeople.invite({
            payload: { name, email },
          });

          // The account exists either way: a refusal is said beside its link.
          const teamsRefused =
            teamIds.length === 0
              ? null
              : yield* client.adminTeams
                  .changePersonTeams({
                    params: { userId: accessLink.userId },
                    payload: { add: teamIds, remove: [] },
                  })
                  .pipe(
                    Effect.match({
                      onSuccess: () => null,
                      onFailure: failureMessage,
                    })
                  );

          return PeopleMessage.SucceededInvitePerson({
            invited: {
              name,
              email,
              url: accessLink.url,
              expiresAt: accessLink.expiresAt,
              teamsRefused,
            },
          });
        }).pipe(
          Effect.catch((error) => {
            const message = failureMessage(error);

            const field = /^Name\b/u.test(message)
              ? ("name" as const)
              : /email|address/iu.test(message)
                ? ("email" as const)
                : null;

            return Effect.succeed(
              PeopleMessage.FailedInvitePerson({ field, message })
            );
          })
        );
    })
  );
}

const InviteForm = Html.ref("InviteForm", "form");
const PAGE = 50;

const statusChip = <M>(h: Html.H<M>, user: AdminUser) =>
  user.status === "invited"
    ? Chip(h, "Invited", "blue")
    : user.status === "disabled"
      ? Chip(h, "Disabled", "warn")
      : null;

/** Administration → People: everyone in the workspace, a search, and Invite. */
const PeopleModel = Schema.Struct({
  shown: Schema.Number,
  /** Invite person was opened from the list: closing it goes Back. */
  openedHere: Schema.Boolean,
  form: InviteValidation.State,
  address: DomainAddress,
  addressTouched: Schema.Boolean,
  teamIds: Schema.Array(Schema.String),
  submitting: Schema.Boolean,
  serverError: Schema.NullOr(Schema.String),
  emailError: Schema.NullOr(Schema.String),
  invited: Schema.NullOr(Invited),
});

type Model = typeof PeopleModel.Type;

export const PeopleSectionNoDeps = Html.component({
  name: "PeopleSection",
  props: Schema.Struct({
    user: SessionUser,
    /** At /admin/people/invite: Invite person is open. */
    invite: Schema.Boolean,
    /** The search: the URL's `?q=`. */
    q: Schema.String,
  }),
  model: PeopleModel,
  message: PeopleMessage,
  queries: { state: { query: GetAdminState, args: () => ({}) } },
  restore: (model) => ({
    ...model,
    submitting: false,
    invited: null,
  }),
}).make({
  init: () => ({
    shown: PAGE,
    openedHere: false,
    form: InviteValidation.init({ name: "" }),
    address: { text: "", domain: "", rejectedDomain: null },
    addressTouched: false,
    teamIds: [],
    submitting: false,
    serverError: null,
    emailError: null,
    invited: null,
  }),
  onPropsChange: (props, previous) =>
    props.invite && !previous.invite
      ? PeopleMessage.OpenedInvite()
      : props.q === previous.q
        ? undefined
        : PeopleMessage.ChangedSearch(),
  update: {
    // Typing replaces the entry, so it doesn't fill Back.
    UpdatedSearch: ($, { value }) =>
      $.run(
        Router.replace(
          AppRoute,
          AppRoute.AdminSection({
            params: { section: "people" },
            search: value === "" ? {} : { q: value },
          })
        ).pipe(Command.asNoop)
      ),
    ChangedSearch: ($) => $.evolve({ shown: PAGE }),
    ClickedShowMore: ($) => $.evolve({ shown: (shown) => shown + PAGE }),
    // Invite person is /admin/people/invite: an entry of its own.
    ClickedInvite: ($) =>
      $.evolve({ openedHere: true }).run(
        Router.push(
          AppRoute,
          AppRoute.AdminItem({ params: { section: "people", id: "invite" } })
        ).pipe(Command.asNoop)
      ),
    OpenedInvite: ($) =>
      $.evolve({
        invited: null,
        form: InviteValidation.init({ name: "" }),
        address: emptyDomainAddress(domainsOf($.queries.state)),
        addressTouched: false,
        teamIds: [],
        serverError: null,
        emailError: null,
      }),
    RequestedCloseInviteDialog: ($) =>
      $.model.submitting
        ? $.model
        : $.evolve({ openedHere: false, invited: null }).run(
            closeInvite($.model)
          ),
    UpdatedInviteName: ($, { value }) =>
      $.evolve({
        form: (form) => InviteValidation.change(form, "name", value),
        serverError: null,
      }),
    BlurredInviteName: ($) =>
      $.evolve({ form: (form) => InviteValidation.blur(form, "name") }),
    UpdatedInviteAddress: ($, { value }) => {
      const domains = domainsOf($.queries.state);

      // Typing keeps the text; a full address with a domain (a paste, autofill) settles at once.
      const settle =
        value.includes("@") &&
        value.trim().length > value.trim().indexOf("@") + 1 &&
        value.length - $.model.address.text.length > 1;

      return $.evolve({
        address: settle
          ? settleAddressText($.model.address, value, domains)
          : { ...$.model.address, text: value, rejectedDomain: null },
        emailError: null,
        serverError: null,
      });
    },
    BlurredInviteAddress: ($) =>
      $.evolve({
        address: (address) =>
          settleAddressText(address, address.text, domainsOf($.queries.state)),
        addressTouched: true,
      }),
    PickedInviteDomain: ($, { domain }) =>
      $.evolve({
        address: (address) => ({ ...address, domain, rejectedDomain: null }),
        emailError: null,
      }),
    ToggledInviteTeam: ($, { teamId }) =>
      $.evolve({
        teamIds: (ids) =>
          ids.includes(teamId)
            ? ids.filter((id) => id !== teamId)
            : [...ids, teamId],
      }),
    SubmittedInviteForm: ($) => {
      if ($.model.submitting) return $.model;
      const domains = domainsOf($.queries.state);
      const form = InviteValidation.submit($.model.form);
      const values = InviteValidation.validate(form).value;
      const address = resolveDomainAddress($.model.address, domains);

      const emailError =
        address.address === null
          ? (address.error ??
            address.refusal ??
            "Enter the part of their address before the @")
          : null;

      // emailError is set exactly when there's no address.
      if (Option.isNone(values) || address.address === null) {
        return $.evolve({ form, emailError, addressTouched: true }).run(
          FormFocusInvalid.make({ ref: InviteForm })
        );
      }

      return $.evolve({ form, submitting: true, serverError: null }).run(
        InvitePerson.make({
          name: values.value.name.trim(),
          email: address.address,
          teamIds: $.model.teamIds,
        })
      );
    },
    SucceededInvitePerson: ($, { invited }) =>
      $.evolve({ submitting: false, invited }),
    FailedInvitePerson: ($, { field, message }) =>
      field === "name"
        ? $.evolve({
            submitting: false,
            form: (form) => InviteValidation.reject(form, { name: [message] }),
          }).run(FormFocusInvalid.make({ ref: InviteForm }))
        : field === "email"
          ? $.evolve({ submitting: false, emailError: message }).run(
              FormFocusInvalid.make({ ref: InviteForm })
            )
          : $.evolve({ submitting: false, serverError: message }),
    ClickedRetry: ($) => $.run(RetryDirectory.make({})),
    ClickedDoneInvite: ($) =>
      $.evolve({ openedHere: false, invited: null }).run(closeInvite($.model)),
  },
  view: (h, model) =>
    h.div.class("section-body").children(
      h.div
        .class("ph-row")
        .children(
          PageHeader(
            h,
            "People",
            "Everyone in the workspace, what they may manage, and their sign-in."
          ),
          h.button
            .class("btn btn-primary btn-sm")
            .attr("type", "button")
            .on("click", PeopleMessage.ClickedInvite())
            .children(Icon(h, UserPlus), "Invite person")
        ),
      AsyncResult.match(keepLoaded(h.queries.state), {
        onInitial: () => LoadingRows(h, 4),
        onFailure: (failure) =>
          LoadFailed(
            h,
            "people",
            Option.match(AsyncResult.error(failure), {
              onNone: () => undefined,
              onSome: failureMessage,
            }),
            PeopleMessage.ClickedRetry()
          ),
        onSuccess: ({ value: state }) => {
          const people = matching(state.users, h.props.q);

          return h.div.class("people").children(
            h.input
              .class("input search")
              .attrs({
                type: "search",
                placeholder: `Search ${state.users.length === 1 ? "1 person" : `${state.users.length} people`}`,
                "aria-label": "Search people",
              })
              .value(h.props.q)
              .on("input", ({ value }) =>
                PeopleMessage.UpdatedSearch({ value })
              ),
            people.length === 0
              ? EmptyState(h, {
                  icon: Users,
                  title:
                    state.users.length === 0
                      ? "No people yet"
                      : "Nobody matches",
                  detail:
                    state.users.length === 0
                      ? "Invite someone to give them an account here."
                      : "Search by name or address.",
                })
              : Group(h)
                  .attr("aria-label", "People")
                  .children(
                    people
                      .slice(0, model.shown)
                      .map((person) => personRow(h, person))
                  ),
            people.length > model.shown &&
              h.button
                .class("link show-more")
                .attr("type", "button")
                .on("click", PeopleMessage.ClickedShowMore())
                .children(
                  `Show ${Math.min(PAGE, people.length - model.shown)} more of ${people.length - model.shown}`
                ),
            inviteDialog(
              h,
              model,
              h.props.invite,
              state.domains,
              managesTeams(h.props.user) ? state.teams : []
            )
          );
        },
      })
    ),
});

/**
 * Closes Invite person: Back, when the list opened it; at a link to
 * /admin/people/invite, the list in its place.
 */
const closeInvite = (model: Model) =>
  model.openedHere
    ? Router.Back.make({}).pipe(Command.asNoop)
    : Router.replace(
        AppRoute,
        AppRoute.AdminSection({ params: { section: "people" } })
      ).pipe(Command.asNoop);

function domainsOf(
  result: AsyncResult.AsyncResult<
    { readonly domains: readonly string[] },
    unknown
  >
) {
  return Option.getOrUndefined(AsyncResult.value(result))?.domains ?? [];
}

/** Whether they may put people on teams. */
const managesTeams = (user: SessionUser) =>
  user.role === "admin" || user.permissions.includes("manage_teams");

function matching(users: readonly AdminUser[], search: string) {
  const query = search.trim().toLowerCase();

  if (!query) return users;

  return users.filter(
    (user) =>
      user.name.toLowerCase().includes(query) ||
      user.email.toLowerCase().includes(query)
  );
}

function personRow(h: Html.H<typeof PeopleMessage.Type>, person: AdminUser) {
  return h.a
    .key(person.id)
    .class("row row-link")
    .attrs({
      href: AppRoute.AdminItem.href({
        params: { section: "people", id: person.id },
      }),
      "aria-label": `Manage ${person.name}`,
    })
    .children(
      Avatar(h, {
        name: person.name,
        src:
          person.avatarId === null
            ? null
            : avatarPath(person.id, person.avatarId, 128),
        size: "sm",
      }),
      h.div.class("grow").children(h.b(person.name), h.small(person.email)),
      h.span
        .class("row-trail")
        .children(
          person.role === "admin" && Chip(h, "Administrator", "quiet"),
          statusChip(h, person),
          h.span.class("chev").children(Icon(h, ChevronRight))
        )
    );
}

function inviteDialog(
  h: Html.H<typeof PeopleMessage.Type>,
  model: Model,
  open: boolean,
  domains: readonly string[],
  teams: readonly AdminTeam[]
) {
  if (model.invited !== null) {
    const { invited } = model;

    return FormDialog(h, {
      key: "invite",
      open,
      title: `${invited.name} is invited`,
      detail:
        "Send them this link. It sets up their passkey; there's no password to make up.",
      submit: "Done",
      cancel: false,
      onSubmit: PeopleMessage.ClickedDoneInvite(),
      onCancel: PeopleMessage.RequestedCloseInviteDialog(),
      fields: h.div.style({ display: "contents" }).children(
        invited.teamsRefused !== null &&
          Banner(h, {
            title: "They aren't on the teams you picked",
            detail: `${invited.teamsRefused} Add them from their page.`,
          }),
        AccessLinkCard(h, {
          kind: "invitation",
          url: invited.url,
          expiresAt: invited.expiresAt,
          recipient: invited.email,
        })
      ),
    });
  }

  const validated = InviteValidation.validate(model.form);
  const address: DomainAddressState = model.address;
  const resolved = resolveDomainAddress(address, domains);

  const addressError =
    // A pasted address on another domain says so at once, as setup does.
    model.emailError ?? resolved.error;

  const listed = teams
    .filter((team) => !team.everyone)
    .toSorted((a, b) => a.name.localeCompare(b.name));

  return FormDialog(h, {
    key: "invite",
    open,
    title: "Invite person",
    detail:
      "They get a one-time link to set up a passkey. No password to make up.",
    submit: model.submitting ? "Inviting…" : "Invite",
    busy: model.submitting,
    error: model.serverError,
    formRef: InviteForm,
    onSubmit: PeopleMessage.SubmittedInviteForm(),
    onCancel: PeopleMessage.RequestedCloseInviteDialog(),
    fields: h.div.style({ display: "contents" }).children(
      TextField(h, {
        key: "invite-name",
        label: "Name",
        value: model.form.values.name,
        field: validated.fields.name,
        autocomplete: "off",
        placeholder: "Full name",
        onUpdate: (value) => PeopleMessage.UpdatedInviteName({ value }),
        onBlur: PeopleMessage.BlurredInviteName(),
      }),
      h.div
        .key("invite-address")
        .class("f", addressError !== null && "bad")
        .children(
          h.label.class("l").attr("for", "invite-address").children("Address"),
          h.span.class("suffix").children(
            h.input
              .id("invite-address")
              .attrs({
                type: "text",
                autocomplete: "off",
                ...verbatim,
                placeholder: "name",
                "aria-invalid": addressError === null ? undefined : "true",
                "aria-describedby": "invite-address-note",
              })
              .value(address.text)
              .on("input", ({ value }) =>
                PeopleMessage.UpdatedInviteAddress({ value })
              )
              .on("blur", PeopleMessage.BlurredInviteAddress()),
            domains.length > 1
              ? SelectField(h, {
                  key: "invite-domain",
                  label: "Domain",
                  value: resolved.domain,
                  options: domains.map((domain) => [domain, `@${domain}`]),
                  class: "select-suffix",
                  onPick: (domain) =>
                    PeopleMessage.PickedInviteDomain({ domain }),
                })
              : h.em(`@${domains[0] ?? ""}`)
          ),
          addressError === null
            ? h.span
                .id("invite-address-note")
                .class("help")
                .children(
                  "What they sign in as. Paste a whole address to fill both parts."
                )
            : h.span
                .id("invite-address-note")
                .class("err")
                .attr("role", "alert")
                .children(addressError)
        ),
      listed.length > 0 &&
        h.div
          .key("invite-teams")
          .class("f")
          .attr("role", "group")
          .attr("aria-labelledby", "invite-teams-label")
          .children(
            h.span.id("invite-teams-label").class("l").children("Teams"),
            h.div.class("picks").children(
              listed.map((team) => {
                const on = model.teamIds.includes(team.id);

                return h.button
                  .key(team.id)
                  .class("pk", on && "on")
                  .attrs({
                    type: "button",
                    "aria-pressed": on ? "true" : "false",
                  })
                  .on(
                    "click",
                    PeopleMessage.ToggledInviteTeam({ teamId: team.id })
                  )
                  .children(team.name, on && Icon(h, Check));
              })
            ),
            h.span
              .class("help")
              .children(
                "Teams bring what they hold, such as shared mailboxes and apps. Everyone includes them once they join."
              )
          )
    ),
  });
}

export const PeopleSection = PeopleSectionNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetAdminState.layer, InvitePerson.layer).pipe(
      Layer.provide(CoreClient.layer)
    )
  )
);
