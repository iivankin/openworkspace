# Webhooks

A webhook sends an HTTP request to your endpoint when something happens, such
as a person joining or an email arriving.

## Add an endpoint

1. Open **Administration → Webhooks**. You need to be an administrator or have
   the "Manage webhooks" permission.
2. Enter the endpoint's URL and choose its events.
3. For email events, select the inboxes to cover, from those you can access.
   For mail sent to an alias, select the inbox it delivers to.
4. Save, and copy the signing secret. It's shown only now and when you rotate
   it.

A delivery that fails (an error, a timeout after 10 seconds, a redirect or a
status other than 2xx) is tried again, up to five attempts in all.

If the person who saved an endpoint loses access to one of its mailboxes, that
mailbox's mail is skipped. Someone with access to all of them can choose
**Resume delivery with my access**.

## Events

| Event             | When it's sent                                           |
| ----------------- | -------------------------------------------------------- |
| `user.joined`     | An invited person finishes registering                   |
| `user.updated`    | An administrator changes a person's name, role or status |
| `user.deleted`    | An administrator deletes a disabled person               |
| `mailbox.created` | A personal or shared mailbox is added                    |
| `mailbox.updated` | A mailbox's display name or members change               |
| `mailbox.deleted` | A mailbox is permanently removed                         |
| `email.received`  | Mail arrives in a covered mailbox                        |
| `email.sent`      | Mail is sent from a covered mailbox                      |
| `webhook.test`    | Someone chooses **Send test** on the endpoint            |

Modules can add their own events.

## Payloads

Every delivery is a JSON `POST` with this envelope:

```json
{
  "id": "evt_…",
  "type": "user.updated",
  "createdAt": "2026-12-07T10:00:00.000Z",
  "data": {}
}
```

`id` is the event's, the same for every endpoint that gets it. `createdAt` is
when it happened. `data` depends on `type`, below. Fields may be added in
minor releases, but not removed or renamed, so ignore fields you don't know.
Times are ISO 8601 in UTC.

`data` is read when the delivery is sent, so a retry can carry newer values
(a later name, say). `user.deleted` and `mailbox.deleted` carry what was there
just before.

### `user.joined`, `user.updated`, `user.deleted`

```json
{
  "user": {
    "id": "usr_…",
    "name": "Ada Lovelace",
    "email": "ada@acme.com",
    "role": "member",
    "status": "active",
    "createdAt": "…",
    "updatedAt": "…"
  }
}
```

`email` is the address they sign in with. `role` is `admin` or `member`;
`status` is `invited`, `active` or `disabled`.

### `mailbox.created`, `mailbox.updated`, `mailbox.deleted`

```json
{
  "mailbox": {
    "id": "mbx_…",
    "address": "support@acme.com",
    "displayName": "Support",
    "kind": "shared",
    "ownerUserId": null,
    "teamId": "team_…",
    "delivery": "inbox",
    "aliasOf": null,
    "forwardTo": [],
    "catchAll": false,
    "isPrimary": false,
    "createdAt": "…",
    "updatedAt": "…"
  },
  "members": [{ "userId": "usr_…", "permissions": ["send_mail"] }]
}
```

| Field                   | Meaning                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------- |
| `kind`                  | `personal` (`ownerUserId` set) or `shared` (`teamId` set)                             |
| `delivery`              | `inbox`, `list` (copies to each team member), `alias` or `forward`                    |
| `aliasOf`               | The mailbox an alias delivers into                                                    |
| `forwardTo`             | The outside addresses a forward sends to                                              |
| `catchAll`              | Gets mail for addresses on its domain that nothing else takes                         |
| `isPrimary`             | The address its owner signs in with                                                   |
| `members`               | Who can open it: its owner, or its team's members. Empty unless `delivery` is `inbox` |
| `members[].permissions` | `send_mail` when they may send from it; empty when they only read                     |

### `email.received`, `email.sent`

```json
{
  "mailbox": { "id": "mbx_…", "address": "support@acme.com", "…": "…" },
  "email": {
    "id": "…",
    "conversationId": "conv_…",
    "direction": "incoming",
    "from": { "name": "Grace", "address": "grace@example.com" },
    "to": [{ "name": null, "address": "support@acme.com" }],
    "cc": [],
    "bcc": [],
    "replyTo": [],
    "subject": "Invoice 42",
    "body": { "text": "Hello…", "html": "<p>Hello…</p>" },
    "attachments": [
      {
        "id": "…",
        "filename": "invoice.pdf",
        "contentType": "application/pdf",
        "size": 48213,
        "contentId": null,
        "disposition": "attachment"
      }
    ],
    "authentication": {
      "verdict": "verified",
      "spf": "pass",
      "dkim": "pass",
      "dmarc": "pass"
    },
    "spam": false,
    "occurredAt": "…"
  }
}
```

- `mailbox` has the same fields as in `mailbox.*` events.
- `direction` is `incoming` for `email.received` and `outgoing` for
  `email.sent`. `occurredAt` is when it arrived or was sent.
- `from` is null when the message has no sender. `body.html` is null for a
  plain-text message. Attachments are listed without their contents.
- `authentication` is how the sender checked out, for received mail; null for
  sent mail or when it is unknown. `verdict` is `verified`, `unverified`,
  `suspicious` or `unavailable`. `spf`, `dkim` and `dmarc` are a result such
  as `pass`, `fail` or `none`, or null; `dkim` is `pass` when any signature
  passed.
- `spam` is whether the message was in Spam when the delivery was sent.

### `webhook.test`

```json
{ "message": "OpenWorkspace webhook test", "sentAt": "…" }
```

It goes only to the endpoint it was sent from, whatever events it chose.

## Verify deliveries

Deliveries follow [Standard Webhooks](https://www.standardwebhooks.com/). Verify
them with any of its libraries:

```ts
import { Webhook } from "standardwebhooks";

// Throws if the signature is wrong or the timestamp is too old.
const event = new Webhook(secret).verify(rawBody, headers);
```

Each request carries these headers:

```text
webhook-id: whd_…
webhook-timestamp: 1787580000
webhook-signature: v1,<base64 HMAC-SHA256 of "id.timestamp.body">
```

`webhook-id` is the delivery's: it stays the same on retries, so use it to
skip duplicates. The event type is in the payload's `type` field.

## Declare endpoints in code

`Webhook` in `alchemy.run.ts` declares an endpoint. Its signing secret is
created on deploy, so you can pass it to the receiving Worker:

```ts
Effect.gen(function* () {
  const billing = yield* Webhook("Billing", {
    name: "Billing",
    url: "https://billing.acme.com/hooks/workspace",
    events: ["user.joined", "user.updated"],
  });
  yield* OpenWorkspace({
    hostname: "mail.acme.com",
    domains: ["acme.com"],
    webhooks: [billing],
  });
  yield* Cloudflare.Worker("BillingWorker", {
    main: "./billing/worker.ts",
    env: { WORKSPACE_WEBHOOK_SECRET: billing.secret },
  });
});
```

Endpoints declared in code cover every mailbox and are read-only in the admin
UI.
