/**
 * A person's or a team's addresses, a panel on their page under
 * Administration (`ClientModule.person`, `ClientModule.team`). Read first:
 * a list of addresses, one opened at a time with how it delivers, its
 * signature (shared inboxes), auto-reply (inboxes) and forward
 * destinations. The address itself is edited in a dialog.
 */
import {
  isValidExternalEmailAddress,
  userTargetRefusalReason,
} from "@open-workspace/core/shared";
import {
  addToast,
  Banner,
  changeAddress,
  Chip,
  ConfirmDialog,
  CoreClient,
  DomainAddress,
  DomainAddressField,
  emptyAddress,
  Facts,
  FormDialog,
  Icon,
  keepLoaded,
  LoadingRows,
  pickDomain,
  resolveAddress,
  SelectField,
  settleAddress,
  StepDialog,
  TextField,
} from "@open-workspace/core/ui";
import { Layer, Schema, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { RadioGroup, ToastProvider } from "effect/ui/kit";
import { ChevronDown, Mail, Plus, Star, Trash2 } from "lucide";

import {
  isAliasTarget,
  listPostingCopy,
  listPostingPolicies,
  mailboxColors,
  mailboxDeliveries,
} from "../../shared/addresses.ts";
import type { AdminAddress } from "../../shared/api/groups/mail-admin.ts";
import { MailClient } from "../mail/api.ts";
import { faceOf, mailboxPalette } from "../mail/format.ts";
import { AutoReplyCard } from "../settings/auto-reply-card.ts";
import { CardHeader, SwitchRow } from "../settings/fields.ts";
import {
  CreateAddress,
  DeleteAddress,
  failureText,
  GetAddresses,
  GetDirectory,
  MakePrimary,
  UpdateAddress,
} from "../settings/queries.ts";
import { SignatureCard } from "../settings/signature-card.ts";
import {
  addressForm,
  addressFormErrors,
  faceInput,
  deleteAddressCopy,
  deliveryBadge,
  deliveryChoices,
  deliveryIcon,
  deliveryInput,
  deliveryLabel,
} from "./delivery.ts";
import type { AddressForm } from "./delivery.ts";
import { ForwardStatus } from "./forward-status.ts";

import "../styles/mail-settings.css";

const Delivery = Schema.Literals(mailboxDeliveries);
const ListPosting = Schema.Literals(listPostingPolicies);
const MailboxColor = Schema.Literals(mailboxColors);

/** Emoji offered for a team inbox's icon; any other one can be typed. */
const suggestedIcons = [
  "🛟",
  "💳",
  "🤝",
  "👋",
  "📣",
  "💼",
  "🧾",
  "📦",
  "🛠️",
  "🎧",
  "📰",
  "⭐️",
] as const;

const Form = Schema.Struct({
  displayName: Schema.String,
  delivery: Delivery,
  listPosting: ListPosting,
  aliasOf: Schema.NullOr(Schema.String),
  forwardTo: Schema.String,
  catchAll: Schema.Boolean,
  icon: Schema.String,
  color: Schema.NullOr(MailboxColor),
});

const Editing = Schema.Struct({
  /** The address being edited, or null for a new one. */
  id: Schema.NullOr(Schema.String),
  form: Form,
  /** The form as it opened: only changed fields are sent. */
  opened: Form,
  address: DomainAddress,
  showErrors: Schema.Boolean,
});

type Editing = typeof Editing.Type;

const Confirming = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal("ChangeDelivery") }),
  Schema.Struct({ _tag: Schema.Literal("Delete"), id: Schema.String }),
]);

const AddressPanelModel = Schema.Struct({
  /** The address opened in the list. */
  open: Schema.NullOr(Schema.String),
  editing: Schema.NullOr(Editing),
  confirming: Schema.NullOr(Confirming),
  saving: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

type Model = typeof AddressPanelModel.Type;

const AddressPanelProps = Schema.Struct({
  owner: Schema.Literals(["person", "team"]),
  /** The person's or the team's id. */
  ownerId: Schema.String,
  /**
   * The page's open dialog (`?dialog=`): `address:<id>` edits an address,
   * `address:new` adds one; an address's signature and auto-reply have theirs.
   */
  dialog: Schema.NullOr(Schema.String),
  /** Who is looking. */
  viewer: Schema.Struct({
    role: Schema.String,
    permissions: Schema.Array(Schema.String),
  }),
});

type Props = typeof AddressPanelProps.Type;

/** The address dialog the URL opens: an address's id, null for a new one, undefined when none is. */
function addressDialogOf(props: Props) {
  const dialog = props.dialog ?? "";

  if (!dialog.startsWith("address:")) return undefined;
  const id = dialog.slice("address:".length);

  return id === "new" ? null : id;
}

/** The address whose card's dialog (signature, auto-reply) is open: its row shows open. */
const cardDialogOf = (props: Props) =>
  /^(?:signature|auto-reply):(.+)$/u.exec(props.dialog ?? "")?.[1] ?? null;

const TextName = Schema.Literals(["displayName", "forwardTo", "icon"]);

export const AddressPanelMessage = UiSchema.TaggedEnum({
  /** `?dialog=address:…` opened or closed, or the addresses loaded under it: the form follows. */
  OpenedAddressDialog: {},
  ClickedAddress: { id: Schema.String },
  ClickedAdd: {},
  ClickedEdit: { id: Schema.String },
  RequestedCloseAddressDialog: {},
  UpdatedText: { name: TextName, value: Schema.String },
  PickedDelivery: { delivery: Delivery },
  PickedListPosting: { value: ListPosting },
  PickedAliasTarget: { id: Schema.String },
  ToggledCatchAll: { checked: Schema.Boolean },
  /** A suggested emoji picked for a team inbox's icon; "" for none. */
  PickedIcon: { icon: Schema.String },
  PickedColor: { color: Schema.NullOr(MailboxColor) },
  ChangedNewAddress: { value: Schema.String, settle: Schema.Boolean },
  BlurredNewAddress: {},
  PickedDomain: { domain: Schema.String },
  SubmittedAddressForm: {},
  ClickedConfirm: {},
  RequestedCloseConfirmDialog: {},
  SucceededSaveAddress: { created: Schema.Boolean, id: Schema.String },
  FailedSaveAddress: { message: Schema.String },
  ClickedMakePrimary: { id: Schema.String },
  SucceededMakePrimary: {},
  ClickedDelete: { id: Schema.String },
  SucceededDeleteAddress: { focus: Schema.NullOr(Schema.String) },
  FailedAddressAction: { message: Schema.String },
});

type Msg = typeof AddressPanelMessage.Type;

const AddButton = Html.ref("AddAddressButton", "button");
const AddressButton = Html.ref("AddressButton", "button");

type Loaded = {
  readonly mailboxes: readonly AdminAddress[];
  readonly domains: readonly string[];
  readonly unlistedDomains: readonly string[];
};

type Owner = ReturnType<typeof ownerOf>;

/** The owner's addresses, primary first. */
function ownAddresses(props: Props, all: readonly AdminAddress[]) {
  return all
    .filter((mailbox) =>
      props.owner === "person"
        ? mailbox.ownerUserId === props.ownerId
        : mailbox.teamId === props.ownerId
    )
    .toSorted((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
}

function loaded(queries: {
  readonly addresses: AsyncResult.AsyncResult<Loaded, unknown>;
}) {
  const addresses = keepLoaded(queries.addresses);

  return AsyncResult.isSuccess(addresses) ? addresses.value : null;
}

/** The owner's name, a team's handle, and whether the viewer may change the addresses. */
function ownerOf(
  props: Props,
  answer: AsyncResult.AsyncResult<
    {
      readonly users: readonly {
        readonly id: string;
        readonly name: string;
        readonly role: string;
        readonly permissions: readonly string[];
      }[];
      readonly teams: readonly {
        readonly id: string;
        readonly name: string;
        readonly slug: string;
      }[];
    },
    unknown
  >
) {
  const team = props.owner === "team";

  const directory = keepLoaded(answer);

  if (!AsyncResult.isSuccess(directory)) {
    return { name: "", slug: null, manageable: team };
  }

  if (team) {
    const found = directory.value.teams.find((t) => t.id === props.ownerId);

    return {
      name: found?.name ?? "",
      slug: found?.slug ?? null,
      manageable: true,
    };
  }

  const user = directory.value.users.find((u) => u.id === props.ownerId);

  return {
    name: user?.name ?? "",
    slug: null,
    manageable:
      user !== undefined &&
      userTargetRefusalReason(props.viewer, user) === null,
  };
}

const editForm = (model: Model, change: (form: AddressForm) => AddressForm) =>
  model.editing === null
    ? {}
    : {
        editing: { ...model.editing, form: change(model.editing.form) },
        error: null,
      };

/** Whether the address has a face in the mail app: a team inbox's emoji and colour. */
const hasFace = (props: Props, form: AddressForm) =>
  props.owner === "team" && form.delivery === "inbox";

/** Runs the save the form asks for: a new address, or only what changed. */
function saveCommand(
  props: Props,
  editing: Editing,
  domains: readonly string[]
) {
  const { form, opened } = editing;

  const onFailure = (cause: unknown) =>
    AddressPanelMessage.FailedSaveAddress({ message: failureText(cause) });

  if (editing.id === null) {
    const address = resolveAddress(editing.address, domains).address ?? "";

    return CreateAddress.make({
      payload: {
        address,
        displayName: form.displayName.trim(),
        ownerUserId: props.owner === "person" ? props.ownerId : null,
        teamId: props.owner === "team" ? props.ownerId : null,
        listPosting: form.listPosting,
        ...deliveryInput(form),
        ...(hasFace(props, form) && faceInput(form)),
      },
    }).pipe(
      Command.match({
        onSuccess: ({ mailboxId }) =>
          AddressPanelMessage.SucceededSaveAddress({
            created: true,
            id: mailboxId,
          }),
        onFailure,
      })
    );
  }

  const { id } = editing;

  // The delivery's fields go together.
  const deliveryChanged =
    form.delivery !== opened.delivery ||
    form.aliasOf !== opened.aliasOf ||
    form.forwardTo !== opened.forwardTo ||
    form.catchAll !== opened.catchAll;

  const delivery = deliveryInput(form);
  const face = faceInput(form);

  return UpdateAddress.make({
    params: { id },
    payload: {
      ...(form.displayName !== opened.displayName && {
        displayName: form.displayName.trim(),
      }),
      ...(form.listPosting !== opened.listPosting && {
        listPosting: form.listPosting,
      }),
      ...(deliveryChanged && delivery),
      // The face is a team inbox's: delivering elsewhere, it isn't shown or sent.
      ...(hasFace(props, form) &&
        form.icon !== opened.icon && { icon: face.icon }),
      ...(hasFace(props, form) &&
        form.color !== opened.color && { color: face.color }),
    },
  }).pipe(
    Command.match({
      onSuccess: () =>
        AddressPanelMessage.SucceededSaveAddress({ created: false, id }),
      onFailure,
    })
  );
}

/** Why a new address can't be created as typed. */
function newAddressError(state: DomainAddress, domains: readonly string[]) {
  const { address, refusal } = resolveAddress(state, domains);

  return (
    refusal ??
    (address !== null && !isValidExternalEmailAddress(address)
      ? "Use letters, numbers, hyphens and underscores, with single dots between them"
      : null)
  );
}

const sameForm = (a: AddressForm, b: AddressForm) =>
  Struct.keys(a).every((key) => a[key] === b[key]);

export const AddressPanelNoDeps = Html.component({
  name: "AddressPanel",
  props: AddressPanelProps,
  model: AddressPanelModel,
  message: AddressPanelMessage,
  queries: {
    addresses: {
      query: GetAddresses,
      args: () => ({}),
      onChange: () => AddressPanelMessage.OpenedAddressDialog(),
    },
    directory: { query: GetDirectory, args: () => ({}) },
  },
  restore: (model) => ({
    ...model,
    editing: null,
    confirming: null,
    saving: false,
  }),
}).make({
  init: () => ({
    open: null,
    editing: null,
    confirming: null,
    saving: false,
    error: null,
  }),
  onPropsChange: (props, previous) =>
    props.dialog === previous.dialog
      ? undefined
      : AddressPanelMessage.OpenedAddressDialog(),
  update: {
    ClickedAddress: ($, { id }) =>
      $.evolve({ open: $.model.open === id ? null : id }),
    // The address dialog is `?dialog=address:…`: Back closes it.
    ClickedAdd: ($) => $.run(StepDialog.make({ dialog: "address:new" })),
    ClickedEdit: ($, { id }) =>
      $.run(StepDialog.make({ dialog: `address:${id}` })),
    // Filled once per opening, from the address (or empty for a new one).
    OpenedAddressDialog: ($) => {
      const wanted = addressDialogOf($.props);
      const { editing } = $.model;

      if (wanted === undefined) {
        return editing === null ? $.model : $.evolve({ editing: null });
      }

      if (editing !== null && editing.id === wanted) return $.model;

      const mailbox =
        wanted === null
          ? null
          : loaded($.queries)?.mailboxes.find((m) => m.id === wanted);

      if (mailbox === undefined) return $.model;

      const form =
        mailbox === null
          ? addressForm(ownerOf($.props, $.queries.directory).name, null)
          : addressForm(mailbox.displayName, mailbox);

      return $.evolve({
        editing: {
          id: wanted,
          form,
          opened: form,
          address: emptyAddress,
          showErrors: false,
        },
        error: null,
      });
    },
    RequestedCloseAddressDialog: ($) =>
      $.model.saving ? $.model : $.run(StepDialog.make({ dialog: null })),
    UpdatedText: ($, { name, value }) =>
      $.evolve(editForm($.model, (form) => ({ ...form, [name]: value }))),
    PickedDelivery: ($, { delivery }) =>
      $.evolve(editForm($.model, (form) => ({ ...form, delivery }))),
    PickedListPosting: ($, { value }) =>
      $.evolve(editForm($.model, (form) => ({ ...form, listPosting: value }))),
    PickedAliasTarget: ($, { id }) =>
      $.evolve(
        editForm($.model, (form) => ({
          ...form,
          aliasOf: id === "" ? null : id,
        }))
      ),
    ToggledCatchAll: ($, { checked }) =>
      $.evolve(editForm($.model, (form) => ({ ...form, catchAll: checked }))),
    PickedIcon: ($, { icon }) =>
      $.evolve(editForm($.model, (form) => ({ ...form, icon }))),
    PickedColor: ($, { color }) =>
      $.evolve(editForm($.model, (form) => ({ ...form, color }))),
    ChangedNewAddress: ($, { value, settle }) =>
      $.model.editing === null
        ? $.model
        : $.evolve({
            editing: {
              ...$.model.editing,
              address: changeAddress(
                $.model.editing.address,
                value,
                settle,
                loaded($.queries)?.domains ?? []
              ),
            },
            error: null,
          }),
    BlurredNewAddress: ($) =>
      $.model.editing === null
        ? $.model
        : $.evolve({
            editing: {
              ...$.model.editing,
              address: settleAddress(
                $.model.editing.address,
                loaded($.queries)?.domains ?? []
              ),
            },
          }),
    PickedDomain: ($, { domain }) =>
      $.model.editing === null
        ? $.model
        : $.evolve({
            editing: {
              ...$.model.editing,
              address: pickDomain($.model.editing.address, domain),
            },
          }),
    SubmittedAddressForm: ($) => {
      const { editing } = $.model;

      if (editing === null || $.model.saving) return $.model;
      const domains = loaded($.queries)?.domains ?? [];
      const errors = addressFormErrors(editing.form);

      const refusal =
        editing.id === null ? newAddressError(editing.address, domains) : null;

      if (
        refusal !== null ||
        errors.displayName !== null ||
        errors.aliasOf !== null ||
        errors.forwardTo !== null ||
        errors.icon !== null
      ) {
        return $.evolve({ editing: { ...editing, showErrors: true } });
      }

      if (editing.id !== null && sameForm(editing.form, editing.opened)) {
        return $.run(StepDialog.make({ dialog: null }));
      }

      // Mail kept here stops showing once it delivers elsewhere: ask first.
      if (
        editing.opened.delivery === "inbox" &&
        editing.id !== null &&
        editing.form.delivery !== "inbox"
      ) {
        return $.evolve({ confirming: { _tag: "ChangeDelivery" } });
      }

      return $.evolve({ saving: true, error: null }).run(
        saveCommand($.props, editing, domains)
      );
    },
    ClickedConfirm: ($) => {
      const { confirming } = $.model;

      if (confirming === null || $.model.saving) return $.model;

      if (confirming._tag === "ChangeDelivery") {
        const { editing } = $.model;

        if (editing === null) return $.evolve({ confirming: null });

        return $.evolve({ confirming: null, saving: true, error: null }).run(
          saveCommand($.props, editing, loaded($.queries)?.domains ?? [])
        );
      }

      const ids = ownAddresses($.props, loaded($.queries)?.mailboxes ?? []).map(
        (mailbox) => mailbox.id
      );

      const index = ids.indexOf(confirming.id);
      const focus = ids[index + 1] ?? ids[index - 1] ?? null;

      return $.evolve({ saving: true }).run(
        DeleteAddress.make({ params: { id: confirming.id } }).pipe(
          Command.match({
            onSuccess: () =>
              AddressPanelMessage.SucceededDeleteAddress({ focus }),
            onFailure: (error) =>
              AddressPanelMessage.FailedAddressAction({
                message: failureText(error),
              }),
          })
        )
      );
    },
    RequestedCloseConfirmDialog: ($) =>
      $.model.saving ? $.model : $.evolve({ confirming: null }),
    SucceededSaveAddress: ($, { created, id }) =>
      $.evolve({
        saving: false,
        open: created ? id : $.model.open,
      })
        .run(StepDialog.make({ dialog: null }))
        .send(
          ToastProvider,
          addToast(
            "address",
            created ? "Address added" : "Address updated",
            "success"
          )
        ),
    FailedSaveAddress: ($, { message }) =>
      $.evolve({ saving: false, error: message }),
    ClickedMakePrimary: ($, { id }) =>
      $.run(
        MakePrimary.make({ params: { id } }).pipe(
          Command.match({
            onSuccess: () => AddressPanelMessage.SucceededMakePrimary(),
            onFailure: (error) =>
              AddressPanelMessage.FailedAddressAction({
                message: failureText(error),
              }),
          })
        )
      ),
    SucceededMakePrimary: ($) =>
      $.send(
        ToastProvider,
        addToast("address", "Primary mailbox updated", "success")
      ),
    ClickedDelete: ($, { id }) =>
      $.evolve({ confirming: { _tag: "Delete", id } }),
    // Focus was on the deleted address: it goes to the one beside it, or Add.
    SucceededDeleteAddress: ($, { focus }) =>
      $.evolve({ saving: false, confirming: null, open: null })
        .send(ToastProvider, addToast("address", "Address deleted", "success"))
        .run(
          HtmlCommand.focus(
            focus === null ? AddButton : AddressButton.at(focus),
            () => Component.noop
          )
        ),
    FailedAddressAction: ($, { message }) =>
      $.evolve({ saving: false, confirming: null }).send(
        ToastProvider,
        addToast("address", message, "error")
      ),
  },
  view: (h, model) => {
    const { props } = h;
    const person = props.owner === "person";
    const result = keepLoaded(h.queries.addresses);

    // People who can't manage these addresses see no panel, as before.
    if (AsyncResult.isFailure(result)) return h.div.attr("hidden", "");
    const data = loaded(h.queries);
    const owner = ownerOf(props, h.queries.directory);
    const mailboxes = data === null ? [] : ownAddresses(props, data.mailboxes);

    return h.section
      .class("card3 address-panel")
      .attr("aria-label", person ? "Mailboxes" : "Addresses")
      .children(
        CardHeader(h, {
          icon: Icon(h, Mail),
          title: person ? "Mailboxes" : "Addresses",
          detail: person
            ? "Mailboxes, aliases and forwards they own. The primary one is their sign-in."
            : "The team's shared inboxes, mailing lists, aliases and forwards.",
          // Its place is held while it loads: the heading beside it wraps on a phone.
          action:
            (data === null || owner.manageable) &&
            h.button
              .ref(AddButton)
              .class("btn btn-quiet btn-sm")
              .attr("type", "button")
              .disabled(data === null)
              .on("click", AddressPanelMessage.ClickedAdd())
              .children(Icon(h, Plus), "Add"),
        }),
        data === null
          ? LoadingRows(h, 2)
          : h.div.children(
              data.unlistedDomains.length > 0 &&
                unlistedNotice(h, data.unlistedDomains),
              mailboxes.length === 0
                ? h.p
                    .class("card-empty")
                    .children(
                      "No addresses yet.",
                      owner.manageable &&
                        (person
                          ? " Add a mailbox, an alias or a forward."
                          : " Add a shared inbox, a mailing list, an alias or a forward.")
                    )
                : h.ul.class("address-list").children(
                    mailboxes.map((mailbox) =>
                      addressItem(h, {
                        mailbox,
                        mailboxes,
                        props,
                        manageable: owner.manageable,
                        open:
                          model.open === mailbox.id ||
                          cardDialogOf(props) === mailbox.id,
                      })
                    )
                  )
            ),
        data !== null &&
          owner.manageable &&
          addressDialog(h, model, props, data, mailboxes, owner),
        confirmDialog(h, model, mailboxes, person ? owner.name : null)
      );
  },
});

/** Addresses on domains no longer listed keep working, but no new ones can go there. */
function unlistedNotice(h: Html.H<Msg>, domains: readonly string[]) {
  const one = domains.length === 1;

  return h.div.class("panel-banner").children(
    Banner(h, {
      title: `${domains.join(", ")} ${one ? "is" : "are"} no longer in domains.`,
      detail: `Addresses there keep working, but no new ones can be created. Add ${one ? "it" : "them"} back in alchemy.run.ts, or delete those addresses.`,
    })
  );
}

function addressItem(
  h: Html.H<Msg>,
  options: {
    readonly mailbox: AdminAddress;
    readonly mailboxes: readonly AdminAddress[];
    readonly props: Props;
    readonly manageable: boolean;
    readonly open: boolean;
  }
) {
  const { mailbox, mailboxes, props, manageable, open } = options;
  const id = `address-${mailbox.id}`;

  return h.li
    .key(mailbox.id)
    .class("address-item", open && "open")
    .children(
      h.button
        .ref(AddressButton.at(mailbox.id))
        .class("row address-row")
        .attrs({
          type: "button",
          "aria-expanded": open ? "true" : "false",
          "aria-controls": id,
        })
        .on("click", AddressPanelMessage.ClickedAddress({ id: mailbox.id }))
        .children(
          mailbox.kind === "shared" && mailbox.delivery === "inbox"
            ? MailboxFace(h, mailbox)
            : h.span
                .class("ic2")
                .children(Icon(h, deliveryIcon[mailbox.delivery])),
          h.span
            .class("grow")
            .children(
              h.b(mailbox.address),
              h.small(deliveryLabel(mailbox, mailboxes))
            ),
          h.span
            .class("row-trail")
            .children(
              mailbox.isPrimary
                ? Chip(h, "Primary", "blue")
                : mailbox.delivery !== "inbox" &&
                    Chip(h, deliveryBadge[mailbox.delivery]),
              h.span.class("chev").children(Icon(h, ChevronDown))
            )
        ),
      open &&
        h.div
          .id(id)
          .class("address-detail")
          .children(addressDetail(h, mailbox, mailboxes, props, manageable))
    );
}

/** A team inbox's face as the mail app shows it: its emoji or initials on its colour. */
function MailboxFace(
  h: Html.H<Msg>,
  mailbox: {
    readonly id: string;
    readonly displayName: string;
    readonly icon: string | null;
    readonly color: AdminAddress["color"];
  }
) {
  const face = faceOf(mailbox);

  return h.span
    .class("mbx-face", face.emoji && "emoji")
    .style({ background: face.background, color: face.color })
    .attr("aria-hidden", "true")
    .children(face.text);
}

/** What stands for "no icon" and "no color" among the choices. */
const INITIALS = "initials";
const AUTO = "auto";

/** A team inbox's icon and colour, with how the mail app will show them. */
function faceFields(
  h: Html.H<Msg>,
  options: {
    readonly form: AddressForm;
    /** The address's id, which picks its automatic colour; null for a new one. */
    readonly id: string | null;
    readonly iconError: string | null;
    readonly busy: boolean;
  }
) {
  const { form, iconError, busy } = options;
  const icon = form.icon.trim();
  // Auto's colour comes from the id, which a new address gets once saved.
  const unknownColor = options.id === null && form.color === null;

  return h.div.class("f mbx-face-fields").children(
    h.div.class("mbx-face-preview").children(
      MailboxFace(h, {
        id: options.id ?? "",
        displayName: form.displayName || "?",
        icon: icon === "" || iconError !== null ? null : icon,
        color: unknownColor ? "slate" : form.color,
      }),
      h.small(
        unknownColor
          ? "How the mailbox shows in Mail. Auto picks its color when it's saved."
          : "How the mailbox shows in Mail"
      )
    ),
    h.div.class("mbx-face-pick").children(
      h.span.class("l").id(h.id("icon")).children("Icon"),
      RadioGroup(h, {
        key: "icons",
        props: {
          // One typed below is none of these.
          value: icon === "" ? INITIALS : icon,
          items: [INITIALS, ...suggestedIcons].map((value) => ({ value })),
          disabled: busy,
        },
        onEmit: {
          Picked: ({ value }) =>
            AddressPanelMessage.PickedIcon({
              icon: value === INITIALS ? "" : value,
            }),
        },
        view: (group) =>
          group
            .root(
              h.div.class("mbx-emojis").attr("aria-labelledby", h.id("icon"))
            )
            .children(
              group
                .radio({
                  element: h.button.key(INITIALS).class("mbx-emoji none"),
                  value: INITIALS,
                })
                .children("Initials"),
              suggestedIcons.map((emoji) =>
                group
                  .radio({
                    element: h.button.key(emoji).class("mbx-emoji"),
                    value: emoji,
                  })
                  .children(emoji)
              )
            ),
      }),
      TextField(h, {
        key: "icon",
        label: "Or type an emoji",
        value: form.icon,
        error: iconError,
        disabled: busy,
        onUpdate: (value) =>
          AddressPanelMessage.UpdatedText({ name: "icon", value }),
      })
    ),
    h.div.class("mbx-face-pick").children(
      h.span.class("l").id(h.id("colour")).children("Color"),
      RadioGroup(h, {
        key: "colors",
        props: {
          value: form.color ?? AUTO,
          items: [AUTO, ...mailboxColors].map((value) => ({ value })),
          disabled: busy,
        },
        onEmit: {
          Picked: ({ value }) =>
            AddressPanelMessage.PickedColor({
              color: mailboxColors.find((color) => color === value) ?? null,
            }),
        },
        view: (group) =>
          group
            .root(
              h.div
                .class("mbx-swatches")
                .attr("aria-labelledby", h.id("colour"))
            )
            .children(
              group
                .radio({
                  element: h.button
                    .key(AUTO)
                    .class("mbx-swatch auto")
                    .attr("title", "Automatic"),
                  value: AUTO,
                })
                .children("Auto"),
              mailboxColors.map((color) =>
                group.radio({
                  element: h.button
                    .key(color)
                    .class("mbx-swatch")
                    .attrs({
                      "aria-label": mailboxPalette[color].label,
                      title: mailboxPalette[color].label,
                    })
                    .style({ "--swatch": mailboxPalette[color].background }),
                  value: color,
                })
              )
            ),
      })
    )
  );
}

function addressDetail(
  h: Html.H<Msg>,
  mailbox: AdminAddress,
  mailboxes: readonly AdminAddress[],
  props: Props,
  manageable: boolean
) {
  const person = props.owner === "person";
  const forwardTo = mailbox.forwardTo ?? [];

  const facts = Facts(h, [
    { label: "Display name", value: mailbox.displayName, half: true },
    {
      label: "Delivery",
      value:
        deliveryChoices[props.owner].find((c) => c.value === mailbox.delivery)
          ?.label ?? deliveryBadge[mailbox.delivery],
      half: true,
    },
    ...(mailbox.delivery === "list"
      ? [
          {
            label: "Who can write to it",
            value: `${listPostingCopy[mailbox.listPosting].label}. ${listPostingCopy[mailbox.listPosting].description}`,
          },
        ]
      : []),
    ...(mailbox.delivery === "alias"
      ? [
          {
            label: "Delivers into",
            value:
              mailboxes.find((other) => other.id === mailbox.aliasOf)
                ?.address ?? "Another address",
          },
        ]
      : []),
    ...(mailbox.delivery === "inbox" && mailbox.catchAll
      ? [
          {
            label: "Catch-all",
            value: `Also gets mail sent to addresses on ${mailbox.domain} that don't exist.`,
          },
        ]
      : []),
    ...(mailbox.delivery === "forward" && !manageable
      ? [{ label: "Forwards to", value: forwardTo.join(", ") }]
      : []),
  ]);

  // Its actions, forward checks and auto-reply are refused to this viewer.
  if (!manageable) return facts;

  return [
    facts,
    h.div.class("address-actions").children(
      h.button
        .class("btn btn-quiet btn-sm")
        .attr("type", "button")
        .on("click", AddressPanelMessage.ClickedEdit({ id: mailbox.id }))
        .children("Edit address"),
      person &&
        !mailbox.isPrimary &&
        mailbox.delivery === "inbox" &&
        h.button
          .class("btn btn-quiet btn-sm")
          .attr("type", "button")
          .on(
            "click",
            AddressPanelMessage.ClickedMakePrimary({ id: mailbox.id })
          )
          .children(Icon(h, Star), "Make primary"),
      !mailbox.isPrimary &&
        h.button
          .class("btn btn-quiet btn-sm link-danger")
          .attr("type", "button")
          .on("click", AddressPanelMessage.ClickedDelete({ id: mailbox.id }))
          .children(Icon(h, Trash2), "Delete")
    ),
    mailbox.delivery === "forward" &&
      forwardTo.length > 0 &&
      ForwardStatus(h, {
        key: `forward-${mailbox.id}-${forwardTo.join(",")}`,
        props: { mailboxId: mailbox.id },
      }),
    // Mailing lists copy mail to members; only shared inboxes send replies.
    !person &&
      mailbox.delivery === "inbox" &&
      SignatureCard(h, {
        key: `signature-${mailbox.id}`,
        props: {
          mailboxId: mailbox.id,
          label: `Signature for ${mailbox.address}`,
          placeholder: `{name}, ${mailbox.displayName}…`,
          title: "Signature",
          detail: `Added to messages sent from ${mailbox.address}. {name} becomes the sender's name. Without one, messages from here get no signature.`,
          dialog: props.dialog,
        },
      }),
    // An alias is answered by its target's auto-reply; a list's mail goes straight to members.
    mailbox.delivery === "inbox" &&
      AutoReplyCard(h, {
        key: `auto-reply-${mailbox.id}`,
        props: {
          mailboxId: mailbox.id,
          address: mailbox.address,
          title: "Auto-reply",
          dialog: props.dialog,
        },
      }),
  ];
}

function addressDialog(
  h: Html.H<Msg>,
  model: Model,
  props: Props,
  data: Loaded,
  mailboxes: readonly AdminAddress[],
  owner: Owner
) {
  const { editing } = model;

  const mailbox =
    editing?.id == null
      ? null
      : (mailboxes.find((candidate) => candidate.id === editing.id) ?? null);

  return FormDialog(h, {
    key: "address",
    open: editing !== null && addressDialogOf(props) !== undefined,
    title: mailbox === null ? "New address" : `Edit ${mailbox.address}`,
    submit: model.saving
      ? "Saving…"
      : mailbox === null
        ? "Add address"
        : "Save address",
    busy: model.saving,
    error: model.error,
    onSubmit: AddressPanelMessage.SubmittedAddressForm(),
    onCancel: AddressPanelMessage.RequestedCloseAddressDialog(),
    fields:
      editing === null
        ? h.div
        : addressFields(h, {
            editing,
            mailbox,
            mailboxes,
            props,
            domains: data.domains,
            owner,
            busy: model.saving,
          }),
  });
}

function addressFields(
  h: Html.H<Msg>,
  options: {
    readonly editing: Editing;
    readonly mailbox: AdminAddress | null;
    readonly mailboxes: readonly AdminAddress[];
    readonly props: Props;
    readonly domains: readonly string[];
    readonly owner: Owner;
    readonly busy: boolean;
  }
) {
  const { editing, mailbox, props, domains, busy } = options;
  const { form } = editing;

  const errors = editing.showErrors
    ? addressFormErrors(form)
    : { displayName: null, aliasOf: null, forwardTo: null, icon: null };

  const resolved = resolveAddress(editing.address, domains);

  const aliasTargets = options.mailboxes.filter(
    (other) => other.id !== mailbox?.id && isAliasTarget(other.delivery)
  );

  const domain =
    mailbox?.domain ??
    (resolved.address === null ? "" : (resolved.address.split("@")[1] ?? ""));

  // A primary address keeps its own mailbox; only the catch-all changes.
  const fixed = mailbox?.isPrimary === true;

  return h.div.class("rich-fields").children(
    mailbox === null
      ? DomainAddressField(h, {
          key: "address",
          label: "Address",
          state: editing.address,
          domains,
          error: editing.showErrors
            ? newAddressError(editing.address, domains)
            : null,
          placeholder: options.owner.slug ?? "name",
          disabled: busy,
          onChange: (value, settle) =>
            AddressPanelMessage.ChangedNewAddress({ value, settle }),
          onBlur: AddressPanelMessage.BlurredNewAddress(),
          onPickDomain: (picked) =>
            AddressPanelMessage.PickedDomain({ domain: picked }),
        })
      : null,
    TextField(h, {
      key: "display-name",
      label: "Display name",
      value: form.displayName,
      error: errors.displayName,
      disabled: busy,
      onUpdate: (value) =>
        AddressPanelMessage.UpdatedText({ name: "displayName", value }),
    }),
    hasFace(props, form) &&
      faceFields(h, { form, id: editing.id, iconError: errors.icon, busy }),
    !fixed &&
      h.div.class("f").children(
        h.span.class("l").id(h.id("delivery")).children("Delivery"),
        RadioGroup(h, {
          key: "delivery",
          props: {
            value: form.delivery,
            items: deliveryChoices[props.owner].map(({ value }) => ({
              value,
            })),
            disabled: busy,
          },
          onEmit: {
            Picked: ({ value }) => {
              const choice = deliveryChoices[props.owner].find(
                (item) => item.value === value
              );

              return (
                choice &&
                AddressPanelMessage.PickedDelivery({ delivery: choice.value })
              );
            },
          },
          view: (group) =>
            group
              .root(
                h.div
                  .class("choice-cards")
                  .attr("aria-labelledby", h.id("delivery"))
              )
              .children(
                deliveryChoices[props.owner].map((choice) =>
                  group
                    .radio({
                      element: h.button
                        .key(choice.value)
                        .class(
                          "choice",
                          form.delivery === choice.value && "on"
                        ),
                      value: choice.value,
                    })
                    .children(
                      Icon(h, choice.icon),
                      h.span.children(
                        h.b(choice.label),
                        h.small(choice.description)
                      )
                    )
                )
              ),
        })
      ),
    form.delivery === "list" &&
      h.div.class("f").children(
        h.label
          .class("l")
          .attr("for", "list-posting")
          .children("Who can write to it"),
        SelectField(h, {
          key: "list-posting",
          id: "list-posting",
          labelled: true,
          label: "Who can write to it",
          value: form.listPosting,
          disabled: busy,
          options: listPostingPolicies.map((policy) => [
            policy,
            listPostingCopy[policy].label,
          ]),
          onPick: (value) =>
            AddressPanelMessage.PickedListPosting({
              value: Schema.decodeUnknownSync(ListPosting)(value),
            }),
        }),
        h.span
          .class("help")
          .children(
            `${listPostingCopy[form.listPosting].description} Other senders get a bounce.`
          )
      ),
    form.delivery === "alias" &&
      h.div.class("f", errors.aliasOf !== null && "bad").children(
        h.label.class("l").attr("for", "alias-of").children("Delivers into"),
        SelectField(h, {
          key: "alias-of",
          id: "alias-of",
          labelled: true,
          label: "Delivers into",
          value: form.aliasOf ?? "",
          placeholder: "Choose an address",
          disabled: busy,
          invalid: errors.aliasOf !== null,
          options: aliasTargets.map((target) => [target.id, target.address]),
          onPick: (id) => AddressPanelMessage.PickedAliasTarget({ id }),
        }),
        errors.aliasOf === null
          ? h.span
              .class("help")
              .children("Replies to mail sent here come from this address.")
          : h.span.class("err").children(errors.aliasOf)
      ),
    form.delivery === "forward" &&
      TextField(h, {
        key: "forward-to",
        label: "Forward to",
        value: form.forwardTo,
        placeholder: "name@example.com, other@example.com",
        inputmode: "email",
        verbatim: true,
        error: errors.forwardTo,
        help: "Up to five outside addresses. Each gets an email to confirm it, and mail goes to it only once it's confirmed.",
        disabled: busy,
        onUpdate: (value) =>
          AddressPanelMessage.UpdatedText({ name: "forwardTo", value }),
      }),
    form.delivery === "inbox" &&
      domain !== "" &&
      SwitchRow(h, {
        id: "catch-all",
        label: `Catch-all for @${domain}`,
        detail: `Also gets mail sent to addresses on ${domain} that don't exist.`,
        checked: form.catchAll,
        disabled: busy,
        onToggle: (checked) => AddressPanelMessage.ToggledCatchAll({ checked }),
      })
  );
}

function confirmDialog(
  h: Html.H<Msg>,
  model: Model,
  mailboxes: readonly AdminAddress[],
  personName: string | null
) {
  const { confirming } = model;

  if (confirming?._tag === "Delete") {
    const mailbox = mailboxes.find((m) => m.id === confirming.id);

    return ConfirmDialog(h, {
      key: "confirm",
      open: mailbox !== undefined,
      title: `Delete ${mailbox?.address ?? "this address"}?`,
      detail:
        mailbox === undefined
          ? ""
          : deleteAddressCopy(
              mailbox,
              mailboxes.filter((other) => other.aliasOf === mailbox.id),
              personName
            ),
      confirm: "Delete address",
      danger: true,
      busy: model.saving,
      onConfirm: AddressPanelMessage.ClickedConfirm(),
      onCancel: AddressPanelMessage.RequestedCloseConfirmDialog(),
    });
  }

  const { editing } = model;
  const mailbox = mailboxes.find((m) => m.id === editing?.id);

  return ConfirmDialog(h, {
    key: "confirm",
    open: confirming?._tag === "ChangeDelivery",
    title: `Stop keeping mail at ${mailbox?.address ?? "this address"}?`,
    detail:
      editing?.form.delivery === "list"
        ? "New mail goes to each member's own mailbox, and the mail already here is no longer shown."
        : "New mail goes elsewhere, and the mail already here is no longer shown.",
    confirm: "Change delivery",
    busy: model.saving,
    onConfirm: AddressPanelMessage.ClickedConfirm(),
    onCancel: AddressPanelMessage.RequestedCloseConfirmDialog(),
  });
}

export const AddressPanel = AddressPanelNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetAddresses.layer,
      CreateAddress.layer,
      UpdateAddress.layer,
      MakePrimary.layer,
      DeleteAddress.layer,
      StepDialog.layer
    ).pipe(
      Layer.provideMerge(
        GetDirectory.layer.pipe(Layer.provide(CoreClient.layer))
      ),
      Layer.provide(MailClient.layer)
    )
  )
);
