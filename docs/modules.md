# Modules

A module adds an app to the workspace: its own tables, JSON API, MCP tools,
permissions and OAuth scopes, webhook events, and screens. Mail
([`@open-workspace/email`](../packages/email/README.md)) is a module.

You write a module inside your deployment project and list it in
`alchemy.run.ts`. Each deploy builds it and applies its migrations.

```ts
// alchemy.run.ts
import { Email } from "@open-workspace/email/alchemy";

import { Notes } from "./modules/notes/alchemy.ts";

OpenWorkspace({
  hostname: "mail.acme.com",
  domains: ["acme.com"],
  modules: [Email(), Notes()],
});
```

[`examples/notes-module`](../examples/notes-module) is a complete example with
every part this page mentions.

## Scaffold

In your deployment project, run:

```sh
bunx @open-workspace/create module time-off
```

This writes `modules/time-off/` with a table, an HttpApi group with read and
write scopes, an MCP tool, a webhook event, and an app at `/time-off`. It adds the
dependencies and a `db:generate:time-off` script to `package.json`, and lists
`TimeOff()` in `alchemy.run.ts` (or prints the lines to add).

Then:

1. `bun install`
2. `bun run db:generate:time-off` to create the first migration
3. `bun run deploy`

The scaffold leaves out Settings, Administration and permissions. Copy them
from Notes when you need them.

## How a module is built

A module has three parts:

| Part    | Type                   | Runs           | What it declares                                                                                            |
| ------- | ---------------------- | -------------- | ----------------------------------------------------------------------------------------------------------- |
| Alchemy | `WorkspaceModuleInfra` | On deploy      | The module's `name`, its entry files and migrations, and the Cloudflare resources it binds                  |
| Server  | `WorkspaceModule`      | In the Worker  | Its HttpApi, permissions, OAuth scopes, MCP tools, webhook events, and event, queue, mail and cron handlers |
| Client  | `ClientModule`         | In the browser | The app in the rail, its screens, Home panels, and Settings and Administration sections                     |

Code the parts share goes in the module's `shared/` folder: ids, scopes,
permissions and webhook events (`shared/module.ts`), and the API definition
(`shared/api.ts`), which the Worker implements and the browser derives its
client from. It imports only `@open-workspace/core/shared`,
`@open-workspace/core/shared/api` and `effect`.

```ts
// modules/notes/alchemy.ts
export function Notes() {
  return {
    name: NOTES_MODULE, // "notes", never changed
    server: { entry: join(import.meta.dirname, "index.ts") },
    migrations: join(import.meta.dirname, "migrations"),
    client: { entry: join(import.meta.dirname, "app", "client.ts") },
  } satisfies WorkspaceModuleInfra;
}
```

```ts
// modules/notes/worker/module.ts; index.ts (server.entry) exports it as default
export function notes() {
  return {
    name: NOTES_MODULE,
    httpApi: notesHttpApi,
    permissions: notesPermissions,
    oauthScopes: notesOauthScopes,
    webhookEvents: notesWebhookEvents,
    mcpTools: () => import("./mcp").then((tools) => tools.registerNotesTools),
  } satisfies WorkspaceModule;
}
```

```ts
// modules/notes/app/client.ts
const NotesPage = Component.lazy("NotesPage", () =>
  import("./notes-page.ts").then((m) => m.NotesPage)
);

const notes: ClientModule = {
  name: NOTES_MODULE,
  app: { label: "Notes", icon: NotebookPen, path: NOTES_PATH },
  routes: [{ prefix: NOTES_PATH, view: notesScreen }],
  webhookEvents: notesWebhookEvents,
};
export default notes;
```

Other `WorkspaceModuleInfra` fields:

| Field            | What it does                                                                                                                                                                                                                             |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server.classes` | Durable Object and Container classes `server.entry` exports, so bindings can name them as `className`.                                                                                                                                   |
| `env`            | Worker bindings: R2 buckets, Durable Objects, queues, plain values. An Effect for resources; `({ origin }) => …` to use the origin.                                                                                                      |
| `secrets`        | Names of optional secrets, bound when set in the environment or `.env` at deploy.                                                                                                                                                        |
| `aiFeatures`     | `{ name: description }`. `ai.features.<module name>` in alchemy.run.ts turns them on; the Worker gets one with `aiModel(env, "<module name>.<name>")`.                                                                                   |
| `consumers`      | Queues the Worker consumes: `{ id, role, queue, settings }`. A batch goes to the server's `queues[role]`.                                                                                                                                |
| `crons`          | The module's own cron schedules (see [Cron](#cron)).                                                                                                                                                                                     |
| `routes`         | Path prefixes outside `/api` the server's `routes` serve, e.g. `["/jmap"]`. Without it, the app's static files answer them.                                                                                                              |
| `client.assets`  | Folders copied into the app as they are: `{ from, to }`.                                                                                                                                                                                 |
| `onDomains`      | `(config) => ({ hostnames?, paths? })`: hostnames to serve on the workspace's domains, such as `mta-sts.<domain>`, and paths of each domain routed to the Worker, such as `/.well-known/jmap`. The domain must be proxied by Cloudflare. |
| `afterWorker`    | Runs once the Worker exists, with its name and the workspace's `domains`, e.g. to route mail to it.                                                                                                                                      |

Type the bindings by extending the global `Env`:

```ts
// modules/notes/worker/bindings.d.ts
declare global {
  interface Env {
    NOTES_FILES: R2Bucket;
  }
}
export {};
```

## Public API

Import core and mail only through these entry points. Anything else can change
in any release. The doc comments in each entry file are the reference.

From 1.0, semver covers these entry points, except `/dev`, the `/testing`
entries and the view blocks in `/ui`: those can change in any release.

| Entry                                                                        | Where it runs | What's in it                                                                                                                                                                        |
| ---------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@open-workspace/core/alchemy`](../packages/core/alchemy/index.ts)          | Deploy        | `OpenWorkspace`, `providers`, `WorkspaceModuleInfra`, `OidcClient`, `SamlApp`, `Team`, `Webhook`, and their types                                                                   |
| [`@open-workspace/core/module`](../packages/core/worker/module-api.ts)       | Worker        | `WorkspaceModule`, `MountedApi` and the HttpApi helpers (`WorkerRequest`, `run`, `fail`), permissions, the database, MCP, webhook, push and AI helpers                              |
| [`@open-workspace/core/schema`](../packages/core/worker/db/module-schema.ts) | Worker, tools | Core's tables a module may use (`users`, `teams`, `teamMembers`, `teamMembership`), for its schema and queries; loads in drizzle-kit too                                            |
| [`@open-workspace/core/shared`](../packages/core/shared/index.ts)            | Both          | Permission and webhook event types, email address helpers, `invariant`, `required`                                                                                                  |
| [`@open-workspace/core/shared/api`](../packages/core/shared/api/index.ts)    | Both          | Core's HttpApi, `ApiFailure`, the `Authenticated` middleware, `CurrentUser`, `OAuthScope`                                                                                           |
| [`@open-workspace/core/ui`](../packages/core/app/ui.ts)                      | Browser       | `ClientModule` and its types, view blocks (`PageHeader`, `EmptyState`, `LoadingRows`, …), `ConfirmDialog`, `TextField`, `SelectField`, `DateTimeField`, `Icon`, `takeSharedContent` |
| [`@open-workspace/core/dev`](../packages/core/dev/stack.ts)                  | Local         | `devWorkspaceStack`, `demoSeed`                                                                                                                                                     |
| [`@open-workspace/core/testing`](../packages/core/testing/index.ts)          | `bun test`    | `testWorkspaceStack`, `deployTestStack`, `useFreshWorkspace`, MCP token helpers                                                                                                     |
| [`@open-workspace/core/testing/worker`](../packages/core/testing/worker.ts)  | Test Worker   | `testWorker` and test hooks                                                                                                                                                         |
| [`@open-workspace/core/testing/e2e`](../packages/core/testing/e2e.ts)        | Playwright    | `e2eConfig`, `deployE2eStack`, `shareToApp`                                                                                                                                         |
| [`@open-workspace/email`](../packages/email/index.ts)                        | Worker        | Mail's Worker part, which `Email()` adds to the Worker                                                                                                                              |
| [`@open-workspace/email/alchemy`](../packages/email/alchemy/index.ts)        | Deploy        | `Email`, mail's part of `alchemy.run.ts` (see [Configuration](configuration.md))                                                                                                    |
| [`@open-workspace/email/module`](../packages/email/worker/module-api.ts)     | Worker        | Mail for other modules: `sendMail`, `mailEventData`, `readReceivedMessage` (see [Sending mail](#sending-mail))                                                                      |
| [`@open-workspace/email/client`](../packages/email/app/extensions.ts)        | Browser       | Types of mail's slots (see [Mail's slots](#mails-slots))                                                                                                                            |
| [`@open-workspace/email/shared/api`](../packages/email/shared/api/index.ts)  | Both          | Mail's HttpApi, for a module that reads mail from the browser                                                                                                                       |

## Tables and migrations

Your tables live in the workspace's D1 database, next to core's. They can
reference core's tables, such as `users.id`, imported from
`@open-workspace/core/schema`. Declare them with Drizzle, generate migrations
with `drizzle-kit generate`, and query with `createDb(c.env.DB)` (`c` is the
request, `yield* WorkerRequest` in a handler).

Each module's migrations run after core's and are tracked separately, so they
never conflict with others.

- Prefix table names with the module's name (Notes uses `notes` and
  `note_preferences`). All modules share one namespace.
- Never change the module's `name` once deployed. Renaming it runs every
  migration again.
- Never edit, rename or delete a deployed migration. Add new ones.

## API, scopes and permissions

A module's JSON API is an Effect `HttpApi`, defined once in `shared/api.ts`.
Its groups use the `Authenticated` middleware, which accepts a browser
session or an app's OAuth token and provides `CurrentUser`. Each endpoint
names the scope a token needs with `OAuthScope`; an endpoint without one
refuses tokens. Browser sessions don't use scopes.

```ts
// modules/notes/shared/api.ts
export class NotesGroup extends HttpApiGroup.make("notes")
  .add(
    HttpApiEndpoint.get("list", "/api/notes", {
      success: Schema.Struct({
        ok: Schema.Literal(true),
        order: NoteOrder,
        notes: Schema.Array(Note),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [NOTES_READ_SCOPE] }),
    HttpApiEndpoint.post("create", "/api/notes", {
      payload: NoteInput,
      success: Schema.Struct({ ok: Schema.Literal(true), note: Note }).pipe(
        HttpApiSchema.status(201)
      ),
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [NOTES_WRITE_SCOPE] })
  )
  .middleware(Authenticated) {}

export class NotesApi extends HttpApi.make("notes").add(NotesGroup) {}
```

Answers keep the workspace's wire format: `{ ok: true, … }` on success, and
`{ ok: false, error: { code, message } }` (`ApiFailure`) on failure, with the
status that follows from the code.

The handlers are thin. `WorkerRequest` is the request (the Hono context the
Worker's functions take), `run` calls an async function and turns a throw
into `INTERNAL_ERROR`, and `fail(code, message)` answers with an error:

```ts
// modules/notes/worker/api.ts
.handle("delete", ({ params }) =>
  Effect.gen(function* () {
    const c = yield* WorkerRequest;
    const { user } = yield* CurrentUser;
    const deleted = yield* run(() =>
      createDb(c.env.DB)
        .delete(notes)
        .where(and(eq(notes.id, params.id), eq(notes.authorUserId, user.id)))
        .returning({ id: notes.id })
    );
    if (!deleted.length) return yield* fail("NOT_FOUND", "Note not found");
    return { ok: true as const };
  })
)
```

`httpApi` on `WorkspaceModule` takes the API and the Layer of its handlers:

```ts
export const notesHttpApi: MountedApi = {
  api: NotesApi as never,
  handlers: Layer.mergeAll(
    NotesHandlers,
    NotesAdminHandlers,
    NoteAuthorsHandlers
  ),
};
```

- Core serves each endpoint at its path, ahead of its own routes, and to MCP
  tools in-process.
- A payload that doesn't decode is answered with HttpApi's bare 400. Notes
  adds a middleware (`ReadableNotesInput`) that answers it as before: 400
  `BAD_REQUEST` with a sentence such as "Title is required".
- Uploads, downloads, WebSockets and protocols stay on Hono (`routes`).

| Field             | What it is                                                                                                                                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `oauthScopes`     | `{ group, title, scopes: [{ id, label, byDefault? }], aliases? }`. Ids are `area.name`, lowercase letters and underscores. Mark the everyday ones `byDefault`. `aliases` gives other names apps may ask by, such as a standard scope, each for some of the module's own scopes. |
| `permissions`     | What an administrator can grant a member: `{ id, label, description, scope }`. Put their endpoints under `/api/admin/<section>` and check `can(c, id)` in the handler.                                                                                                          |
| `teamPermissions` | `{ id, label, description }`: what a team's members may do with what the team holds, set per member in the team editor (mail's `send_mail`). A new member gets all of them. On a team for everyone, members hold them all (`teamMembership.permissions` is null).               |
| `mcpTools`        | A loader for the MCP tools. Register each through `tool(scope)`, and implement it by calling your own API through `api` (`api.json("/notes")`), so a token only sees what its scopes allow.                                                                                     |
| `webhookEvents`   | `{ [event]: { label, description } }`. Declare them once in `shared/` and set them on both the server and client parts. Send them with `queueWebhookEvent`.                                                                                                                     |
| `routes`          | Hono routes outside `/api`, mounted at the Worker root. List their prefixes in `WorkspaceModuleInfra.routes` too.                                                                                                                                                               |

Permission, team permission and scope ids are unique across the workspace.

## Hooks

Core calls a module's `hooks` when people or teams change. Each runs for every
module, even when another module's fails.

| Hook                                 | When it runs                                                                              |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `personCreating(db, person)`         | A person is being added. Returns D1 statements core runs in the batch that adds them.     |
| `personCreated(env, userId)`         | After an invitation or a restore added someone. A failure is logged.                      |
| `personRenamed(db, person)`          | An administrator renames someone. Returns D1 statements core runs with the rename.        |
| `teamsChanged(env, teamIds)`         | After teams' members, their team permissions, or "everyone" changed. A failure is logged. |
| `personErased(env, userId, actorId)` | An administrator deletes a disabled person, before core deletes anything of theirs.       |
| `sessionsRevoked(db, userId)`        | All of a person's sessions are revoked. Returns D1 statements core runs in its own batch. |

- `personCreating` gets `{ id, name, email, createdByUserId, now }`. The
  person signs in as `email`, on one of the workspace's `domains`. If one of
  its statements fails (say, the address is taken), the person isn't added.
  Mail creates the mailbox here.
- In `personErased`, delete what the module keeps for the person (rows, R2
  objects, Durable Object state), and give what they made for the workspace
  to `actorId`. A failure stops the deletion and the administrator can retry,
  so make it idempotent. A module row that still references the person or a
  team through a foreign key blocks the deletion.

## Events

`on` handles webhook events: core's, mail's or another module's.

```ts
on: {
  "email.received": async (env, event) => {
    const { mailbox, email } = mailEventData(event);
    // …
  },
},
```

- A handler runs from a queue after the change is stored, and gets every
  event of its type. `event.data` is what a webhook's payload has under
  `data`.
- A failed handler is retried with backoff, up to five attempts. It may also
  run twice for one event, so use `event.id` to do the work once.
- A handler for the events of a module the workspace doesn't install never
  runs, and doesn't fail the deploy.

### MCP events

`mcpEvents` offers the module's own events to MCP clients
([Events](mcp-and-jmap.md#events)). Make each with `mcpEvent`:

```ts
mcpEvents: {
  "invoice.paid": mcpEvent({
    description: "An invoice was paid.",
    scope: "billing.read", // what a client needs to subscribe
    arguments: z.object({ customer: z.string().optional() }), // what a subscription may narrow by
    payload: z.object({ invoiceId: z.string(), customer: z.string() }),
    data: async (env, source) => invoiceSummary(env, source), // built once from the event's webhook source
    matches: (data, args) => !args.customer || data.customer === args.customer,
  }),
},
```

### Resources

Some events are about a resource people open one by one: mail's
`email.received` is about a mailbox. Declare the kind in `resources`, and name
it on the event: `resource: "mailbox"` on its declaration, `resourceId` on its
source.

```ts
resources: {
  mailbox: {
    label: "Mailboxes",
    argument: { name: "mailboxes", description: "Mailbox ids to listen to." },
    access: { from: mailboxAccess, resourceId: mailboxAccess.mailboxId, userId: mailboxAccess.userId },
    list: (db) => db.select({ id: mailboxes.id, label: mailboxAddressSql }).from(mailboxes),
  },
},
```

- `access` is a table or view of who can open which. The webhook editor
  lists what `list` returns.
- Core adds the argument (`mailboxes`) to MCP subscriptions and delivers only
  to people who can open the resource.
- A webhook gets the event only for the resources it names, and only while
  whoever saved it may still route them (administrators: any).

## Cron

`scheduled(controller, env, ctx)` runs on core's hourly cron (`17 * * * *`).
For a schedule of its own, list it in `WorkspaceModuleInfra`:

```ts
crons: ["0 3 * * *"], // five single-spaced fields
```

`scheduled` then also runs for it, with `controller.cron` naming the schedule
that fired. It never runs for another module's schedule. All modules together
may have at most five distinct schedules (Cloudflare's limit on Workers Free).

## Checks

The Worker refuses to start, or the deploy fails, if:

- two modules use the same name, permission, scope, webhook event, queue role
  or binding, or a binding core uses;
- two modules handle incoming mail (`email`);
- a module handles an event no module sends;
- a server factory returns a module with a different name than its
  `WorkspaceModuleInfra`;
- a cron schedule is malformed, or there are more than five;
- a protected resource is invalid (see [Protected resources](#protected-resources)).

In the browser, a Settings or Administration section, `person` or `team`
section, `notifications` block or share target whose id is taken is left out,
with an error in the console.

## Sending mail

With mail installed, other modules send and read mail through
`@open-workspace/email/module`. List `@open-workspace/email` as a dependency
(or a peer dependency, for a published module).

```ts
import { MailSendError, sendMail } from "@open-workspace/email/module";

const { messageId } = await sendMail(env, {
  mailboxId,
  userId, // who sends it: an active person who can send from the mailbox
  idempotencyKey: event.id, // the same key sends one message
  to: ["guest@example.com"],
  subject: "Standup",
  text: "See the invitation.",
  attachments: [
    {
      filename: "invite.ics",
      contentType: "text/calendar; method=REQUEST",
      content: ics,
    },
  ],
});
```

- The message is sent as if the person wrote it: stored in the mailbox's Sent,
  archived, and announced as `email.sent`.
- It throws `MailSendError` with `code` `FORBIDDEN` when the person can't send
  from the mailbox, or `INVALID` when the message is invalid.
- `mailEventData(event)` gives an `email.received` or `email.sent` event's
  `{ mailbox, email }`.
- `readReceivedMessage(env, { mailboxId, messageId })` gives a received
  message's raw MIME, with every part (an invitation's `text/calendar`, say),
  or null for a sent or deleted one.

### Without needing mail

A module that works without mail, like the calendar, doesn't import
`@open-workspace/email/module`. It reads mail's functions from core when mail
is installed, and lists `@open-workspace/email` as an optional peer
dependency (`peerDependenciesMeta`):

```ts
import { moduleServices } from "@open-workspace/core/module";
// Types only: declares mail's services, and bundles no mail code.
import type {} from "@open-workspace/email/module";

const mail = moduleServices("email"); // undefined without mail

if (mail) {
  try {
    await mail.sendMail(env, message);
  } catch (error) {
    if (!mail.isMailSendError(error)) throw error;
  }
}
```

`mail` has `sendMail`, `sendingMailboxes`, `teamMailboxes`,
`mailboxAccessOf`, `readReceivedMessage`, `mailEventData` and
`isMailSendError`. A module offers its own the same way: `services` in its
`WorkspaceModule`, with the type declared in core's `ModuleServices`
interface:

```ts
declare module "@open-workspace/core/module" {
  interface ModuleServices {
    email: MailServices;
  }
}
```

## Push notifications

People turn notifications on per browser under **Settings → Notifications**.
That one subscription serves every module. A module decides whom to notify:

```ts
import { sendPush } from "@open-workspace/core/module";

await sendPush(env, event.userId, {
  title: "Standup in 5 minutes",
  body: "Room 2 · until 10:30",
  url: `/calendar/${event.id}`, // a path in the app; opened when it's clicked
  tag: `event-${event.id}`, // a newer push with the same tag replaces it
  maxAgeMs: 60 * 60 * 1000, // how long it's worth showing late; 15 minutes if left out
});
```

- `sendPush` queues one delivery per device of the person, if they're active,
  and resolves once queued. A delivery is retried while the push service is
  down, and a device that is offline gets it when it's back, until `maxAgeMs`
  has passed (15 minutes unless given, a day at most).
- To let people choose what notifies them (mail does it per mailbox), keep
  the preference in your own tables and Settings section, and check it before
  calling `sendPush`.
- A module with its own push protocol (mail's JMAP push) gets the VAPID keys
  from `vapidConfiguration(env)`, and checks a URL it is given with
  `isPublicPushEndpoint`.

## Protected resources

A module that speaks its own protocol to apps (mail's JMAP; a calendar's
CalDAV, say) declares it as an OAuth protected resource. Apps then get tokens
issued for that endpoint alone ([RFC 8707](https://www.rfc-editor.org/rfc/rfc8707)),
and find where to sign in from its metadata
([RFC 9728](https://www.rfc-editor.org/rfc/rfc9728)).

```ts
// WorkspaceModule
routes: davRoutes, // serves /dav and everything under it
protectedResources: [{ path: "/dav", name: "Acme calendar (CalDAV)" }],
```

```ts
const davRoutes = new Hono<AppEnv>().use("/dav/*", async (c, next) => {
  const identity = await resourceAccessToken(c, "/dav");

  if (!identity) {
    c.header("www-authenticate", resourceChallenge(c, "/dav"));

    return c.text("Sign in with OAuth", 401);
  }

  // identity.user, identity.scopes (the module's, that the person may still use)
  await next();
});
```

- Core serves the metadata at `/.well-known/oauth-protected-resource/dav`, and
  accepts `https://<host>/dav` as a token's `resource`.
- A token for it carries only the module's `oauthScopes` (and identity
  scopes). It works only on routes that check it with `resourceAccessToken`.
  Tokens for `/api`, MCP or another resource are refused there, and this one
  is refused on them.
- `resourceChallenge` is the `WWW-Authenticate` value for a 401.
- An administrator's app that asks only for the module's scopes and names no
  resource gets a token for the module's first one (a mail app gets JMAP).
- List the path in `WorkspaceModuleInfra.routes` too. The Worker refuses to
  start if a path isn't lowercase segments, overlaps core's (`/api`, `/mcp`,
  `/oauth`, `/.well-known`, …) or another resource, has no route in the
  module's `routes`, or the module has no `oauthScopes`.

### App passwords

Some apps can't sign in with OAuth: Apple Calendar and Contacts send a user
name and password with Basic auth. A resource takes app passwords with
`appPasswords: true`:

```ts
protectedResources: [
  { path: "/dav", name: "Acme calendar (CalDAV)", appPasswords: true },
],
```

```ts
const identity = await resourceAccessToken(c, "/dav");

if (!identity) {
  const headers = new Headers();

  for (const challenge of resourceChallenges(c, "/dav")) {
    headers.append("www-authenticate", challenge);
  }

  return new Response("Sign in", { status: 401, headers });
}
```

- The person makes a password in Settings → App passwords and chooses the
  resources it may use. They sign in with their address as the user name.
- `resourceAccessToken` then accepts Basic auth with such a password, as well
  as Bearer tokens. The identity carries every module scope the person may
  use, and `appPasswordId` names the password.
- `resourceChallenges` adds a Basic challenge to the Bearer one. Apps only
  send a password when they are offered Basic.
- Only a hash of each password is kept, and the password is shown once.
  Revoking it, disabling the person or recovering their account signs the
  app out. An administrator who manages the person can revoke one from
  their page in People.

## Backups

With [backups](configuration.md#backups) on, the daily snapshot includes each
module that sets `backup` on its `WorkspaceModule`, one batch at a time:

```ts
backup: {
  // One batch; resolves to where the next one starts, or null when done.
  async export(env, snapshot) {
    const after = snapshot.cursor;
    const page = await notesAfter(env, after, 500);
    snapshot.writeLines("notes", page.map((note) => ({ id: note.id, title: note.title, body: note.body })));
    return page.length === 500 ? page.at(-1).id : null;
  },
  // The scopes of the routes that write a line's data.
  restoreScopes: () => ["notes.write"],
  // One line back from `import backup`: add it unless it exists.
  async restore(c, { folder, line, object }) {
    const note = noteLineSchema.parse(line);
    const added = await insertNoteIfMissing(c.env, note);
    return { status: added ? "restored" : "exists" };
  },
},
```

`snapshot` has:

| Field                                                           | What it does                                                                                              |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `cursor`                                                        | What the last batch returned.                                                                             |
| `writeLines(folder, lines)`                                     | Writes JSON lines. Use a folder for each kind of data that restores on its own.                           |
| `putObject({ body, size, sha256 }, { extension, contentType })` | Stores a file once and resolves to its name, `<sha256>.<extension>`. Put that name in a line as `object`. |
| `error(message)`                                                | Shown under **Administration → Backups**.                                                                 |

### Export

- Keep a batch to a few hundred subrequests. A repeated batch must write the
  same lines again.
- For `putObject`, `body` is a stream (an R2 object's `body`) or bytes. Pass
  the size and hex SHA-256 you recorded when you stored the file. Core
  streams it, so it needn't fit in memory. A wrong hash rejects and stores
  nothing. For bytes without a hash, use `backupObject(bytes)` from
  `@open-workspace/core/module`.
- An object already stored isn't read again. Objects no snapshot refers to
  are deleted.

```ts
const file = await env.FILES.get(row.r2Key);
const object = await snapshot.putObject(
  { body: file.body, size: row.size, sha256: row.sha256 },
  { extension: "bin", contentType: row.contentType }
);
snapshot.writeLines("files", [{ id: row.id, object }]);
```

### Restore

- `import backup` restores core's data, then passes each of the module's
  lines to `restore`. A restore can run again after a failure, so add what's
  missing and leave what exists.
- A line runs only if the administrator's sign-in holds the scopes
  `restoreScopes` returns; otherwise it's reported as skipped and sent again
  on the next run. Return the scopes of the routes that write the same data.
  Check a scope that depends on the object's content in `restore`, with
  `holdsScope(c, scope)`.
- A line that names an object gets it as `object`: `{ body, size, sha256 }`,
  with `body` streamed from the request. If the bytes don't match the name,
  the stream fails before its last byte. Store it with a call that
  fails when the stream does, such as R2's `put(key, object.body)`, and
  commit nothing before the stream ends. Read small objects with
  `new Response(object.body).text()`.
- Each object goes in one request, so it can be as large as Cloudflare
  allows for the plan: 100 MB on Free and Pro, 200 MB on Business, 500 MB on
  Enterprise. A larger one is reported as failed.

Data that sets the module up with people and teams, such as mail's addresses,
goes in core's part of the snapshot instead, through `backup.workspace`:

- `export(db)` returns it as JSON.
- `restore(c, data, context)` runs within core's restore, after people and
  teams and before SSO apps and webhooks. `context` maps each backed-up
  person to who they are here (`personId`). It returns `{ restored,
  resourceIds }`: how many of each it added, and each backed-up resource's
  new id, which core uses to restore webhooks that named it.

## Screens

The client entry default-exports a `ClientModule`. Screens are Effect UI
components (`effect/ui`, `effect/ui/html`, `effect/ui/kit`); there is no
React. Load each with `Component.lazy`, so it is its own chunk.

A screen is a view function: it gets `h` and a `ScreenContext` (`path`,
`search`, `dialog`, `user`, `workspaceName`, `logoUrl`, the module's
`seed`), and renders the module's component:

```ts
const notesScreen = <M>(h: Html.H<M>, context: ScreenContext) =>
  NotesPage(h, {
    key: "notes",
    props: { shared: context.path === `${NOTES_PATH}/shared` },
    fallback: lazyFallback(h),
  });
```

`lazyFallback(h, rows?)` from `@open-workspace/core/ui` shows loading rows
while the chunk loads, and if it didn't load (a deploy replaced the chunks
this tab was built with, or the connection dropped) a banner with Reload.

What a screen shows belongs in its URL, so Back undoes it and a link
opens it: a filter or a tab in the module's query keys
(`ClientModule.search`), and a dialog that edits something in `dialog`,
the page's `?dialog=`. Open and close one with `StepDialog.make({ dialog })`
(`null` closes it) from `@open-workspace/core/ui`, which makes each a step
Back undoes; name yours apart when a page has several (`signature:<id>`).
Confirmations and secrets shown once stay in the component's Model.

- A component's Model holds UI state only: drafts, menus, a `submitting`
  flag. Server data comes from queries, and what the screen shows from
  the URL.
- Derive queries and Commands from the shared API with `UiHttpApi`, over a
  client service the component provides itself (`Component.provide`). The
  host provides the `HttpClient`, the toasts (`ToastProvider`) and the
  Router.

```ts
// modules/notes/app/api.ts
export class NotesClient extends Context.Service<
  NotesClient,
  HttpApiClient.ForApi<typeof NotesApi>
>()("notes/NotesClient") {
  static readonly layer = Layer.effect(
    NotesClient,
    HttpApiClient.make(NotesApi)
  );
}

export class GetNotes extends UiHttpApi.QueryService<GetNotes>()(
  "notes/GetNotes",
  {
    api: NotesApi,
    client: NotesClient,
    group: "notes",
    endpoint: "list",
    staleTime: "30 seconds",
    tags: [NotesTag],
  }
) {}

export class CreateNote extends UiHttpApi.CommandService<CreateNote>()(
  "notes/CreateNote",
  {
    api: NotesApi,
    client: NotesClient,
    group: "notes",
    endpoint: "create",
    invalidates: () => [NotesTag],
  }
) {}
```

- Messages are past-tense facts (`SubmittedNoteForm`,
  `SucceededCreateNote`), Commands are named for what they do
  (`CreateNote`). Map a Command's result to messages where you issue it:

```ts
SubmittedNoteForm: ($) =>
  $.evolve({ submitting: true }).run(
    CreateNote.make({ payload: { title, body } }).pipe(
      Command.match({
        onSuccess: () => NotesPageMessage.SucceededCreateNote(),
        onFailure: (error) => NotesPageMessage.FailedCreateNote({ message: failureMessage(error) }),
      })
    )
  ),
```

- A toast is a message to the host's provider:
  `$.send(ToastProvider, { _tag: "RequestedAdd", toast: { id, title, type: "success" } })`.
- Kit components are controlled: the Model or a query holds their value,
  and every event they emit is handled.
- The app draws the rail and the page around a screen. Use the blocks from
  `@open-workspace/core/ui` and core's CSS classes and tokens (`page`,
  `group`, `row`, `btn`, `--ink-2`, …). A module's own stylesheet is imported
  from its client entry (`import "./notes.css"`).
- Navigating from a Command uses the Router's Commands
  (`Router.replace(NotesRoute, …)`, with `Router.Replace.layer` provided)
  over the module's own `Route.union`.
- `home` replaces core's Home (the first module with one wins), and
  `homePanels` add panels under the account card on core's Home. Core's
  Home is shown only with two panels or more (from every module; the account
  card and "Your apps" don't count); with fewer,
  "/" opens the first module's `app.path` and the rail has no Home.
- `finderSources` add a scope to the finder, the app's one search (the
  rail's Search, `/`, a phone's search circle). A source's `search(text,
  { user, path, search })` is an Effect over the app's `HttpClient` that
  returns rows (`title`, `detail`, `href`, an `icon` or `avatar`); `path`
  and `search` say where the app is, so it can search the open place. Each
  row is a link. `showAll(text, context)` is an optional first row that
  opens every match on the module's own screen: mail's "Show all mail
  results" opens the open folder's list with `?q=`, so Enter in the Mail
  scope gets there.

```ts
// A files module with its own search endpoint.
finderSources: [
  {
    id: "files.files",
    label: "Files",
    scope: "files",
    search: (text) =>
      Effect.gen(function* () {
        const client = yield* HttpApiClient.make(FilesApi);
        const { files } = yield* client.files.search({ query: { q: text } });

        return files.map((file) => ({
          id: file.id,
          title: file.name,
          detail: file.folder,
          href: `/files/${file.id}`,
          icon: FileText,
        }));
      }),
  },
],
```

- `background` is a view mounted while someone is signed in, e.g. for a
  realtime connection.
- `providers` and `layers` hold app-wide state the module's screens share.
  The app hosts them once on its root (`Component.provide`), so they outlive
  any screen. A provider is a headless component with `shares`
  (`Component.define`); components read it with `reads` and send to it with
  `$.send`, as they do with the toasts. Declare each one in
  `HostedProviders`, so screens that read it type-check. Its Commands'
  Layers go in `layers`, which also holds stateful services built once: a
  component that provides the same Layer value gets that instance.

```ts
// Mail's outbox finishes a draft's save after its composer closed.
const mail: ClientModule = {
  // ...
  providers: [MailOutbox],
  layers: [mailOutboxLayer, MailVersions.layer],
};

declare module "@open-workspace/core/ui" {
  interface HostedProviders {
    MailOutbox: typeof MailOutbox;
  }
}
```

- To save a request when the app opens, `bootstrap.load` on `WorkspaceModule`
  returns what the first screen needs, read with the session check. The
  module's query fetchers take it from `ModuleSeeds`
  (`@open-workspace/core/ui`): `take(module, key)` gives the module's part
  the first time `key` asks, within 20 seconds of the check, and nothing
  after, so a later fetch or a refetch after a change asks the server. Mail
  starts its mailbox list, folders and first page this way. The screen also
  gets it as `seed`.

## Settings and Administration

`settings` adds sections under **Settings**, at `/settings/<id>`. `admin`
adds sections under **Administration**, at `/admin/<id>`, shown only to
members with its `permission`. Each section's `view` gets the screen context
and `id` (an item in the section, from `/admin/<id>/<item>`).

```ts
admin: [
  {
    id: "notes",
    label: "Notes",
    title: "Notes",
    icon: ScrollText,
    permission: MANAGE_NOTES,
    view: (h) => NotesAdmin(h, { key: "notes-admin", fallback: lazyFallback(h) }),
  },
],
```

## People, teams and notifications

These `ClientModule` fields put a module's parts in core's screens:

| Field           | What it adds                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| `person`        | Panels on a person's page under **Administration → People**: `{ id, view }`; the view gets `personId`.  |
| `team`          | Panels on a saved team's page under **Administration → Teams**: `{ id, view }`; the view gets `teamId`. |
| `notifications` | Blocks on **Settings → Notifications**, below this device's switch, e.g. mail's choice of mailboxes.    |
| `personErasure` | A sentence on what `personErased` deletes, e.g. "Their notes are deleted.", for **Delete person**.      |

A `person` or `team` panel draws itself (Notes uses core's `card3` card) and
saves with its own buttons. Its endpoints check `can(c, "manage_people")` or
`can(c, "manage_teams")`, and an endpoint about a person checks
`userTargetRefusal(c, db, [userId])`, so only administrators act on an
administrator.

## Share targets

The installed app is in the system's share sheet. What is shared opens
**/share**, which lists the `shareTargets` on `ClientModule` that accept it, or
goes straight to the only one:

```ts
shareTargets: [
  {
    id: "notes.save",
    label: "Save as note",
    icon: NotebookPen,
    accepts: { text: true, files: ["text/*"] },
    href: () => "/notes/shared",
  },
],
```

- The app goes to `href`, and keeps what was shared for that screen. The
  screen reads it once with `takeSharedContent()` (in a Command): `title`,
  `text`, `url` (each may be null) and `files`, or null when there is none.
  Notes saves it as a note, then replaces the URL with `/notes`. Put what
  the screen needs to know in the path: the app keeps only the path of a
  module's URL when it hands over.
- `href(shared, { id })` gets a fresh `id` for each share, for what the
  screen makes of it (a draft's id), so `href` itself
  stays pure.
- With files shared, a target is offered if each file matches one of its
  `files` patterns (`"image/*"`, `"application/pdf"`, `"*/*"`). Otherwise
  it is offered if it accepts `text`.
- In Playwright, `shareToApp(page, shared)` from
  `@open-workspace/core/testing/e2e` shares the way the share sheet does.

## Slots

A module can let others add to its screens. It declares a slot named
`<module>.<slot>` on `ClientExtensions` from `@open-workspace/core/ui`, and
reads the entries with `moduleExtensions`, in the order the modules are listed:

```ts
declare module "@open-workspace/core/ui" {
  interface ClientExtensions {
    "calendar.eventActions": EventAction;
  }
}

const actions = moduleExtensions("calendar.eventActions");
```

Other modules add entries through `extensions` on their `ClientModule`. A
slot's types come from the module that declares it, so that module must be
installed.

### Mail's slots

Mail declares its slots in `@open-workspace/email/client`
([`extensions.ts`](../packages/email/app/extensions.ts)). Import it for its
types only; it adds no code to the app:

```ts
// modules/notes/app/client.ts
import type {} from "@open-workspace/email/client";

// tryPromise, not promise: a chunk that fails to load is an error mail shows.
const mailParts = Effect.tryPromise({
  try: () => import("./mail-parts.ts"),
  catch: () => "Notes couldn't load. Reload the page and try again.",
});

const notes: ClientModule = {
  // …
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
  },
};
```

An action's `run` is an Effect over the app's `HttpClient`. Its success can
name what happened ("Note created"), which mail shows; a failure's message is
shown as the error. Views are Effect UI view functions that mail draws in its
own dialogs, cards and panels.

| Slot                      | Shown                                                                     |
| ------------------------- | ------------------------------------------------------------------------- |
| `email.messageActions`    | In a message's **More actions**.                                          |
| `email.attachmentActions` | In an attachment's menu.                                                  |
| `email.messageCards`      | Above a message's text when it has a part of a given content type.        |
| `email.everyMessageCards` | Above every message's text; hides itself with nothing to say.             |
| `email.composerSources`   | In the composer's attach menu, opened in a dialog; picks files to attach. |
| `email.composerInserts`   | In the composer's toolbar; inserts text or a link at the cursor.          |
| `email.recipientSources`  | In the recipient fields' suggestions, after mail's own.                   |
| `email.messagePanels`     | Beside the conversation, or in a sheet on narrow screens.                 |

- A recipient source's `search(query)` is an Effect over the app's
  `HttpClient` too. Mail interrupts it when the text changes, and one that
  fails or takes over 2 seconds adds nothing.
- Prefix an entry's `id` with the module's name, so it is unique in its slot.

## Test locally

`@open-workspace/core/dev` runs the workspace on your computer with demo data
and a demo sign-in. You don't need a Cloudflare account.

```ts
// dev.run.ts
const { stack, stackName } = devWorkspaceStack({
  stack: "NotesExampleDev",
  modules: [Notes()],
  seed: [demoSeed],
  port: 5180,
});
export { stackName };
export default stack;
```

Run `ALLOW_MOCK_AUTH=true alchemy dev dev.run.ts`, open the app, and choose
**Open the demo as an administrator**.

For automated tests, see how the Notes example uses
`@open-workspace/core/testing` and `/testing/e2e`. Projects that use them need
`@alchemy.run/test` in their devDependencies, and Playwright must run under Bun
(`bun --bun playwright test`).
