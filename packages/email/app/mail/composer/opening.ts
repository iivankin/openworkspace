/**
 * How a composer opens: the reply and forward facts it shows, the draft or
 * signature it starts from, and `PrepareComposer`, which loads them and
 * starts its editor on its files.
 */
import { Context, Effect, Layer, Option, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";

import { SavedDraft } from "../../../shared/api/groups/compose.ts";
import type { ForwardSource } from "../../../shared/api/groups/compose.ts";
import { Mailbox } from "../../../shared/api/mail-schemas.ts";
import type { MessageDetail } from "../../../shared/api/mail-schemas.ts";
import {
  EMAIL_SERVICE_MAX_BYTES,
  forwardSubject,
  replyActionModes,
} from "../../../shared/mail.ts";
import { normalizedContentId } from "../../../shared/rich-content.ts";
import { signatureHtmlWithName } from "../../../shared/signature.ts";
import { EditorSession } from "../../editor/editor-session.ts";
import type { ComposerContent } from "../../editor/engine.ts";
import { inertBody } from "../../editor/parse/html.ts";
import {
  signatureImageUrl,
  storedImagesHtml,
} from "../../settings/rich-content.ts";
import { MailClient, toMailError } from "../api.ts";
import { admit, ComposerFiles, emptyFiles, projection } from "./files.ts";
import type { ComposerFile, ForwardedFile } from "./files.ts";
import { ComposerUploads } from "./uploads.ts";

export const ReplyMode = Schema.Literals(replyActionModes);

export type ReplyMode = typeof ReplyMode.Type;

export const ReplyAction = Schema.Struct({
  mode: ReplyMode,
  label: Schema.String,
  to: Schema.Array(Schema.String),
  cc: Schema.Array(Schema.String),
  bcc: Schema.optional(Schema.Array(Schema.String)),
});

export type ReplyAction = typeof ReplyAction.Type;

export const ReplyPlan = Schema.Struct({
  defaultMode: ReplyMode,
  actions: Schema.Array(ReplyAction),
});

export type ReplyPlan = typeof ReplyPlan.Type;

/** What replies would reach instead of the sender's domain (a fraud pattern). */
export const ReplyToMismatch = Schema.NullOr(
  Schema.Struct({ address: Schema.String, fromDomain: Schema.String })
);

export type ReplyToMismatch = typeof ReplyToMismatch.Type;

/** The message a reply or forward is written to, as the composer shows it. */
export const SourceMessage = Schema.Struct({
  id: Schema.String,
  conversationId: Schema.String,
  subject: Schema.String,
  fromAddress: Schema.String,
  fromName: Schema.NullOr(Schema.String),
  preview: Schema.String,
  replyToMismatch: ReplyToMismatch,
  /** A forwarded message's files, all of which a new forward starts with. */
  attachmentCount: Schema.optional(Schema.Number),
});

export type SourceMessage = typeof SourceMessage.Type;

type SharedContentOf = Awaited<
  ReturnType<typeof import("@open-workspace/core/ui").takeSharedContent>
>;

/** A message with its sender and its `security` (unparsed JSON from the API). */
type SecuredMessage = Pick<MessageDetail, "fromAddress" | "security">;

const hasReplyToMismatch = Schema.is(
  Schema.Struct({ replyToMismatch: Schema.Struct({ address: Schema.String }) })
);

const hasFromDomain = Schema.is(Schema.Struct({ fromDomain: Schema.String }));

/** The reply-to-elsewhere warning's facts from a message's `security`. */
export function replyToMismatchOf(message: SecuredMessage) {
  const { security } = message;

  if (!hasReplyToMismatch(security)) return null;

  return {
    address: security.replyToMismatch.address.toLowerCase(),
    fromDomain: hasFromDomain(security)
      ? security.fromDomain
      : (message.fromAddress.split("@").at(-1) ?? ""),
  };
}

/** How a composer opens. */
export const Opening = UiSchema.TaggedEnum({
  /**
   * A new message; `shared`: what the OS share sheet sent is waiting for it.
   * `reopened`: opened again (Back and Forward, coming back to Mail), so it
   * shows what was saved under its id meanwhile, if anything.
   */
  New: { shared: Schema.Boolean, reopened: Schema.Boolean },
  /** A saved draft (new message, forward, or a reply reopened). */
  Draft: {},
  /**
   * A forward of `messageId`. `reopened` (as `New`'s): it shows what was
   * saved under its id meanwhile, or starts the forward afresh.
   */
  Forward: { messageId: Schema.String, reopened: Schema.Boolean },
  Reply: {
    source: SourceMessage,
    plan: ReplyPlan,
    mode: ReplyMode,
    /** A saved reply draft to reopen. */
    saved: Schema.Boolean,
    /** That draft as the conversation's page holds it: it opens with that, unasked. */
    draft: Schema.optionalKey(Schema.Unknown),
    /** Opened again (as `New`'s): shows what was saved meanwhile, if anything. */
    reopened: Schema.Boolean,
  },
});

export type Opening = typeof Opening.Type;

/**
 * Whether it opens a draft saved under its id, which a write still with the
 * outbox (its last composer just left) may be changing: it loads once that
 * lands. A new message, reply or forward has a fresh id with nothing saved.
 */
export const loadsSaved = (opening: Opening) =>
  opening._tag === "Draft" ||
  (opening._tag === "Reply" && (opening.saved || opening.reopened)) ||
  (opening._tag === "New" && opening.reopened);

/** What a composer opened with. */
export const Prepared = Schema.Struct({
  mailboxId: Schema.String,
  to: Schema.Array(Schema.String),
  cc: Schema.Array(Schema.String),
  bcc: Schema.Array(Schema.String),
  replyTo: Schema.String,
  subject: Schema.String,
  replyMode: Schema.NullOr(ReplyMode),
  /** The text it opened with (the signature): holding only this, it is blank. */
  openingText: Schema.String,
  /** A reopened draft: it counts as written, and it exists. */
  reopened: Schema.Boolean,
  forward: Schema.NullOr(SourceMessage),
  /** Where it is sent from, for a reopened reply or forward. */
  fromAddress: Schema.NullOr(Schema.String),
  /** The saved draft's version it opened with; 0 when there is none. */
  version: Schema.Number,
  /** A reopened draft's files, a forward's, and what was shared, uploading. */
  files: ComposerFiles,
  /** Why shared files weren't taken. */
  notice: Schema.NullOr(Schema.String),
});

export type Prepared = typeof Prepared.Type;

export const PrepareOutcome = UiSchema.TaggedEnum({
  Prepared: { prepared: Prepared },
  FailedPrepare: { message: Schema.String },
  /** Opened again, it had nothing saved (or was sent or discarded): nothing to show. */
  NothingSaved: {},
});

export type PrepareOutcome = typeof PrepareOutcome.Type;

/**
 * What a new message (`new`) or a reply or forward (`reply`) from `mailbox`
 * opens with: an empty line, then the signature that applies with `{name}`
 * filled in. Empty when there is none or it is switched off.
 */
export function messageSignatureHtml(
  mailbox: Pick<Mailbox, "signature">,
  kind: "new" | "reply",
  senderName: string
) {
  const { signature } = mailbox;

  if (
    !signature ||
    !(kind === "new" ? signature.useOnNew : signature.useOnReply)
  ) {
    return "";
  }

  return `<p></p>${signatureBlockHtml(mailbox, senderName)}`;
}

/** The signature a message opens with from `mailbox`, without the line above it. */
export const openingSignatureHtml = (
  ...message: Parameters<typeof messageSignatureHtml>
) => messageSignatureHtml(...message).replace("<p></p>", "");

/** The mailbox's signature as editor content, its images shown from where they are stored. */
export function signatureBlockHtml(
  mailbox: Pick<Mailbox, "signature">,
  senderName: string
) {
  const { signature } = mailbox;

  if (!signature) return "";

  return storedImagesHtml(
    signatureHtmlWithName(signature.html, senderName),
    signature.ownerId,
    (contentId) => signatureImageUrl(signature.ownerId, contentId)
  );
}

function textHtml(text: string) {
  const doc = new DOMParser().parseFromString("", "text/html");

  for (const block of text.split(/\r?\n\s*\r?\n/u)) {
    const paragraph = doc.createElement("p");
    block.split(/\r?\n/u).forEach((line, index) => {
      if (index > 0) paragraph.appendChild(doc.createElement("br"));
      paragraph.appendChild(doc.createTextNode(line));
    });
    doc.body.appendChild(paragraph);
  }

  return doc.body.innerHTML;
}

/**
 * A reopened draft's editor HTML: the signature images it kept as its own
 * files become ordinary inline images of those files. A mail app's draft has
 * no editor HTML: its cid: images are matched to uploads, text becomes paragraphs.
 */
export function restoredDraftHtml(draft: SavedDraft) {
  const body = inertBody(
    draft.editorHtml ?? draft.bodyHtml ?? textHtml(draft.bodyText)
  );

  for (const image of body.querySelectorAll<HTMLImageElement>(
    'img[data-stored-owner], img[src^="cid:" i]'
  )) {
    const contentId =
      image.dataset["cid"] ??
      (image.getAttribute("src") ?? "").replace(/^cid:/iu, "");

    const owner = image.dataset["storedOwner"];

    const copy = draft.attachments.find((file) =>
      owner === undefined
        ? file.disposition === "inline" &&
          file.contentId !== null &&
          normalizedContentId(file.contentId) === normalizedContentId(contentId)
        : file.storedImage?.ownerId === owner &&
          file.storedImage.contentId === contentId
    );

    if (!copy) {
      image.remove();
      continue;
    }

    const asset = body.ownerDocument.createElement("span");
    asset.dataset["composerAsset"] = copy.assetId;
    asset.dataset["composerAssetIntent"] = "inline";
    image.replaceWith(asset);
  }

  return body.innerHTML;
}

/** A reopened draft's files, already uploaded (inline ones only while its HTML still shows them). */
export function restoredFiles(
  mailboxId: string,
  draft: SavedDraft,
  html: string
) {
  const shown = new Set(
    Array.from(html.matchAll(/data-composer-asset="([^"]+)"/gu), (m) => m[1])
  );

  return draft.attachments.flatMap((file) =>
    file.disposition === "inline" && !shown.has(file.assetId)
      ? []
      : [
          {
            id: file.assetId,
            uploadId: file.uploadId,
            filename: file.filename,
            contentType: file.contentType,
            size: file.size,
            intent: file.disposition,
            contentId: file.contentId,
            previewUrl:
              file.disposition === "inline" &&
              file.size <= EMAIL_SERVICE_MAX_BYTES
                ? `/api/mail/drafts/files/${encodeURIComponent(file.uploadId)}?mailboxId=${encodeURIComponent(mailboxId)}`
                : null,
            status: "uploaded",
            error: null,
            progress: 1,
          } satisfies ComposerFile,
        ]
  );
}

/**
 * A mail app's draft (HTML, no editor HTML) as it came, so saving or
 * sending it untouched keeps its body byte for byte.
 */
function untouchedDraftBody(draft: SavedDraft, files: readonly ComposerFile[]) {
  return {
    bodyHtml: draft.bodyHtml ?? "",
    editorHtml: null,
    bodyText: draft.bodyText,
    inlineAssetIds: files.flatMap((file) =>
      file.intent === "inline" ? [file.id] : []
    ),
    linkedAssetIds: [],
    storedImages: [],
  } satisfies ComposerContent;
}

/** The text HTML opens with, images as their alt text. */
export function openingTextOf(html: string) {
  const doc = new DOMParser().parseFromString(html, "text/html");

  for (const image of doc.querySelectorAll("img")) image.replaceWith(image.alt);

  return doc.body.textContent ?? "";
}

const squeeze = (text: string) => text.replaceAll(/\s+/gu, "");

/** Nothing but what it opened with: no new text, no files. */
export const holdsOnlyOpening = (
  bodyText: string,
  fileCount: number,
  opening: string
) => fileCount === 0 && squeeze(bodyText) === squeeze(opening);

const sourceOf = (message: ForwardSource) => ({
  id: message.id,
  conversationId: message.conversationId,
  subject: message.subject,
  fromAddress: message.fromAddress,
  fromName: message.fromName,
  preview: message.preview,
  replyToMismatch: replyToMismatchOf(message),
  attachmentCount: message.attachments.length,
});

/** What was shared to the app (the share target keeps it until its composer opens). */
export class SharedContent extends Context.Service<
  SharedContent,
  {
    /** Takes it: a second take finds nothing. Null when nothing (readable) was shared. */
    readonly take: Effect.Effect<SharedContentOf | null>;
  }
>()("mail/SharedContent") {
  static readonly layer = Layer.succeed(SharedContent, {
    take: Effect.tryPromise(() =>
      import("@open-workspace/core/ui").then((ui) => ui.takeSharedContent())
    ).pipe(Effect.orElseSucceed(() => null)),
  });
}

/**
 * Opens a composer: loads its draft (and a forward's source), works out the
 * HTML it opens with (the draft's, or the signature), starts the files and
 * the editor with it, and takes what was shared when it opened for a share.
 */
export class PrepareComposer extends Command.Service<PrepareComposer>()(
  "mail/PrepareComposer",
  {
    args: {
      draftId: Schema.String,
      mailbox: Mailbox,
      opening: Opening,
      userName: Schema.String,
    },
    success: PrepareOutcome,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* MailClient;
      const uploads = yield* ComposerUploads;
      const editor = yield* EditorSession;
      const sharedContent = yield* SharedContent;

      return ({ draftId, mailbox, opening, userName }) =>
        Effect.gen(function* () {
          const mailboxId = mailbox.id;

          const loadForward = (messageId: string) =>
            client.compose
              .forwardSource({
                params: { id: messageId },
                query: { mailboxId },
              })
              .pipe(Effect.map(({ message }) => message));

          const loadDraft = client.compose
            .draft({ params: { id: draftId }, query: { mailboxId } })
            .pipe(Effect.map(({ draft }) => draft));

          let saved: SavedDraft | null = null;

          const given =
            opening._tag === "Reply" && opening.saved
              ? Schema.decodeUnknownOption(SavedDraft)(opening.draft)
              : Option.none();

          if (Option.isSome(given) && given.value.id === draftId) {
            saved = given.value;
          } else if (
            opening._tag === "Draft" ||
            (opening._tag === "Reply" && opening.saved)
          ) {
            saved = yield* loadDraft;
          } else if (
            (opening._tag === "New" || opening._tag === "Reply") &&
            opening.reopened
          ) {
            saved = yield* loadDraft.pipe(
              Effect.catchIf(
                (error) => toMailError(error).code === "NOT_FOUND",
                () => Effect.succeed(null)
              )
            );

            // Closed before it was saved, or sent or discarded since.
            if (!saved) return PrepareOutcome.NothingSaved();
          }

          if (opening._tag === "Forward" && opening.reopened) {
            // Not saved yet (or sent or discarded since): a fresh forward.
            saved = yield* loadDraft.pipe(
              Effect.catchIf(
                (error) => toMailError(error).code === "NOT_FOUND",
                () => Effect.succeed(null)
              )
            );
          }

          let forward: ForwardSource | null = null;

          if (opening._tag === "Forward" && saved === null) {
            forward = yield* loadForward(opening.messageId);
          }

          if (saved?.kind === "forward" && saved.sourceEmailId) {
            forward = yield* loadForward(saved.sourceEmailId).pipe(
              Effect.catch(() =>
                Effect.fail({
                  ok: false as const,
                  error: {
                    code: "NOT_FOUND",
                    message: "The forwarded message is no longer available",
                  },
                })
              )
            );
          }

          const shared =
            opening._tag === "New" && opening.shared
              ? yield* sharedContent.take
              : null;

          const html = saved
            ? restoredDraftHtml(saved)
            : messageSignatureHtml(
                mailbox,
                opening._tag === "New" ? "new" : "reply",
                userName
              );

          const restored = saved ? restoredFiles(mailboxId, saved, html) : [];

          const forwarded: ForwardedFile[] = (
            forward?.attachments ?? []
          ).filter(
            (file) =>
              !saved?.forwardedAttachmentIds ||
              saved.forwardedAttachmentIds.includes(file.id)
          );

          // The editor bookmarks the files it opens with.
          let files: ComposerFiles = {
            ...emptyFiles,
            held: restored,
            shown: restored.map((file) => file.id),
            forwarded,
          };

          yield* uploads.show({ mailboxId, ...projection(files) });

          const engine = editor.start(
            html,
            saved?.editorHtml === null && saved.bodyHtml
              ? untouchedDraftBody(saved, restored)
              : undefined
          );

          let notice: string | null = null;

          if (shared) {
            const text = [
              shared.text,
              shared.url && !shared.text?.includes(shared.url)
                ? shared.url
                : null,
            ]
              .filter(Boolean)
              .join("\n");

            if (text) engine.insertSharedText(text);

            const { accepted, error } = admit(
              files,
              shared.files,
              "attachment"
            );

            notice = error;

            if (accepted.length) {
              const added = yield* uploads.take(accepted, "attachment");
              files = { ...files, held: [...files.held, ...added] };
              yield* uploads.show({ mailboxId, ...projection(files) });
              engine.insertAssets(added);
            }
          }

          const prepared: Prepared = {
            mailboxId,
            to: saved?.to ?? [],
            cc: saved?.cc ?? [],
            bcc: saved?.bcc ?? [],
            replyTo: saved?.replyTo ?? "",
            subject:
              saved?.subject ??
              (forward
                ? forwardSubject(forward.subject)
                : (shared?.title ?? "")),
            replyMode: saved?.replyMode ?? null,
            openingText: saved ? "\u0000" : openingTextOf(html),
            reopened: saved !== null,
            forward: forward ? sourceOf(forward) : null,
            fromAddress: saved?.fromAddress ?? null,
            version: saved?.version ?? 0,
            files: { ...files, shown: engine.assetIds() },
            notice,
          };

          return PrepareOutcome.Prepared({ prepared });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(
              PrepareOutcome.FailedPrepare({
                message:
                  toMailError(error).code === "NOT_FOUND"
                    ? toMailError(error).message === "Draft was not found"
                      ? "This draft was sent or discarded."
                      : toMailError(error).message
                    : toMailError(error).message,
              })
            )
          )
        );
    })
  );
}
