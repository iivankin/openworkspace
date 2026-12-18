import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { Form, FormFocusInvalid } from "effect/ui/kit";
import { KeyRound } from "lucide";

import { Icon } from "../components/icon.ts";
import { CoreClient } from "../services/core-client.ts";
import {
  AppEntry,
  GetBootstrap,
  SessionTag,
} from "../session/get-bootstrap.ts";
import { Passkeys } from "../session/passkeys.ts";
import {
  changeAddress,
  DomainAddress,
  DomainAddressField,
  emptyAddress,
  pickDomain,
  resolveAddress,
  settleAddress,
} from "../ui/domain-address-field.ts";
import { TextField } from "../ui/text-field.ts";
import {
  AccessAlert,
  AccessCard,
  AccessHeading,
  accessFailure,
  DemoOption,
} from "./access-card.ts";

const { Rule } = Validation;

export const SetupValidation = Validation.make(
  {
    name: {
      required: "Enter your full name",
      rules: [
        Rule.minLength(2, "Enter at least 2 characters"),
        Rule.maxLength(80, "Use at most 80 characters"),
      ],
    },
  },
  { mode: "onBlur" }
);

export const SetupMessage = UiSchema.TaggedEnum({
  UpdatedName: { value: Schema.String },
  BlurredName: {},
  UpdatedAddress: { value: Schema.String, settle: Schema.Boolean },
  BlurredAddress: {},
  PickedDomain: { domain: Schema.String },
  SubmittedSetupForm: {},
  ClickedDemo: {},
  SucceededCreateWorkspace: {},
  FailedCreateWorkspace: { message: Schema.String },
});

/**
 * Creates the first administrator: with a passkey (options, the browser's
 * prompt, verify) or, on a local stack, the demo without one. Signs them
 * in, so the session refreshes and the app opens.
 */
export class CreateWorkspace extends Command.Service<CreateWorkspace>()(
  "access/CreateWorkspace",
  {
    args: { name: Schema.String, email: Schema.String, demo: Schema.Boolean },
    success: SetupMessage,
    invalidates: () => [SessionTag],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* CoreClient;
      const passkeys = yield* Passkeys;

      return ({ name, email, demo }) =>
        (demo
          ? client.access.mockBootstrap({ payload: { name, email } })
          : Effect.gen(function* () {
              const begin = yield* client.access.bootstrapOptions({
                payload: { name, email },
              });

              const response = yield* passkeys.register(begin);

              return yield* client.access.bootstrapVerify({
                payload: {
                  challengeId: begin.challengeId,
                  response,
                },
              });
            })
        ).pipe(
          Effect.match({
            onSuccess: () => SetupMessage.SucceededCreateWorkspace(),
            onFailure: (error) =>
              SetupMessage.FailedCreateWorkspace({
                message: accessFailure(error),
              }),
          })
        );
    })
  );
}

const SetupFormRef = Html.ref("SetupForm", "form");

export const SetupFormNoDeps = Html.component({
  name: "SetupForm",
  props: Schema.Struct({
    logoUrl: Schema.NullOr(Schema.String),
    entry: AppEntry,
  }),
  model: Schema.Struct({
    form: SetupValidation.State,
    address: DomainAddress,
    /** A submit was tried: the address says what's missing too. */
    tried: Schema.Boolean,
    submitting: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: SetupMessage,
  queries: {
    // The entry App watches: the setup domains and whether the demo is allowed.
    bootstrap: {
      query: GetBootstrap,
      args: ({ props }) => ({ query: props.entry }),
    },
  },
  restore: (model) => ({ ...model, submitting: false, error: null }),
}).make({
  init: () => ({
    form: SetupValidation.init({ name: "" }),
    address: emptyAddress,
    tried: false,
    submitting: false,
    error: null,
  }),
  update: ($, message) => {
    const domains = AsyncResult.isSuccess($.queries.bootstrap)
      ? $.queries.bootstrap.value.setupDomains
      : [];

    const submit = (demo: boolean) => {
      if ($.model.submitting) return $.model;
      const form = SetupValidation.submit($.model.form);
      const name = SetupValidation.validate(form).value;
      const { address } = resolveAddress($.model.address, domains);

      if (Option.isNone(name) || address === null) {
        return $.evolve({ form, tried: true }).run(
          FormFocusInvalid.make({ ref: SetupFormRef })
        );
      }

      return $.evolve({ form, tried: true, submitting: true, error: null }).run(
        CreateWorkspace.make({
          name: name.value.name.trim(),
          email: address,
          demo,
        })
      );
    };

    return SetupMessage.match(message, {
      UpdatedName: ({ value }) =>
        $.evolve({
          form: (form) => SetupValidation.change(form, "name", value),
        }),
      BlurredName: () =>
        $.evolve({ form: (form) => SetupValidation.blur(form, "name") }),
      UpdatedAddress: ({ value, settle }) =>
        $.evolve({
          address: (address) => changeAddress(address, value, settle, domains),
        }),
      BlurredAddress: () =>
        $.evolve({ address: (address) => settleAddress(address, domains) }),
      PickedDomain: ({ domain }) =>
        $.evolve({ address: (address) => pickDomain(address, domain) }),
      SubmittedSetupForm: () => submit(false),
      ClickedDemo: () => submit(true),
      // The session refreshes and the app replaces this screen.
      SucceededCreateWorkspace: () => $.model,
      FailedCreateWorkspace: ({ message: failure }) =>
        $.evolve({ submitting: false, error: failure }),
    });
  },
  head: () => [Head.title("Set up your workspace")],
  view: (h, model) => {
    const boot = AsyncResult.isSuccess(h.queries.bootstrap)
      ? h.queries.bootstrap.value
      : null;

    const domains = boot?.setupDomains ?? [];
    const validated = SetupValidation.validate(model.form);

    const refusal = model.tried
      ? resolveAddress(model.address, domains).refusal
      : null;

    const busy = model.submitting;

    return AccessCard(h, {
      logoUrl: h.props.logoUrl,
      footnote:
        "Your browser saves a passkey for this workspace. There is no password.",
      body: [
        AccessHeading(
          h,
          "Set up your workspace",
          "Create the first administrator. You'll invite people and manage the workspace from this account."
        ),
        Form(h, {
          onEmit: { Submitted: () => SetupMessage.SubmittedSetupForm() },
          view: (form) =>
            form
              .root(
                h.form
                  .ref(SetupFormRef)
                  .class("access-form")
                  .attr("aria-label", "Set up your workspace")
              )
              .children(
                TextField(h, {
                  key: "name",
                  label: "Full name",
                  value: model.form.values.name,
                  field: validated.fields.name,
                  autocomplete: "name",
                  disabled: busy,
                  onUpdate: (value) => SetupMessage.UpdatedName({ value }),
                  onBlur: SetupMessage.BlurredName(),
                }),
                DomainAddressField(h, {
                  key: "email",
                  label: "Email address",
                  state: model.address,
                  domains,
                  error: refusal,
                  help: "What you sign in with.",
                  placeholder: "you",
                  disabled: busy,
                  onChange: (value, settle) =>
                    SetupMessage.UpdatedAddress({ value, settle }),
                  onBlur: SetupMessage.BlurredAddress(),
                  onPickDomain: (domain) =>
                    SetupMessage.PickedDomain({ domain }),
                }),
                h.button
                  .class("btn btn-primary btn-wide")
                  .attr("type", "submit")
                  .disabled(busy)
                  .children(
                    Icon(h, KeyRound),
                    busy && h.isRunning(CreateWorkspace)
                      ? "Waiting for your passkey…"
                      : "Create with passkey"
                  ),
                boot?.mockAuthEnabled === true &&
                  DemoOption(
                    h,
                    h.button
                      .class("btn btn-quiet btn-wide")
                      .attr("type", "button")
                      .disabled(busy)
                      .on("click", SetupMessage.ClickedDemo())
                      .children("Create local demo without passkey")
                  ),
                model.error !== null && AccessAlert(h, model.error)
              ),
        }),
      ],
    });
  },
});

export const SetupForm = SetupFormNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(CreateWorkspace.layer, GetBootstrap.layer).pipe(
      Layer.provide([CoreClient.layer, Passkeys.layerBrowser])
    )
  )
);
