import { Icon, moduleExtensions, verbatim } from "@open-workspace/core/ui";
/**
 * A recipient field (To, Cc, Bcc): chips for the addresses taken, the text
 * still being typed, and the mailbox's suggestions in a list under it.
 * Enter, Tab, comma or semicolon turns the text into chips; a pasted list
 * of addresses becomes chips at once; Backspace in an empty field removes
 * the last chip; Escape closes the list. The value belongs to the composer
 * (`value`, `Changed`).
 */
import { Effect, Option, Schema } from "effect";
import { HttpClient } from "effect/http";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, Renderer, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { X } from "lucide";

import type {} from "../../extensions.ts";
import { MailClient, MailError, toMailError } from "../api.ts";
import {
  normalizeComposerRecipient,
  parseComposerRecipients,
  RECIPIENT_SEPARATOR,
} from "./recipients.ts";
import type { ComposerRecipient, RecipientFieldValue } from "./recipients.ts";

const Recipient = Schema.Struct({
  address: Schema.String,
  name: Schema.NullOr(Schema.String),
});

export const RecipientValue = Schema.Struct({
  recipients: Schema.Array(Recipient),
  input: Schema.String,
});

/** GET /mailboxes/:id/recipient-suggestions: people this mailbox wrote with. */
export class SuggestRecipients extends Query.Service<SuggestRecipients>()(
  "mail/SuggestRecipients",
  {
    args: { mailboxId: Schema.String, q: Schema.String },
    success: Schema.Array(Recipient),
    error: MailError,
    staleTime: "1 minute",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;
      const http = yield* HttpClient.HttpClient;

      return ({ mailboxId, q }) => {
        const own = client.compose
          .recipientSuggestions({
            params: { id: mailboxId },
            query: { q, limit: 8 },
          })
          .pipe(
            Effect.map(({ suggestions }) => suggestions),
            Effect.mapError(toMailError)
          );

        // Other modules' (`email.recipientSources`): one that fails or is slow adds nothing.
        const others = Effect.forEach(
          moduleExtensions("email.recipientSources"),
          (source) =>
            source.search(q).pipe(
              Effect.provideService(HttpClient.HttpClient, http),
              Effect.timeout("2 seconds"),
              Effect.map((found) =>
                found.map((item) => ({
                  address: item.address,
                  name: item.name ?? null,
                }))
              ),
              Effect.orElseSucceed(() => [])
            ),
          { concurrency: "unbounded" }
        );

        return Effect.zipWith(
          own,
          others,
          (mail, extra) => [...mail, ...extra.flat()],
          {
            concurrent: true,
          }
        );
      };
    })
  );
}

export const RecipientFieldMessage = UiSchema.TaggedEnum({
  /** It was disabled (the composer opening) and can take input now. */
  BecameEnabled: {},
  FocusedField: {},
  BlurredField: {},
  UpdatedText: { value: Schema.String },
  PressedKey: { key: Schema.String },
  /** A paste the field took over; where it goes is read from the input next. */
  PastedList: { text: Schema.String },
  PastedText: { text: Schema.String, start: Schema.Number, end: Schema.Number },
  PickedSuggestion: { index: Schema.Number },
  HoveredSuggestion: { index: Schema.Number },
  ClickedRemoveChip: { address: Schema.String },
});

type Msg = typeof RecipientFieldMessage.Type;

export const RecipientFieldEvents = UiSchema.TaggedEnum({
  Changed: { value: RecipientValue },
});

const Input = Html.ref("RecipientInput", "input");

const focusInput = HtmlCommand.focus(Input, () => Component.noop);

/** The chips scroll in a box of their own: the last one, and the caret, stay in sight. */
const showInput = HtmlCommand.scrollIntoView(Input, () => Component.noop, {
  block: "nearest",
});

/**
 * The paste's place in the text: the input's selection, which the cancelled
 * paste left as it was, else the end.
 */
const ReadPasteSelection = Command.make(
  "mail/ReadPasteSelection",
  { args: { text: Schema.String, length: Schema.Number } },
  ({ text, length }) =>
    Effect.gen(function* () {
      const refs = yield* Renderer.Refs;
      const input = Option.getOrNull(yield* refs.lookup(Input));

      return RecipientFieldMessage.PastedText({
        text,
        start: input?.selectionStart ?? length,
        end: input?.selectionEnd ?? length,
      });
    })
);

const listId = (label: string) =>
  `rcpt-${label.toLowerCase().replaceAll(/\W+/gu, "-")}`;

export const RecipientField = Html.component({
  name: "RecipientField",
  props: Schema.Struct({
    mailboxId: Schema.String,
    label: Schema.String,
    value: RecipientValue,
    /** Addresses in the other fields: not suggested here. */
    excluded: Schema.Array(Schema.String),
    disabled: Schema.Boolean,
    /**
     * Takes focus when it's first enabled: a new composer mounts its fields
     * disabled while it opens. Not when it mounts enabled, as it does when a
     * minimized composer is restored and focus belongs elsewhere. A Command,
     * not the `autofocus` attribute, which browsers skip while something
     * else (the New message button) has focus.
     */
    autofocus: Schema.Boolean,
    /** Its button just opened it: it takes focus as it mounts. */
    focusOnMount: Schema.Boolean,
  }),
  model: Schema.Struct({
    focused: Schema.Boolean,
    /** Escape hid the list until the text changes. */
    dismissed: Schema.Boolean,
    highlighted: Schema.Number,
    invalid: Schema.Boolean,
    /** `autofocus` asked for focus and the field was disabled: it takes it when enabled. */
    focusPending: Schema.Boolean,
  }),
  message: RecipientFieldMessage,
  events: RecipientFieldEvents,
  queries: {
    suggestions: {
      query: SuggestRecipients,
      debounce: "150 millis",
      args: ({ props, model }) => {
        const q = props.value.input.trim();

        return model.focused && !props.disabled && q && !q.includes(",")
          ? { mailboxId: props.mailboxId, q }
          : undefined;
      },
    },
  },
  restore: (model) => ({ ...model, focused: false, focusPending: false }),
}).make({
  // Text left unfinished in a reopened draft is marked at once.
  init: ($) => {
    const model = {
      focused: false,
      dismissed: false,
      highlighted: -1,
      invalid:
        parseComposerRecipients($.props.value.input).invalidParts.length > 0,
      focusPending: $.props.autofocus && $.props.disabled,
    };

    return $.props.focusOnMount && !$.props.disabled
      ? $.set(model).run(Command.skipOnRestore(focusInput))
      : model;
  },
  onPropsChange: (props, previous) =>
    previous.disabled && !props.disabled
      ? RecipientFieldMessage.BecameEnabled()
      : undefined,
  update: ($, message: Msg) => {
    const { value } = $.props;

    const emit = (next: RecipientFieldValue, model = $.model) =>
      $.set(model).emit(RecipientFieldEvents.Changed({ value: next }));

    const listed = suggestionsOf(
      $.queries.suggestions,
      value,
      $.props.excluded
    );

    const taken = new Set([
      ...value.recipients.map((r) => r.address),
      ...$.props.excluded,
    ]);

    const add = (recipients: readonly ComposerRecipient[], model = $.model) => {
      const next = recipients.flatMap((recipient) => {
        const normalized = normalizeComposerRecipient(recipient);

        if (!normalized || taken.has(normalized.address)) return [];
        taken.add(normalized.address);

        return [normalized];
      });

      const added = emit(
        { recipients: [...value.recipients, ...next], input: "" },
        { ...model, invalid: false, highlighted: -1 }
      );

      return model.focused ? added.run(showInput) : added;
    };

    const commit = () => {
      const parsed = parseComposerRecipients(value.input);

      if (parsed.invalidParts.length) return $.evolve({ invalid: true });

      if (!parsed.recipients.length) return $.model;

      return add(parsed.recipients);
    };

    switch (message._tag) {
      case "BecameEnabled": {
        return $.model.focusPending
          ? $.evolve({ focusPending: false }).run(focusInput)
          : $.model;
      }

      case "FocusedField": {
        return $.evolve({ focused: true });
      }

      case "BlurredField": {
        const next = { ...$.model, focused: false, highlighted: -1 };

        if (!value.input.trim()) return $.set(next);
        const parsed = parseComposerRecipients(value.input);

        if (parsed.invalidParts.length || !parsed.recipients.length) {
          return $.set({ ...next, invalid: parsed.invalidParts.length > 0 });
        }

        return add(parsed.recipients, next);
      }

      case "UpdatedText": {
        return emit(
          { recipients: value.recipients, input: message.value },
          { ...$.model, invalid: false, dismissed: false, highlighted: -1 }
        );
      }

      case "PressedKey": {
        const open = !$.model.dismissed && listed.length > 0;

        switch (message.key) {
          case "ArrowDown": {
            return open
              ? $.evolve({
                  highlighted: Math.min(
                    listed.length - 1,
                    $.model.highlighted + 1
                  ),
                })
              : $.model;
          }

          case "ArrowUp": {
            return open
              ? $.evolve({ highlighted: Math.max(-1, $.model.highlighted - 1) })
              : $.model;
          }

          case "Escape": {
            return $.evolve({ dismissed: true, highlighted: -1 });
          }

          case "Backspace": {
            return value.input === "" && value.recipients.length
              ? emit({ recipients: value.recipients.slice(0, -1), input: "" })
              : $.model;
          }

          case "Enter": {
            const pick = listed[$.model.highlighted];

            if (open && pick) return add([pick]);
            const parsed = parseComposerRecipients(value.input);

            // A partial name picks the first suggestion.
            if (open && !parsed.recipients.length && listed[0]) {
              return add([listed[0]]);
            }

            return commit();
          }

          case "Tab":
          case ",":
          case ";": {
            return commit();
          }

          default: {
            return $.model;
          }
        }
      }

      case "PastedList": {
        return $.run(
          ReadPasteSelection.make({
            text: message.text,
            length: value.input.length,
          })
        );
      }

      case "PastedText": {
        const text =
          value.input.slice(0, message.start) +
          message.text +
          value.input.slice(message.end);

        const parsed = parseComposerRecipients(text);

        if (parsed.invalidParts.length || !parsed.recipients.length) {
          return emit(
            { recipients: value.recipients, input: text },
            { ...$.model, invalid: parsed.invalidParts.length > 0 }
          );
        }

        return add(parsed.recipients);
      }

      case "PickedSuggestion": {
        const pick = listed[message.index];

        return pick ? add([pick]) : $.model;
      }

      case "HoveredSuggestion": {
        return $.evolve({ highlighted: message.index });
      }

      case "ClickedRemoveChip": {
        return emit({
          recipients: value.recipients.filter(
            (r) => r.address !== message.address
          ),
          input: value.input,
        });
      }

      default: {
        return message satisfies never;
      }
    }
  },
  view: (h, model) => {
    const { label, value, disabled } = h.props;

    const listed = suggestionsOf(
      h.queries.suggestions,
      value,
      h.props.excluded
    );

    const open =
      model.focused && !model.dismissed && !disabled && listed.length > 0;

    const id = listId(label);

    return h.div
      .class("cx-field", model.invalid && "is-invalid")
      .on("focusin", RecipientFieldMessage.FocusedField())
      .on("focusout", ({ within }) =>
        within ? undefined : RecipientFieldMessage.BlurredField()
      )
      .children(
        h.label.class("cx-label").attr("for", `${id}-input`).children(label),
        h.div.class("cx-chips").children(
          value.recipients.map((recipient) =>
            h.span
              .key(recipient.address)
              .class("cx-chip")
              .attr("title", recipient.address)
              .children(
                h.span
                  .class("cx-chip-text")
                  .children(recipient.name || recipient.address),
                h.button
                  .class("cx-chip-x")
                  .attrs({
                    type: "button",
                    "aria-label": `Remove ${recipient.address}`,
                    tabindex: "-1",
                  })
                  .disabled(disabled)
                  .on(
                    "click",
                    RecipientFieldMessage.ClickedRemoveChip({
                      address: recipient.address,
                    })
                  )
                  .children(Icon(h, X))
              )
          ),
          h.input
            .ref(Input)
            .id(`${id}-input`)
            .class("cx-input", value.input === "" && "is-empty")
            .attrs({
              type: "text",
              role: "combobox",
              autocomplete: "off",
              inputmode: "email",
              ...verbatim,
              "aria-label": `${label} recipients`,
              "aria-expanded": open ? "true" : "false",
              "aria-controls": `${id}-list`,
              "aria-autocomplete": "list",
              "aria-invalid": model.invalid ? "true" : undefined,
              "aria-activedescendant":
                open && model.highlighted >= 0
                  ? `${id}-opt-${model.highlighted}`
                  : undefined,
              placeholder: value.recipients.length ? "" : "name@example.com",
            })
            .disabled(disabled)
            .value(value.input)
            .on("input", ({ value: text }) =>
              RECIPIENT_SEPARATOR.test(text) &&
              /[,;\n]\s*$/u.test(text) &&
              (text.match(/"/gu)?.length ?? 0) % 2 === 0
                ? RecipientFieldMessage.PastedText({
                    text,
                    start: 0,
                    end: value.input.length,
                  })
                : RecipientFieldMessage.UpdatedText({ value: text })
            )
            .on(
              "keydown",
              ({ key, selectionStart }) => {
                if (key === "Enter" || key === "Escape") {
                  if (key === "Escape" && !open) return undefined;

                  if (key === "Enter" && !open && !value.input.trim()) {
                    return undefined;
                  }

                  return RecipientFieldMessage.PressedKey({ key });
                }

                if ((key === "ArrowDown" || key === "ArrowUp") && open) {
                  return RecipientFieldMessage.PressedKey({ key });
                }

                if ((key === "," || key === ";") && value.input.trim()) {
                  // Inside a quoted name ("Smith, Ann") a comma is part of the name.
                  if ((value.input.match(/"/gu)?.length ?? 0) % 2 === 1) {
                    return undefined;
                  }

                  return RecipientFieldMessage.PressedKey({ key });
                }

                if (
                  key === "Backspace" &&
                  value.input === "" &&
                  selectionStart === 0 &&
                  value.recipients.length
                ) {
                  return RecipientFieldMessage.PressedKey({ key });
                }

                return undefined;
              },
              { preventDefault: true }
            )
            .on(
              "paste",
              ({ text }) =>
                RECIPIENT_SEPARATOR.test(text)
                  ? RecipientFieldMessage.PastedList({ text })
                  : undefined,
              { preventDefault: true }
            )
        ),
        h.ul
          .id(`${id}-list`)
          .class("cx-suggest")
          .attrs({ role: "listbox", "aria-label": `${label} suggestions` })
          .attr("hidden", open ? undefined : "")
          .children(
            listed.map((recipient, index) =>
              h.li
                .key(recipient.address)
                .id(`${id}-opt-${index}`)
                .class("cx-option", index === model.highlighted && "is-active")
                .attrs({
                  role: "option",
                  "aria-selected":
                    index === model.highlighted ? "true" : "false",
                })
                .on(
                  "pointerdown",
                  RecipientFieldMessage.PickedSuggestion({ index }),
                  { preventDefault: true }
                )
                .on(
                  "pointerenter",
                  RecipientFieldMessage.HoveredSuggestion({ index })
                )
                .children(
                  h.b(recipient.name || recipient.address),
                  recipient.name ? h.span(recipient.address) : null
                )
            )
          )
      );
  },
});

/** The suggestions to list: each address once, none already taken or in another field. */
function suggestionsOf(
  result: AsyncResult.AsyncResult<readonly ComposerRecipient[], MailError>,
  value: RecipientFieldValue,
  excluded: readonly string[]
) {
  if (!AsyncResult.isSuccess(result) || !value.input.trim()) return [];

  // Each address once, whatever its case.
  const taken = new Set(
    [...value.recipients.map((r) => r.address), ...excluded].map((a) =>
      a.toLowerCase()
    )
  );

  return result.value.flatMap((suggestion) => {
    const normalized = normalizeComposerRecipient(suggestion);
    const key = normalized?.address.toLowerCase();

    if (!normalized || !key || taken.has(key)) return [];
    taken.add(key);

    return [normalized];
  });
}
