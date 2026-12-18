import type { ClientModule, ScreenContext } from "@open-workspace/core/ui";
import { lazyFallback, preloadedLazy } from "@open-workspace/core/ui";
// Declares mail's slots (`extensions` below). Types only: without mail
// installed, its entries are never shown.
import type {} from "@open-workspace/email/client";
import { Effect } from "effect";
import type { Html } from "effect/ui/html";
import {
  FilePlus2,
  Link2,
  NotebookPen,
  NotebookTabs,
  ScrollText,
} from "lucide";

import "./notes.css";

import {
  MANAGE_NOTES,
  NOTES_MODULE,
  NOTES_PATH,
  notesWebhookEvents,
} from "../shared/module";

// Each screen is its own chunk, which the app loads before it first shows,
// so opening one never shows a placeholder first.
const NotesPage = preloadedLazy("NotesPage", () =>
  import("./notes-page.ts").then((m) => m.NotesPage)
);

const NotesSettings = preloadedLazy("NotesSettings", () =>
  import("./notes-settings.ts").then((m) => m.NotesSettings)
);

const NotesAdmin = preloadedLazy("NotesAdmin", () =>
  import("./notes-admin.ts").then((m) => m.NotesAdmin)
);

const PersonNotes = preloadedLazy("PersonNotes", () =>
  import("./person-notes.ts").then((m) => m.PersonNotes)
);

const RecentNotes = preloadedLazy("RecentNotes", () =>
  import("./recent-notes.ts").then((m) => m.RecentNotes)
);

const NoteCard = preloadedLazy("NoteCard", () =>
  import("./mail-parts.ts").then((m) => m.NoteCard)
);

const SenderNotes = preloadedLazy("SenderNotes", () =>
  import("./mail-parts.ts").then((m) => m.SenderNotes)
);

const NotePicker = preloadedLazy("NotePicker", () =>
  import("./mail-parts.ts").then((m) => m.NotePicker)
);

/** Mail's actions load with their chunk, when first run. */
const mailParts = Effect.tryPromise({
  try: () => import("./mail-parts.ts"),
  catch: () => "Notes couldn't load. Reload the page and try again.",
});

const notesScreen = <M>(h: Html.H<M>, context: ScreenContext) =>
  // /notes/shared saves what the share sheet sent, then goes back to /notes.
  NotesPage(h, {
    key: "notes",
    props: {
      shared: context.path === `${NOTES_PATH}/shared`,
    },
    fallback: lazyFallback(h),
  });

/** Notes' part of the browser app; `Notes()` points the build here. */
const notes: ClientModule = {
  name: NOTES_MODULE,
  app: { label: "Notes", icon: NotebookPen, path: NOTES_PATH },
  routes: [{ prefix: NOTES_PATH, view: notesScreen }],
  // On core's Home (a deployment whose first module brings its own home, as
  // mail does, doesn't show it).
  homePanels: [
    {
      id: "recent",
      view: (h) =>
        RecentNotes(h, { key: "recent-notes", fallback: lazyFallback(h) }),
    },
  ],
  settings: [
    {
      id: "notes",
      label: "Notes",
      icon: NotebookPen,
      description: "How your notes are listed.",
      view: (h) =>
        NotesSettings(h, {
          key: "notes-settings",
          fallback: lazyFallback(h),
        }),
    },
  ],
  admin: [
    {
      id: "notes",
      label: "Notes",
      title: "Notes",
      icon: ScrollText,
      permission: MANAGE_NOTES,
      description: "Every note in the workspace, newest first.",
      view: (h) =>
        NotesAdmin(h, {
          key: "notes-admin",
          fallback: lazyFallback(h),
        }),
    },
  ],
  // A person's notes on their page under Administration → People.
  person: [
    {
      id: "notes",
      view: (h, { personId }) =>
        PersonNotes(h, {
          key: `person-notes-${personId}`,
          props: { personId },
          fallback: lazyFallback(h),
        }),
    },
  ],
  // Where the system's share sheet can send things (the installed app). The
  // page saves the content (`takeSharedContent`) and goes back to /notes.
  shareTargets: [
    {
      id: "notes.save",
      label: "Save as note",
      icon: NotebookPen,
      accepts: { text: true, files: ["text/*"] },
      href: () => `${NOTES_PATH}/shared`,
    },
  ],
  // What the `notes` table's cascade deletes with a person, said in Delete person.
  personErasure: "Their notes are deleted.",
  // What Notes adds to mail's reader (`@open-workspace/email/client`).
  extensions: {
    "email.messageActions": [
      {
        id: "notes.create",
        label: "Create note",
        icon: NotebookPen,
        run: (context) =>
          Effect.flatMap(mailParts, (m) => m.noteFromMessage(context)),
      },
    ],
    "email.attachmentActions": [
      {
        id: "notes.save",
        label: "Save as note",
        icon: FilePlus2,
        run: (context) =>
          Effect.flatMap(mailParts, (m) => m.noteFromAttachment(context)),
      },
    ],
    "email.messageCards": [
      {
        id: "notes.attached",
        contentTypes: ["text/markdown"],
        view: (h, { messageId, part }) =>
          NoteCard(h, {
            key: `note-card-${messageId}-${part.id}`,
            props: {
              title: part.filename.replace(/\.md$/u, "") || "Note",
              url: part.url,
            },
            fallback: () => h.span.attr("hidden", ""),
          }),
      },
    ],
    // What Notes adds to mail's composer.
    "email.composerSources": [
      {
        id: "notes",
        label: "Notes",
        icon: NotebookPen,
        view: (h, { pick }) =>
          NotePicker(h, {
            key: "note-picker",
            onEmit: {
              PickedNote: ({ title, body }) =>
                pick([
                  new File([body], `${title}.md`, { type: "text/markdown" }),
                ]),
            },
            fallback: lazyFallback(h),
          }),
      },
    ],
    "email.composerInserts": [
      {
        id: "notes.link",
        label: "Link to a note",
        icon: Link2,
        view: (h, { insert }) =>
          NotePicker(h, {
            key: "note-link-picker",
            onEmit: {
              PickedNote: ({ id, title }) =>
                insert({
                  link: {
                    url: `${window.location.origin}/notes#${id}`,
                    text: title,
                  },
                }),
            },
            fallback: lazyFallback(h),
          }),
      },
    ],
    "email.recipientSources": [
      {
        id: "notes.mentioned",
        search: (query) =>
          Effect.flatMap(mailParts, (m) => m.mentionedRecipients(query)),
      },
    ],
    "email.messagePanels": [
      {
        id: "notes.sender",
        label: "Notes about sender",
        icon: NotebookTabs,
        view: (h, { conversationId, from }) =>
          SenderNotes(h, {
            key: `sender-notes-${conversationId}`,
            props: { address: from.address, name: from.name },
            fallback: lazyFallback(h),
          }),
      },
    ],
  },
  webhookEvents: notesWebhookEvents,
};

export default notes;
