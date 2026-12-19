/**
 * Mail for Play tests: the fake API with core's and mail's endpoints, and a
 * small in-memory mailbox (`FakeMail`) whose list, thread and bulk answers
 * follow each other, as a test that moves a conversation and reads the list
 * again needs. The stack tests cover the Worker's own rules.
 */
import type { SessionUser } from "@open-workspace/core/shared/api";
import {
  demoDirectory,
  stateOf,
} from "@open-workspace/core/testing/play/admin";
import type { AppPlay } from "@open-workspace/core/testing/play/app";
import { demoApi, demoWorkspace } from "@open-workspace/core/testing/play/demo";
import { passGuard } from "@open-workspace/core/testing/play/fake-api";
import type {
  CoreGroups,
  Fakes,
  GroupsOf,
} from "@open-workspace/core/testing/play/fake-api";
import { Deferred, Effect, Layer, Option, Schema } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { BulkConversationAction } from "../../shared/api/groups/conversations.ts";
import type { ConversationUpdate } from "../../shared/api/groups/conversations.ts";
import type {
  AutoReplySettings,
  AutoReplyState,
} from "../../shared/api/groups/mail-settings.ts";
import type {
  MailboxAiConfiguration,
  MailboxAiSettings,
  MailRule,
} from "../../shared/api/groups/organize.ts";
import { MailApi } from "../../shared/api/mail-api.ts";
import { MailGuard } from "../../shared/api/mail-guard.ts";
import type {
  ConversationSummary,
  MailFolder,
  Mailbox,
  MailboxState,
  MessageDetail,
} from "../../shared/api/mail-schemas.ts";

/** Core's groups and mail's. */
export type MailGroups = CoreGroups | GroupsOf<typeof MailApi>;

/** Fakes for core's and mail's endpoints. */
export type MailFakes = Fakes<MailGroups>;

/** The fake API with core's and mail's endpoints: the shell's answers, then `fakes`. */
export function mailApi(
  user: SessionUser | null,
  fakes: MailFakes = {},
  workspace = demoWorkspace()
) {
  const api = demoApi<MailGroups>(user, {}, workspace, {
    apis: [MailApi],
    middleware: Layer.succeed(MailGuard)(MailGuard.of(passGuard)),
  });

  // The finder lists people for whoever may read the directory.
  if (user !== null) {
    const directory = demoDirectory();

    api.answer({ adminPeople: { state: () => stateOf(directory, user) } });
  }

  api.answer(fakes);

  return api;
}

/** The finder's field. */
export const finder = HtmlLocator.role("combobox", { name: "Search" });

/** One of the finder's scope pills: Everything, Mail, People. */
export const finderScope = (name: string) =>
  Locator.inside(
    HtmlLocator.role("group", { name: "Search in" }),
    HtmlLocator.role("button", { name })
  );

/**
 * Searches mail as a person does: "/" opens the finder, the Mail scope's
 * first row is "Show all mail results", and Enter opens the open folder's
 * list filtered by the words.
 */
export const searchMail = (play: AppPlay, words: string) =>
  Effect.gen(function* () {
    yield* play.press("/");
    yield* play.type(finder, words);
    yield* play.click(finderScope("Mail"));
    yield* play
      .expect(HtmlLocator.role("option", { name: /^Show all mail results/u }))
      .toHaveAttribute("data-highlighted", "");
    yield* play.keydown(finder, "Enter");
    yield* play.expect(finder).toBeAbsent();
  });

export type MailApiFake = ReturnType<typeof mailApi>;

/** The demo's personal and shared mailboxes. */
export const personal = "mbx_demo_personal";
export const support = "mbx_demo_support";

/** A conversation of the fake mailbox: one or more messages, filed in one place. */
export type FakeConversation = {
  id: string;
  mailboxId: string;
  subject: string;
  from: { readonly name: string; readonly address: string };
  to: string[];
  cc: string[];
  body: string;
  /** Newest first in lists: an ISO date. */
  at: string;
  direction: "incoming" | "outgoing";
  /** Outgoing messages as well as the incoming one (Sent lists it). */
  hasOutgoing: boolean;
  state: MailboxState;
  folderId: string | null;
  unread: boolean;
  /** More messages after the first, as replies in the thread. */
  replies: {
    readonly id: string;
    readonly body: string;
    /** Overrides of the reply's detail. */
    readonly detail?: Partial<MessageDetail>;
  }[];
  /** Overrides of the first message's detail (safety, list, attachments...). */
  detail: Partial<MessageDetail>;
};

/** A conversation with defaults for what a test doesn't name. */
export function conversation(
  fields: Partial<FakeConversation> & Pick<FakeConversation, "id" | "subject">
) {
  const made: FakeConversation = {
    mailboxId: personal,
    from: { name: "Lena Ortiz", address: "lena@acme.example" },
    to: ["sam@demo.example"],
    cc: [],
    body: `${fields.subject}: the message.`,
    at: "2026-12-01T09:00:00.000Z",
    direction: "incoming",
    hasOutgoing: false,
    state: "active",
    folderId: null,
    unread: false,
    replies: [],
    detail: {},
    ...fields,
  };

  return made;
}

/** The demo's mail, as far as the tests read it. */
export function demoConversations() {
  return [
    conversation({
      id: "conv_demo_launch",
      subject: "The craft behind fast software",
      from: { name: "Ivo Petrov", address: "ivo@vertex.example" },
      body: "Three decisions made the difference.",
      at: "2026-12-05T10:00:00.000Z",
      hasOutgoing: true,
      unread: true,
    }),
    conversation({
      id: "conv_demo_offsite",
      subject: "Venue shortlist for the offsite",
      from: { name: "Kate Morgan", address: "kate@demo.example" },
      body: "Here are the three venues we liked.",
      at: "2026-12-04T10:00:00.000Z",
      unread: true,
    }),
    conversation({
      id: "conv_demo_edgeworks",
      subject: "Your Workers architecture review",
      from: { name: "Edgeworks", address: "review@edgeworks.example" },
      at: "2026-12-03T10:00:00.000Z",
      unread: true,
    }),
    conversation({
      id: "conv_demo_favour",
      subject: "Quick favour before my next meeting",
      from: { name: "Jordan Lee", address: "jordan@demo.example" },
      at: "2026-12-02T10:00:00.000Z",
    }),
    conversation({
      id: "conv_demo_meetup",
      subject: "Intro: design systems meetup in November",
      from: { name: "Priya Shah", address: "priya@meetup.example" },
      at: "2026-12-01T10:00:00.000Z",
    }),
    conversation({
      id: "conv_demo_invoice",
      subject: "Your July invoice",
      from: { name: "Billing", address: "billing@cloud.example" },
      at: "2026-11-20T10:00:00.000Z",
      state: "archive",
    }),
    conversation({
      id: "conv_demo_kate",
      subject: "Friday launch checklist",
      from: { name: "Kate Morgan", address: "kate@demo.example" },
      at: "2026-11-25T10:00:00.000Z",
      folderId: "fld_product",
    }),
    conversation({
      id: "conv_demo_vertex",
      subject: "interaction details",
      from: { name: "Vertex Studio", address: "hello@vertex.example" },
      at: "2026-11-18T10:00:00.000Z",
      folderId: "Pitch Decks",
    }),
    conversation({
      id: "conv_demo_customer1",
      mailboxId: support,
      subject: "Can we use our own sending domain?",
      from: { name: "Alex Kim", address: "alex@customer.example" },
      at: "2026-12-04T08:00:00.000Z",
      unread: true,
    }),
  ];
}

/** The demo's mailboxes: Sam's own and the team's support address. */
export function demoMailboxes() {
  const base = {
    canSend: true,
    unreadCount: 0,
    version: 1,
    canOrganize: true,
    signature: null,
    icon: null,
    color: null,
  };

  const mailboxes: Mailbox[] = [
    {
      ...base,
      id: personal,
      address: "sam@demo.example",
      displayName: "Sam Brooks",
      kind: "personal",
    },
    {
      ...base,
      id: support,
      address: "support@demo.example",
      displayName: "Customer care",
      kind: "shared",
      icon: "🛟",
      color: "peach",
    },
  ];

  return mailboxes;
}

const systemFolders = [
  { id: "inbox", name: "Inbox", sortOrder: 0 },
  { id: "sent", name: "Sent", sortOrder: 10 },
  { id: "archive", name: "Archive", sortOrder: 20 },
  { id: "spam", name: "Spam", sortOrder: 30 },
  { id: "trash", name: "Trash", sortOrder: 40 },
] as const;

/** A custom folder: its id, name and place in the order. */
export type CustomFolder = { id: string; name: string; sortOrder: number };

/** Where a list's `folder` puts a conversation. */
function inFolder(item: FakeConversation, folder: string) {
  switch (folder) {
    // Filed in a custom folder or not, as the Worker lists them.
    case "inbox": {
      return item.direction === "incoming" && item.state === "active";
    }

    case "sent": {
      return (
        (item.hasOutgoing || item.direction === "outgoing") &&
        item.state !== "trash"
      );
    }

    case "archive":
    case "spam":
    case "trash": {
      return item.state === folder;
    }

    default: {
      return (
        item.direction === "incoming" &&
        item.state === "active" &&
        item.folderId === folder
      );
    }
  }
}

/** The folder a conversation is listed in now, as a bulk answer names it. */
function folderOf(item: FakeConversation) {
  return item.state === "active" ? (item.folderId ?? "inbox") : item.state;
}

/** The elements `outer` matches that hold one `inner` matches, as Playwright's `has`. */
export const has = (outer: Locator.Locator, inner: Locator.Locator) =>
  Locator.make(`${outer.description} with ${inner.description}`, (root) =>
    Locator.all(root, outer).filter(
      (node) => Locator.all(node, inner).length > 0
    )
  );

/** The innermost elements whose text matches `pattern`. */
export const textMatching = (pattern: RegExp) =>
  Locator.make(`text ${pattern}`, (root) => {
    const found = Locator.elements(root).filter((node) =>
      pattern.test(Locator.textOf(node))
    );

    return found.filter(
      (node) =>
        !Locator.elements(node).some(
          (inner) => inner !== node && found.includes(inner)
        )
    );
  });

/** The `index`th element `locator` matches, in document order. */
export const nth = (locator: Locator.Locator, index: number) =>
  Locator.make(`${locator.description} #${index}`, (root) =>
    Locator.all(root, locator).slice(index, index + 1)
  );

/** A request the app sent, as the fake API recorded it. */
export type SentRequest = MailApiFake["sent"][number];

const BULK = "/api/mail/conversations/bulk";

const bulkAction = Schema.decodeUnknownOption(BulkConversationAction);

/** What a request to PATCH /conversations/bulk asked for; none for another request. */
export function bulkActionOf(sent: SentRequest) {
  return sent.method === "PATCH" && sent.path === BULK
    ? Option.flatMap(sent.body, bulkAction)
    : Option.none();
}

/** The bulk actions the app sent, oldest first. */
export function bulkActions(api: MailApiFake) {
  return api.sent.flatMap((sent) => Option.toArray(bulkActionOf(sent)));
}

/** A bulk move (PATCH /conversations/bulk) into `state`. */
export function movesTo(sent: SentRequest, state: MailboxState) {
  return Option.exists(
    bulkActionOf(sent),
    (action) => action.type === "update" && action.update.mailboxState === state
  );
}

/** An `ApiFailure` answer, as the Worker sends one. */
export function failure(status: number, code: string, message: string) {
  return Response.json({ ok: false, error: { code, message } }, { status });
}

/**
 * Holds the requests `matches` picks until `release`: they reach the
 * mailbox only then, and answer with what it holds at that point, or
 * with `answer` when given (a failure, say).
 */
export function hold(
  api: MailApiFake,
  matches: (sent: SentRequest) => boolean,
  answer?: (sent: SentRequest) => Response
) {
  const released = Deferred.makeUnsafe<boolean>();

  api.intercept((sent) =>
    matches(sent)
      ? Effect.as(Deferred.await(released), answer?.(sent))
      : undefined
  );

  return {
    /**
     * Lets the held requests through, to the answers the mailbox gives
     * then, and settles the app.
     */
    release: Deferred.succeed(released, true).pipe(
      Effect.andThen(TestHost.settle)
    ),
  };
}

/**
 * An in-memory mail server for the fake API: mailboxes, folders and
 * conversations whose lists, threads and bulk moves agree with each other.
 */
export class FakeMail {
  readonly mailboxes: Mailbox[];
  readonly conversations: FakeConversation[];
  /** Custom folders, by mailbox. */
  readonly folders = new Map<string, CustomFolder[]>([
    [
      personal,
      [
        { id: "fld_product", name: "Product", sortOrder: 50 },
        // Folder ids may hold spaces, as imported ones do.
        { id: "Pitch Decks", name: "Pitch Decks", sortOrder: 60 },
      ],
    ],
    [support, []],
  ]);

  private version = 1;
  private undoCount = 0;
  private ruleCount = 0;
  /** System folders moved in the order (both mailboxes share it here). */
  private readonly systemOrder = new Map<string, number>();
  /** Filter rules, by mailbox. */
  readonly rules = new Map<string, MailRule[]>();
  /** AI sorting set up, by mailbox; unset reads as the defaults. */
  readonly ai = new Map<string, MailboxAiConfiguration>();
  /** Auto-replies saved, by mailbox. */
  readonly autoReplies = new Map<string, AutoReplySettings>();
  /** Mailboxes that don't notify. */
  readonly muted = new Set<string>();
  /** Spam reports Undo can take back, by undo id. */
  private readonly undos = new Map<
    string,
    { ids: string[]; previous: Map<string, [MailboxState, string | null]> }
  >();

  constructor(
    conversations = demoConversations(),
    mailboxes = demoMailboxes()
  ) {
    this.conversations = conversations;
    this.mailboxes = mailboxes;
  }

  /** The conversation with this id. */
  get(id: string) {
    const found = this.conversations.find((item) => item.id === id);

    if (!found) throw new Error(`No conversation ${id}`);

    return found;
  }

  /** Adds a custom folder after the others; its id. */
  addFolder(mailboxId: string, name: string) {
    const folders = this.folders.get(mailboxId) ?? [];
    const id = `fld_${name.toLowerCase().replaceAll(/\W+/gu, "_")}`;
    const last = Math.max(40, ...folders.map((folder) => folder.sortOrder));
    folders.push({ id, name, sortOrder: last + 10 });
    this.folders.set(mailboxId, folders);
    this.touch();

    return id;
  }

  /** Something changed: the mailbox's counter moves on. */
  touch() {
    this.version += 1;
  }

  private folderList(mailboxId: string) {
    const mine = this.conversations.filter(
      (item) => item.mailboxId === mailboxId
    );

    const counts = (id: string) => {
      const listed = mine.filter((item) => inFolder(item, id));

      return {
        totalCount: listed.length,
        unreadCount: listed.filter((item) => item.unread).length,
      };
    };

    const list: MailFolder[] = [
      ...systemFolders.map((folder) => ({
        ...folder,
        sortOrder: this.systemOrder.get(folder.id) ?? folder.sortOrder,
        kind: "system" as const,
        systemType: folder.id,
        retentionDays:
          folder.id === "trash" || folder.id === "spam" ? 30 : null,
        ...counts(folder.id),
      })),
      ...(this.folders.get(mailboxId) ?? []).map((folder) => ({
        ...folder,
        kind: "custom" as const,
        systemType: null,
        retentionDays: null,
        ...counts(folder.id),
      })),
    ];

    // Drafts right after Sent, as the Worker lists it; none saved here.
    const sent = list.find((folder) => folder.id === "sent");

    list.push({
      id: "drafts",
      name: "Drafts",
      kind: "system",
      systemType: "drafts",
      sortOrder: (sent?.sortOrder ?? 0) + 1,
      totalCount: 0,
      unreadCount: 0,
      retentionDays: null,
    });

    return list.toSorted((a, b) => a.sortOrder - b.sortOrder);
  }

  private summary(item: FakeConversation) {
    const messages = 1 + item.replies.length;

    const row: ConversationSummary = {
      id: `msg_${item.id}`,
      conversationId: item.id,
      fromAddress: item.from.address,
      fromName: item.from.name,
      subject: item.subject,
      preview: item.body,
      direction: item.direction,
      toAddresses: item.to,
      ccAddresses: item.cc,
      bccAddresses: [],
      replyToAddresses: [],
      transportState: null,
      transportError: null,
      deliveryStatuses: [],
      timelineAt: item.at,
      senderLogoUrl: null,
      searchMatch: null,
      conversationLabel: item.from.name,
      messageCount: messages,
      unreadCount: item.unread ? 1 : 0,
      isUnread: item.unread,
      hasIncoming: item.direction === "incoming",
      hasOutgoing: item.hasOutgoing || item.direction === "outgoing",
      mailboxState: item.state,
      folderId: item.folderId,
      draft: false,
      draftId: null,
      draftVersion: null,
    };

    return row;
  }

  private message(item: FakeConversation, id: string, body: string) {
    const { searchMatch: _, ...summary } = this.summary(item);

    const detail: MessageDetail = {
      ...summary,
      id,
      bodyText: body,
      quotedText: null,
      hasSeparateHtmlQuote: false,
      bodyHtml: null,
      listId: null,
      viaList: null,
      reported: false,
      hasOriginal: false,
      attachments: [],
      isRead: !item.unread,
      viewedBy: [],
      senderIntelPending: false,
      remoteTokens: null,
    };

    return detail;
  }

  /** Moves conversations as PATCH /conversations/bulk does. */
  move(ids: readonly string[], update: ConversationUpdate) {
    return ids.map((id) => {
      const item = this.get(id);
      const from = folderOf(item);
      const previous = { mailboxState: item.state, folderId: item.folderId };

      if (update.mailboxState !== undefined) item.state = update.mailboxState;

      if (update.folderId !== undefined) item.folderId = update.folderId;
      // Out of a folder into Inbox, Archive...: the folder stays for Undo only when said.
      const folder = folderOf(item);
      this.touch();

      return {
        previous,
        from: id,
        conversationId: id,
        folder,
        left: folder !== from,
      };
    });
  }

  /** Fakes for mail's mailboxes, folders, lists, threads and moves. */
  fakes() {
    const fakes: MailFakes = {
      mailboxes: {
        list: () => ({
          ok: true,
          mailboxes: this.mailboxes.map((mailbox) => ({
            ...mailbox,
            version: this.version,
            unreadCount: this.conversations.filter(
              (item) =>
                item.mailboxId === mailbox.id &&
                item.unread &&
                inFolder(item, "inbox")
            ).length,
          })),
        }),
        emptyFolder: ({ params }) => {
          const emptied = this.conversations.filter(
            (item) =>
              item.mailboxId === params.id && item.state === params.folder
          );

          for (const item of emptied) {
            this.conversations.splice(this.conversations.indexOf(item), 1);
          }

          this.touch();

          return {
            ok: true,
            deleted: emptied.length,
            remaining: 0,
            places: emptied.map((item) => ({
              from: item.id,
              conversationId: item.id,
              folder: null,
              left: true,
            })),
          };
        },
        folders: ({ params }) => ({
          ok: true,
          version: this.version,
          folders: this.folderList(params.id),
        }),
      },
      conversations: {
        list: ({ query }) => {
          const search = query.search?.toLowerCase();

          const rows = this.conversations
            .filter(
              (item) =>
                item.mailboxId === query.mailboxId &&
                inFolder(item, query.folder ?? "inbox") &&
                (query.unreadOnly === undefined || item.unread) &&
                (!search ||
                  `${item.subject} ${item.body}`.toLowerCase().includes(search))
            )
            .toSorted((a, b) => b.at.localeCompare(a.at))
            .map((item) => this.summary(item));

          return {
            ok: true,
            version: this.version,
            conversations: rows,
            nextCursor: null,
          };
        },
        get: ({ params }) => {
          const item = this.conversations.find(
            (found) => found.id === params.id
          );

          if (!item) {
            return {
              ok: false,
              error: { code: "NOT_FOUND", message: "Conversation not found" },
            };
          }

          const first = {
            ...this.message(item, `msg_${item.id}`, item.body),
            ...item.detail,
          };

          return {
            ok: true,
            version: this.version,
            pinnedMessageId: null,
            mailboxState: item.state,
            folderId: item.folderId,
            hasIncoming: item.direction === "incoming",
            hasOutgoing: item.hasOutgoing || item.direction === "outgoing",
            translationEnabled: false,
            messageCount: 1 + item.replies.length,
            unreadCount: item.unread ? 1 : 0,
            nextCursor: null,
            messages: [
              first,
              ...item.replies.map((reply) => ({
                ...this.message(item, reply.id, reply.body),
                ...reply.detail,
              })),
            ],
          };
        },
        setMessageRead: ({ params, payload }) => {
          const item = this.conversations.find(
            (found) =>
              `msg_${found.id}` === params.id ||
              found.replies.some((reply) => reply.id === params.id)
          );

          if (item) item.unread = !payload.isRead;
          const previousVersion = this.version;
          this.touch();

          return { ok: true, previousVersion, version: this.version };
        },
        bulk: ({ payload }) => {
          if (payload.type === "read") {
            for (const id of payload.conversationIds) {
              this.get(id).unread = !payload.isRead;
            }

            this.touch();

            return {
              ok: true,
              updatedCount: payload.conversationIds.length,
              places: [],
            };
          }

          if (payload.type === "delete_permanently") {
            for (const id of payload.conversationIds) {
              this.conversations.splice(
                this.conversations.indexOf(this.get(id)),
                1
              );
            }

            this.touch();

            return {
              ok: true,
              updatedCount: payload.conversationIds.length,
              places: payload.conversationIds.map((id) => ({
                from: id,
                conversationId: id,
                folder: null,
                left: true,
              })),
            };
          }

          const previous = new Map(
            payload.conversationIds.map((id) => {
              const item = this.get(id);

              const place: [MailboxState, string | null] = [
                item.state,
                item.folderId,
              ];

              return [id, place];
            })
          );

          const places = this.move(payload.conversationIds, payload.update);

          if (payload.update.mailboxState === "spam" && !payload.undo) {
            this.undoCount += 1;
            const undoId = `undo_${this.undoCount.toString(16).padStart(32, "0")}`;
            this.undos.set(undoId, {
              ids: [...payload.conversationIds],
              previous,
            });

            return { ok: true, updatedCount: places.length, undoId, places };
          }

          return { ok: true, updatedCount: places.length, places };
        },
        undoSpam: ({ payload }) => {
          const undo = this.undos.get(payload.undoId);

          for (const id of undo?.ids ?? []) {
            const [state, folderId] = undo?.previous.get(id) ?? [
              "active",
              null,
            ];

            this.move([id], { mailboxState: state, folderId });
          }

          return { ok: true };
        },
      },
      compose: {
        drafts: () => ({ ok: true, drafts: [], version: this.version }),
        // A message sent from here that didn't go goes this time.
        sendAgain: ({ params }) => {
          const item = this.conversations.find(
            (found) => `msg_${found.id}` === params.id
          );

          if (item) {
            item.detail = {
              ...item.detail,
              transportState: "submitted",
              transportError: null,
            };
            this.touch();
          }

          return {
            ok: true,
            messageId: params.id,
            transportState: "submitted",
            transportError: null,
          };
        },
      },
      organize: {
        createFolder: ({ params, payload }) => {
          const id = this.addFolder(params.id, payload.name);

          return { ok: true, folder: this.customFolder(params.id, id) };
        },
        renameFolder: ({ params, payload }) => {
          const folder = this.customFolder(params.id, params.folderId);
          folder.name = payload.name;
          this.touch();

          return { ok: true, folder };
        },
        reorderFolders: ({ params, payload }) => {
          for (const [index, id] of payload.folderIds.entries()) {
            const sortOrder = (index + 1) * 10;

            const custom = this.folders
              .get(params.id)
              ?.find((folder) => folder.id === id);

            if (custom) custom.sortOrder = sortOrder;
            else this.systemOrder.set(id, sortOrder);
          }

          this.touch();

          return { ok: true };
        },
        deleteFolder: ({ params }) => {
          const folders = this.folders.get(params.id) ?? [];

          this.folders.set(
            params.id,
            folders.filter((folder) => folder.id !== params.folderId)
          );
          this.touch();

          return { ok: true };
        },
        rules: ({ params }) => ({
          ok: true,
          canEdit: true,
          rules: this.rulesOf(params.id),
        }),
        createRule: ({ params, payload }) => {
          this.ruleCount += 1;

          const rule: MailRule = {
            ...payload,
            id: `rule_${this.ruleCount}`,
            updatedAt: this.ruleCount,
          };

          this.rules.set(params.id, [...this.rulesOf(params.id), rule]);

          return { ok: true, rule };
        },
        updateRule: ({ params, payload }) => {
          const { enabled: _, ...edit } = payload;
          let updated: MailRule | undefined;

          this.rules.set(
            params.id,
            this.rulesOf(params.id).map((rule) => {
              if (rule.id !== params.ruleId) return rule;
              updated = { ...rule, ...edit, updatedAt: rule.updatedAt + 1 };

              return updated;
            })
          );

          return updated
            ? { ok: true, rule: updated }
            : {
                ok: false,
                error: { code: "NOT_FOUND", message: "Rule not found" },
              };
        },
        setRuleEnabled: ({ params, payload }) => {
          this.rules.set(
            params.id,
            this.rulesOf(params.id).map((rule) =>
              rule.id === params.ruleId
                ? { ...rule, enabled: payload.enabled }
                : rule
            )
          );

          return { ok: true };
        },
        testRule: ({ params }) => ({
          ok: true,
          scanned: this.conversations.filter(
            (item) => item.mailboxId === params.id
          ).length,
          matches: 0,
          sample: [],
        }),
        aiSettings: ({ params }) => ({
          ok: true,
          settings: this.aiOf(params.id),
        }),
        setAiSettings: ({ params, payload }) => {
          this.ai.set(params.id, payload);

          return { ok: true, settings: this.aiOf(params.id) };
        },
      },
      mailSettings: {
        autoReplyMailboxes: () => ({
          ok: true,
          mailboxes: this.mailboxes
            .filter((mailbox) => mailbox.kind === "personal")
            .map(({ id, address, displayName }) => ({
              id,
              address,
              displayName,
            })),
        }),
        // None saved: Mail shows no banner.
        autoReply: ({ params }) => this.autoReplyOf(params.id),
        saveAutoReply: ({ params, payload }) => {
          const before = this.autoReplies.get(params.id);

          const message = (input: typeof payload.inside) => ({
            enabled: input.enabled,
            subject: input.subject,
            html: input.html,
            images: [],
          });

          const enabled = payload.enabled ?? before?.enabled ?? false;

          this.autoReplies.set(params.id, {
            enabled,
            startsAt: payload.startsAt,
            endsAt: payload.endsAt,
            replyIntervalDays: payload.replyIntervalDays,
            inside: message(payload.inside),
            outside: {
              ...message(payload.outside),
              audience: payload.outside.audience,
            },
            updatedAt: "2026-12-10T09:00:00.000Z",
          });

          return this.autoReplyOf(params.id);
        },
        turnOffAutoReply: ({ params }) => {
          const before = this.autoReplies.get(params.id);

          if (before) {
            this.autoReplies.set(params.id, { ...before, enabled: false });
          }

          return this.autoReplyOf(params.id);
        },
        notificationPreferences: () => ({
          ok: true,
          preferences: this.mailboxes.map((mailbox) => ({
            mailboxId: mailbox.id,
            displayName: mailbox.displayName,
            address: mailbox.address,
            enabled: !this.muted.has(mailbox.id),
          })),
        }),
        setNotificationPreference: ({ params, payload }) => {
          if (payload.enabled) this.muted.delete(params.mailboxId);
          else this.muted.add(params.mailboxId);

          return { ok: true };
        },
      },
    };

    return fakes;
  }

  /** A mailbox's auto-reply as GET /auto-reply answers. */
  private autoReplyOf(mailboxId: string) {
    const settings = this.autoReplies.get(mailboxId) ?? null;

    const state: AutoReplyState = {
      ownerId: mailboxId,
      status: settings?.enabled ? "active" : "off",
      settings,
    };

    return { ok: true as const, ...state };
  }

  private rulesOf(mailboxId: string) {
    return this.rules.get(mailboxId) ?? [];
  }

  private aiOf(mailboxId: string) {
    const settings: MailboxAiSettings = {
      configuration: this.ai.get(mailboxId) ?? {
        instructions: "",
        confidenceThreshold: 80,
      },
      globalEnabled: true,
    };

    return settings;
  }

  private customFolder(mailboxId: string, folderId: string) {
    const folder = this.folders
      .get(mailboxId)
      ?.find((item) => item.id === folderId);

    if (!folder) throw new Error(`No folder ${folderId}`);

    return folder;
  }
}
