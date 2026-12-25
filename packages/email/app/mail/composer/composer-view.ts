/**
 * How a composer looks: the reply box under a conversation, the compose
 * window (full screen on a phone) and its minimized chip.
 */
import { ConfirmDialog, Icon, moduleExtensions } from "@open-workspace/core/ui";
import { Effect, Queue, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import type { View } from "effect/ui";
import {
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  File as FileIcon,
  LoaderCircle,
  Minus,
  Paperclip,
  Reply,
  ReplyAll,
  Send,
  Signature,
  Trash2,
  Users,
  X,
} from "lucide";

import {
  forwardSubject,
  MAX_COMPOSER_TEXT_LENGTH,
} from "../../../shared/mail.ts";
import {
  RichTextEditor,
  richTextEditorProps,
} from "../../editor/rich-text-editor.ts";
import type {} from "../../extensions.ts";
import { MailDialog } from "../dialog.ts";
import { ActionMenu } from "../ui.ts";
import { FilesList, statusLine } from "./composer-files-view.ts";
import {
  ChipTitle,
  ComposerDef,
  ComposerMessage,
  MinimizeButton,
  openedReply,
  openMenu,
  recipientsOf,
  replyAction,
  ReplySection,
  ReplyToInput,
  ccValue,
  toValue,
  sending,
  uploadFailed,
  uploading,
} from "./composer-model.ts";
import type { ComposerMsg } from "./composer-model.ts";
import { RecipientField } from "./recipient-field.ts";
import type { RecipientFieldValue } from "./recipients.ts";

/** The phone's breakpoint, where the window covers the page (composer.css). */
const PHONE = "(max-width: 760px)";

/** The reader's bar over what scrolls, as in mail.css. */
const BAR_HEIGHT = 56;

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/**
 * The on-screen keyboard comes up over the reply being written: once it has,
 * the reply's end scrolls into what is left of the page, with the text and
 * Send. Where that is too little for both (a tablet on its side), the text.
 */
const KeepReplyInSight = Mount.make(
  "mail/KeepReplyInSight",
  { args: {} },
  (node: HTMLElement) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const view = node.ownerDocument.defaultView;
        const viewport = view?.visualViewport;
        let height = viewport?.height ?? 0;

        const follow = () => {
          const now = viewport?.height ?? 0;
          const shrank = now < height;
          height = now;

          // A window made smaller by hand isn't a keyboard.
          if (!shrank || !viewport || !view || view.innerHeight - now < 100) {
            return;
          }

          if (!node.querySelector('[contenteditable="true"]:focus')) return;

          const pane = node.closest(".mx-reader-pane")?.getBoundingClientRect();
          const room = viewport.offsetTop + now - (pane?.top ?? 0) - BAR_HEIGHT;

          node.scrollIntoView({
            block: node.offsetHeight > room ? "start" : "end",
          });
        };

        viewport?.addEventListener("resize", follow);

        return () => viewport?.removeEventListener("resize", follow);
      }),
      (stop) => Effect.sync(stop)
    ).pipe(Effect.as(Component.noop))
);

/**
 * Keys and focus around the window. Escape in it closes it (a field that
 * used Escape, such as an open suggestion list, keeps it). On a phone it
 * covers the page as a modal does: Tab goes round its own controls, never
 * out to the page behind it. (The dock gives focus back once it closes.)
 */
const KeepWindowFocus = Mount.makeStream(
  "mail/KeepWindowFocus",
  { args: {} },
  (node: HTMLElement) =>
    Stream.callback<"escape">((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const doc = node.ownerDocument;
          const view = doc.defaultView;
          const phone = view?.matchMedia(PHONE);

          const trapTab = (event: KeyboardEvent) => {
            if (event.key !== "Tab" || !phone?.matches) return;

            const focusable = [
              ...node.querySelectorAll<HTMLElement>(FOCUSABLE),
            ].filter((element) => element.getClientRects().length > 0);

            const first = focusable[0];
            const last = focusable.at(-1);

            if (!first || !last) return;
            const active = doc.activeElement;
            const inside = active !== null && node.contains(active);

            const wraps = event.shiftKey
              ? !inside || active === first
              : !inside || active === last;

            if (!wraps) return;
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
          };

          // On the window, last: after the app's own handlers had their say.
          const escape = (event: KeyboardEvent) => {
            if (
              event.key === "Escape" &&
              !event.defaultPrevented &&
              event.target instanceof Node &&
              node.contains(event.target)
            ) {
              Queue.offerUnsafe(queue, "escape");
            }
          };

          doc.addEventListener("keydown", trapTab, true);
          view?.addEventListener("keydown", escape);

          return () => {
            doc.removeEventListener("keydown", trapTab, true);
            view?.removeEventListener("keydown", escape);
          };
        }),
        (release) => Effect.sync(release)
      )
    )
);

const sourceIcons = {
  reply: Reply,
  reply_all: ReplyAll,
  reply_list: Users,
  continue: Send,
} as const;

export const composerView = ComposerDef.view((h, model) => {
  const { props } = h;
  const reply = props.presentation === "reply";

  // A reply to another message asked for this reply's place.
  const replacing =
    model.overlay?._tag === "ConfirmDiscard" && model.overlay.replacing;

  if (!reply && props.minimized) {
    return h.section
      .class("cx-chip-window")
      .attr("aria-label", "Minimized message composer")
      .children(
        h.button
          .ref(ChipTitle)
          .class("cx-chip-title")
          .attr("type", "button")
          .on("click", ComposerMessage.ClickedRestore())
          .children(model.subject || "New message"),
        h.button
          .class("mx-icon-btn")
          .attrs({
            type: "button",
            "aria-label": "Restore composer",
            title: "Restore",
          })
          .on("click", ComposerMessage.ClickedRestore())
          .children(Icon(h, ChevronUp)),
        h.button
          .class("mx-icon-btn")
          .attrs({
            type: "button",
            "aria-label": "Close composer",
            title: "Close",
          })
          .on("click", ComposerMessage.ClickedClose())
          .children(Icon(h, X))
      );
  }

  const busy = sending(model);
  const recipients = recipientsOf(props, model);

  const mailbox =
    props.mailboxes.find((m) => m.id === model.mailboxId) ?? props.mailbox;

  const sources = moduleExtensions("email.composerSources");
  const inserts = moduleExtensions("email.composerInserts");

  const addressesOf = (value: RecipientFieldValue) =>
    value.recipients.map((r) => r.address);

  // What the fields hold, while an address is half typed or they're too many too.
  const shownTo = [
    ...new Set(
      [toValue(props, model), ccValue(props, model)].flatMap(addressesOf)
    ),
  ];

  const status = statusLine(model, reply);

  const mismatch =
    (reply ? openedReply(props).source : model.forward)?.replyToMismatch ??
    null;

  const warn =
    mismatch &&
    [...shownTo, ...addressesOf(model.bcc)].some(
      (address) => address.toLowerCase() === mismatch.address
    );

  const action = replyAction(props, model.replyMode);

  const loading =
    model.status._tag === "Waiting" || model.status._tag === "Opening";

  const editor =
    model.status._tag === "Ready"
      ? RichTextEditor(h, {
          key: "body",
          props: richTextEditorProps({
            label: reply ? "Reply" : "Message body",
            placeholder: reply
              ? action?.mode === "reply_all"
                ? "Reply to everyone"
                : action?.to.length
                  ? `Reply to ${action.to.join(", ")}`
                  : "Write a reply"
              : "Write a message",
            readonly: busy,
            inserts: inserts.map(({ id, label }) => ({ id, label })),
          }),
          onEmit: {
            Changed: ({ text }) => ComposerMessage.ChangedBody({ text }),
            StartedEdit: () => ComposerMessage.StartedBodyEdit(),
            RequestedSend: () => ComposerMessage.ClickedSend(),
            RequestedInsertImage: () => ComposerMessage.RequestedToolbarImage(),
            RequestedInsert: ({ id }) =>
              ComposerMessage.RequestedToolbarInsert({ id }),
            DraggedFiles: ({ over }) =>
              ComposerMessage.ChangedDragging({ over }),
          },
        })
      : h.div
          .class("cx-loading")
          .children(
            model.status._tag === "Failed"
              ? h.p.attr("role", "alert").children(model.status.message)
              : h.span.class("cx-spin").children(Icon(h, LoaderCircle))
          );

  const fromDevice = ComposerMessage.PickedAttachSource({ id: "device" });

  // With nowhere else to attach from, the button opens the device's own picker.
  const attach = sources.length
    ? ActionMenu(h, {
        key: "attach",
        open: openMenu(model) === "attach",
        label: "Add attachments",
        icon: Paperclip,
        disabled: busy || loading,
        items: [
          { value: "device", label: "This device", icon: FileIcon },
          ...sources.map((source) => ({
            value: source.id,
            label: source.label,
            icon: source.icon,
          })),
        ],
        onOpen: ComposerMessage.RequestedOpenMenu({ menu: "attach" }),
        onClose: ComposerMessage.RequestedCloseMenu(),
        onPick: (value) => ComposerMessage.PickedAttachSource({ id: value }),
      })
    : h.button
        .class("mx-icon-btn")
        .attrs({
          type: "button",
          "aria-label": "Add attachments",
          title: "Add attachments",
        })
        .disabled(busy || loading)
        .on("click", fromDevice)
        .children(Icon(h, Paperclip));

  const footer = h.footer.class("cx-foot").children(
    h.button
      .class("btn btn-primary btn-sm cx-send", busy && "is-sending")
      .attrs({ type: "button" })
      .disabled(
        busy ||
          loading ||
          Boolean(recipients.error) ||
          uploading(model) ||
          uploadFailed(model) ||
          // Too long to send: the line below says so.
          model.bodyText.length > MAX_COMPOSER_TEXT_LENGTH
      )
      .on("click", ComposerMessage.ClickedSend())
      .children(Icon(h, busy ? LoaderCircle : Send), "Send"),
    attach,
    mailbox.signature &&
      h.button
        .class("mx-icon-btn")
        .attrs({
          type: "button",
          "aria-label": "Insert signature",
          title: "Insert signature",
        })
        .disabled(busy || loading)
        .on("click", ComposerMessage.ClickedInsertSignature())
        .children(Icon(h, Signature)),
    h.span
      .class(
        "cx-status",
        status.error && "is-error",
        status.hint && !recipients.feedback && "is-hint"
      )
      .attr("role", status.error ? "alert" : undefined)
      .children(
        status.error ? status.text : (recipients.feedback ?? status.text)
      ),
    reply &&
      h.button
        .class("mx-icon-btn")
        .attrs({
          type: "button",
          "aria-label": "Discard reply",
          title: "Discard reply",
        })
        .disabled(busy)
        .on("click", ComposerMessage.ClickedDiscard())
        .children(Icon(h, Trash2))
  );

  const recipientRow = (
    key: string,
    label: string,
    value: RecipientFieldValue,
    excluded: readonly string[],
    onChange: (value: RecipientFieldValue) => ComposerMsg,
    autofocus = false
  ) =>
    RecipientField(h, {
      key,
      props: {
        mailboxId: model.mailboxId,
        label,
        value,
        excluded,
        disabled: busy || loading,
        autofocus,
        focusOnMount: model.openedField === key,
      },
      onEmit: { Changed: ({ value: next }) => onChange(next) },
    });

  const ccShown = ccValue(props, model);

  const dialogs = [
    model.overlay?._tag === "Dialog" &&
      (() => {
        const dialog = model.overlay?._tag === "Dialog" ? model.overlay : null;

        if (!dialog) return null;

        const extensionDialog = <R>(
          title: string,
          body: View.Content<ComposerMsg, R>
        ) =>
          MailDialog(h, {
            key: "extension",
            open: true,
            title,
            onClose: ComposerMessage.RequestedCloseDialog(),
            body,
          });

        if (dialog.kind === "source") {
          const source = sources.find((s) => s.id === dialog.id);

          return source
            ? extensionDialog(
                source.label,
                source.view(h, {
                  pick: (files) => ComposerMessage.PickedSourceFiles({ files }),
                  close: ComposerMessage.RequestedCloseDialog(),
                })
              )
            : null;
        }

        const insert = inserts.find((s) => s.id === dialog.id);

        return insert
          ? extensionDialog(
              insert.label,
              insert.view(h, {
                insert: (content) => ComposerMessage.PickedInsert({ content }),
                close: ComposerMessage.RequestedCloseDialog(),
              })
            )
          : null;
      })(),
    ConfirmDialog(h, {
      key: "discard",
      open: model.overlay?._tag === "ConfirmDiscard",
      ...(replacing
        ? {
            title: "Discard your draft reply?",
            detail:
              "This conversation has one reply draft. Replying to another message deletes the one you started.",
            confirm: "Discard draft",
          }
        : {
            title: reply ? "Discard this reply?" : "Discard this draft?",
            detail: reply
              ? "The draft and any attachments will be deleted."
              : "The message you wrote and its attachments are deleted.",
            confirm: reply ? "Discard reply" : "Discard draft",
          }),
      danger: true,
      onConfirm: ComposerMessage.ConfirmedDiscard(),
      onCancel: ComposerMessage.RequestedCancelDiscard(),
    }),
  ];

  const warning =
    warn &&
    mismatch &&
    h.p
      .class("cx-warning")
      .attrs({ role: "note", "data-testid": "reply-to-warning" })
      .children(
        Icon(h, CornerUpLeft),
        h.span(
          "Replies go to ",
          h.b(mismatch.address),
          `, not the sender's domain${mismatch.fromDomain ? ` (${mismatch.fromDomain})` : ""}. Check the address before sending anything sensitive.`
        )
      );

  const dropOverlay =
    model.dragging &&
    h.div
      .class("cx-drop")
      .attr("aria-hidden", "true")
      .children("Drop images into the message · other files attach below");

  if (reply) {
    const { source, plan } = openedReply(props);

    return (
      h.section
        .ref(ReplySection)
        .class("cx-reply", model.dragging && "is-dragging")
        .attrs({ "aria-label": "Reply", "aria-busy": busy ? "true" : "false" })
        .onMount(KeepReplyInSight({}))
        // Files dropped anywhere on it are added; the text takes its own.
        .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
        .on("dragenter", () => ComposerMessage.ChangedDragging({ over: true }))
        .on("dragleave", () => ComposerMessage.ChangedDragging({ over: false }))
        .on("drop", ({ files }) => ComposerMessage.DroppedFiles({ files }))
        .children(
          dropOverlay,
          h.header.class("cx-reply-head").children(
            action &&
              ActionMenu(h, {
                key: "mode",
                open: openMenu(model) === "mode",
                label: "Reply mode",
                icon: sourceIcons[action.mode],
                text: action.label,
                triggerClass: "mx-icon-btn cx-mode",
                align: "start",
                heading: "Recipients from this message",
                items: plan.actions.map((candidate) => ({
                  value: candidate.mode,
                  label: `${candidate.label}: ${[...candidate.to, ...candidate.cc].join(", ")}`,
                  icon: sourceIcons[candidate.mode],
                })),
                onOpen: ComposerMessage.RequestedOpenMenu({ menu: "mode" }),
                onClose: ComposerMessage.RequestedCloseMenu(),
                onPick: (mode) => ComposerMessage.PickedReplyMode({ mode }),
              }),
            action?.mode === "reply_all" &&
              h.span.class("chip").children(`${shownTo.length} people`),
            h.span.class("cx-grow"),
            !model.showCc &&
              !ccShown.recipients.length &&
              h.button
                .key("cc")
                .class("cx-link")
                .attr("type", "button")
                .disabled(busy)
                .on("click", ComposerMessage.ClickedShowCc())
                .children("Cc"),
            !model.showBcc &&
              h.button
                .key("bcc")
                .class("cx-link")
                .attr("type", "button")
                .disabled(busy)
                .on("click", ComposerMessage.ClickedShowBcc())
                .children("Bcc")
          ),
          h.p.class("cx-replying").children(
            "Replying to ",
            // Each in its own direction: a Hebrew name doesn't turn the line.
            h.b
              .attr("dir", "auto")
              .children(source.fromName || source.fromAddress),
            h.span.attr("aria-hidden", "true").children(" · "),
            h.bdi(source.preview)
          ),
          warning,
          (model.showCc || ccShown.recipients.length > 0) &&
            recipientRow(
              "cc",
              "Cc",
              ccShown,
              [...(action?.to ?? []), ...addressesOf(model.bcc)],
              (value) => ComposerMessage.ChangedCc({ value })
            ),
          model.showBcc &&
            recipientRow(
              "bcc",
              "Bcc",
              model.bcc,
              [...(action?.to ?? []), ...addressesOf(ccShown)],
              (value) => ComposerMessage.ChangedBcc({ value })
            ),
          h.div.class("cx-body cx-reply-body").children(editor),
          FilesList(h, model, {
            remove: (id) => ComposerMessage.ClickedRemoveFile({ id }),
            retry: (id) => ComposerMessage.ClickedRetryFile({ id }),
            removeForwarded: (id) =>
              ComposerMessage.ClickedRemoveForwarded({ id }),
          }),
          footer,
          dialogs
        )
    );
  }

  const fromChoices = props.mailboxes.filter((m) => m.canSend);

  return (
    h.section
      .class("cx-window", model.dragging && "is-dragging")
      // Files dropped anywhere on it are added; the text takes its own.
      .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
      .on("dragenter", () => ComposerMessage.ChangedDragging({ over: true }))
      .on("dragleave", () => ComposerMessage.ChangedDragging({ over: false }))
      .on("drop", ({ files }) => ComposerMessage.DroppedFiles({ files }))
      .attrs({
        role: "dialog",
        "aria-label": "New message",
        "aria-busy": busy ? "true" : "false",
      })
      .onMount(
        KeepWindowFocus({}).pipe(
          Mount.map(() => ComposerMessage.PressedEscape())
        )
      )
      .children(
        dropOverlay,
        h.header.class("cx-head").children(
          h.div.class("cx-title").children(
            h.b(model.forward ? "Forward" : "New message"),
            fromChoices.length > 1 && !model.forward && !model.reopened
              ? ActionMenu(h, {
                  key: "from",
                  open: openMenu(model) === "from",
                  label: "Send from",
                  icon: ChevronDown,
                  text: `From ${mailbox.address}`,
                  triggerClass: "cx-from",
                  align: "start",
                  items: fromChoices.map((m) => ({
                    value: m.id,
                    label: m.displayName
                      ? `${m.displayName} <${m.address}>`
                      : m.address,
                  })),
                  onOpen: ComposerMessage.RequestedOpenMenu({ menu: "from" }),
                  onClose: ComposerMessage.RequestedCloseMenu(),
                  onPick: (mailboxId) =>
                    ComposerMessage.PickedFrom({ mailboxId }),
                })
              : h.span
                  .class("cx-from-text")
                  .children(`From ${model.fromAddress ?? mailbox.address}`)
          ),
          h.button
            .class("mx-icon-btn")
            .attrs({
              type: "button",
              "aria-label": "Discard draft",
              title: "Discard draft",
            })
            .disabled(busy)
            .on("click", ComposerMessage.ClickedDiscard())
            .children(Icon(h, Trash2)),
          h.button
            .ref(MinimizeButton)
            .class("mx-icon-btn cx-minimize")
            .attrs({
              type: "button",
              "aria-label": "Minimize composer",
              title: "Minimize",
            })
            .on("click", ComposerMessage.ClickedMinimize())
            .children(Icon(h, Minus)),
          h.button
            .class("mx-icon-btn")
            .attrs({
              type: "button",
              "aria-label": "Close composer",
              title: "Close",
            })
            .on("click", ComposerMessage.ClickedClose())
            .children(Icon(h, X))
        ),
        h.div.class("cx-fields").children(
          h.div.class("cx-row").children(
            recipientRow(
              "to",
              "To",
              model.to,
              [...addressesOf(model.cc), ...addressesOf(model.bcc)],
              (value) => ComposerMessage.ChangedTo({ value }),
              !model.reopened && model.to.recipients.length === 0
            ),
            h.span
              .class("cx-row-actions")
              .children(
                !model.showCc &&
                  h.button
                    .key("cc")
                    .class("cx-link")
                    .attr("type", "button")
                    .on("click", ComposerMessage.ClickedShowCc())
                    .children("Cc"),
                !model.showBcc &&
                  h.button
                    .key("bcc")
                    .class("cx-link")
                    .attr("type", "button")
                    .on("click", ComposerMessage.ClickedShowBcc())
                    .children("Bcc"),
                !model.showReplyTo &&
                  h.button
                    .key("reply-to")
                    .class("cx-link")
                    .attr("type", "button")
                    .on("click", ComposerMessage.ClickedShowReplyTo())
                    .children("Reply-to")
              )
          ),
          model.showCc &&
            recipientRow(
              "cc",
              "Cc",
              model.cc,
              [...addressesOf(model.to), ...addressesOf(model.bcc)],
              (value) => ComposerMessage.ChangedCc({ value })
            ),
          model.showBcc &&
            recipientRow(
              "bcc",
              "Bcc",
              model.bcc,
              [...addressesOf(model.to), ...addressesOf(model.cc)],
              (value) => ComposerMessage.ChangedBcc({ value })
            ),
          model.showReplyTo &&
            h.label.class("cx-field").children(
              h.span.class("cx-label").children("Reply-to"),
              h.input
                .ref(ReplyToInput)
                .class(
                  "cx-input",
                  recipients.issue === "replyTo" && "is-invalid"
                )
                .attrs({
                  type: "email",
                  "aria-label": "Reply-to address",
                  "aria-invalid":
                    recipients.issue === "replyTo" ? "true" : undefined,
                  placeholder: "name@example.com",
                })
                .disabled(busy)
                .value(model.replyTo)
                .on("input", ({ value }) =>
                  ComposerMessage.UpdatedReplyTo({ value })
                )
            ),
          h.label.class("cx-field cx-subject").children(
            h.span.class("cx-label").children("Subject"),
            h.input
              .class("cx-input")
              .attrs({
                type: "text",
                placeholder: "Subject",
                "aria-label": "Subject",
                dir: "auto",
                enterkeyhint: "next",
              })
              .attr("readonly", model.forward ? "" : undefined)
              .disabled(busy || loading)
              .value(
                model.forward && !model.subject
                  ? forwardSubject(model.forward.subject)
                  : model.subject
              )
              .on("input", ({ value }) =>
                ComposerMessage.UpdatedSubject({ value })
              )
              .on(
                "keydown",
                ({ key, composing, meta, ctrl }) =>
                  key === "Enter" && !composing && !meta && !ctrl
                    ? ComposerMessage.FinishedSubject()
                    : undefined,
                // Or the Enter lands in the text it moves to.
                { preventDefault: true }
              )
          )
        ),
        model.forward &&
          h.div
            .class("cx-forwarding")
            .children(
              h.p.children(
                h.b(
                  `Forwarding ${model.forward.fromName || model.forward.fromAddress}`
                )
              ),
              h.p
                .class("cx-forwarding-sub")
                .children(`${model.forward.subject} · ${model.forward.preview}`)
            ),
        warning,
        h.div.class("cx-body").children(editor),
        FilesList(h, model, {
          remove: (id) => ComposerMessage.ClickedRemoveFile({ id }),
          retry: (id) => ComposerMessage.ClickedRetryFile({ id }),
          removeForwarded: (id) =>
            ComposerMessage.ClickedRemoveForwarded({ id }),
        }),
        footer,
        dialogs
      )
  );
});
