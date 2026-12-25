/**
 * Everything one composer runs on, provided `{ local: true }`: its uploads,
 * its editor and the Commands that work on them. The writes that must
 * outlive it go to the `MailOutbox`, which mail hosts on the app.
 */
import { Layer } from "effect";

import { MailClient } from "../api.ts";
import {
  ChangeComposerMailbox,
  NoteComposerDraft,
  ReadComposerDraft,
} from "./drafts.ts";
import { RetryNavigation } from "./leave.ts";
import { PrepareComposer, SharedContent } from "./opening.ts";
import { SettleComposerSend } from "./send.ts";
import {
  EditorOnFiles,
  FocusComposerText,
  InsertComposerContent,
  InsertComposerSignature,
  SwapComposerSignature,
  PlanComposerDelivery,
  ReadComposerText,
  RemoveComposerAsset,
} from "./session.ts";
import {
  ComposerUploads,
  ShowComposerFiles,
  TakeComposerFiles,
  UploadComposerFile,
} from "./uploads.ts";

export const composerLayer = Layer.mergeAll(
  PrepareComposer.layer,
  TakeComposerFiles.layer,
  UploadComposerFile.layer,
  ShowComposerFiles.layer,
  RemoveComposerAsset.layer,
  PlanComposerDelivery.layer,
  ReadComposerDraft.layer,
  NoteComposerDraft.layer,
  ChangeComposerMailbox.layer,
  SettleComposerSend.layer,
  InsertComposerSignature.layer,
  SwapComposerSignature.layer,
  FocusComposerText.layer,
  InsertComposerContent.layer,
  ReadComposerText.layer,
  RetryNavigation.layer
).pipe(
  Layer.provideMerge(EditorOnFiles),
  Layer.provideMerge(ComposerUploads.layer),
  Layer.provide(Layer.mergeAll(MailClient.layer, SharedContent.layer))
);
