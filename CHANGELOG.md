# Changelog

What changed in each OpenWorkspace release, for the people who run a
workspace. Every package (`@open-workspace/core`, `@open-workspace/email`,
`@open-workspace/calendar`, `@open-workspace/create`) shares one version. To update, see
[Deploy → Update](https://openworkspace.dev/docs/deploy#update).

## 0.11.6 — 2026-12-29

### Added

- `bun create @open-workspace` counts installs anonymously: a finished deploy
  sends one empty request, and only the number per day is kept.
  `DO_NOT_TRACK=1` opts out. See
  [Telemetry](https://openworkspace.dev/docs/deploy#telemetry).

### Fixed

- On an iPhone, the installed app no longer opens with its header under the
  clock, out of reach. iOS sometimes leaves the app over the whole screen; its
  pages, messages, search and dialogs now keep below the status bar themselves.

## 0.11.5 — 2026-12-27

### Fixed

- A reply to mail with a List-ID goes where its Reply-To asks, as trackers'
  notifications and newsletters need; it went to the From address. A Reply-To
  that is the list itself is still left out of a private reply. A Reply-To at
  another organization's domain is now warned about in newsletters and list
  mail too.
- The first deploy of a new workspace no longer fails at the end with "Could
  not reach the Worker", or with "domain is not an enabled sending subdomain".
  It asked for the workspace's address before the address existed, and the
  network then went on answering that it doesn't, to the browser as well.
- Destroying a workspace, or turning MTA-STS off, deletes the `_mta-sts`
  record the deploy made. In workspaces deployed before this release it still
  stays. A deploy now stops at a different CNAME there instead of replacing it.
- Email Routing and Email Sending that were on for a domain before the workspace
  stay on when the domain or the workspace is removed. Routing was always turned
  off, and with it any forwarding you had. For domains deployed before this
  release it still is.
- A domain that already uses Email Sending no longer stops the first deploy.
- A new domain without a DMARC record gets the documented `p=none`. Cloudflare
  could add its own `p=reject` first, which turns away mail other services send
  as your domain. Check `_dmarc` if you didn't set a policy.

## 0.11.4 — 2026-12-26

### Changed

- A new-mail notification waits up to a day for a phone that is offline. It
  was dropped after 15 minutes.
- The AI spam check sees what the sender's organization sent the mailbox
  before, so product news, newsletters and offers from services you use stay
  out of Spam, and so do sign-in notices and one-time codes.

### Fixed

- The browser tab names the page you're on: Home, Calendar, a section of
  Settings, or an open conversation's subject. It said only the workspace's
  name, and the folder's for a conversation.
- A device whose browser dropped its push subscription, as iOS can, gets
  notifications again the next time the app starts, without a question. Only a
  browser that wants a click for it still asks.

## 0.11.3 — 2026-12-26

### Changed

- Colors, a team inbox's icon and other choices of one can be picked with the
  arrow keys, and a form's error stays under its field until the value is
  right, on booking pages, events and app passwords too.

### Fixed

- A search closed by swiping back no longer comes back for a
  moment to fade out.
- A list or a form that has loaded stays on screen when refreshing it fails,
  and its buttons keep working: booking pages, mail rules, teams, connected
  apps, sessions and others. An open booking page's dialog no longer closes
  with what was typed in it.

## 0.11.2 — 2026-12-26

### Changed

- The calendar and Home's Today panel open with their events already there,
  and the calendar opens from the rest of the app with its days drawn at once.
- Pages move less while they load: the calendar keeps a line for all-day
  events, Home holds the room its mail will take, and "Update available" in
  Administration no longer pushes the menu down.

### Fixed

- Going from the calendar's agenda to a day keeps it at the morning, instead
  of jumping there once the events come.

- Closing the search no longer flashes an empty screen: its results fade out
  with it.
- On an iPhone, the bar under the clock returns to the page's colour after a
  dialog closes, instead of staying grey.
- Your account's card on Home darkens a little under the pointer, like the
  rest of the app, instead of turning white.
- The ring around your photo in the side bar is round again when Settings are
  open.

## 0.11.1 — 2026-12-26

### Upgrade notes

- If one of your domains answers WebFinger itself, as a Mastodon server does,
  set `webfinger: false` in `alchemy.run.ts` before you update.
- If you deploy a workspace with the calendar using an API token, give the
  token **Turnstile: Edit**.

### Changed

- WebFinger is on by default, so apps such as Tailscale find your workspace
  from an address on your domains.
- The deploy creates the Turnstile check on the calendar's booking form.
  `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` in `.env` are no longer
  read.

## 0.11.0 — 2026-12-26

### Upgrade notes

The update doesn't add the calendar by itself. To add it, after
`bun run update`:

1. `bun add --exact @open-workspace/calendar@0.11.0`
2. In `alchemy.run.ts`, add
   `import { Calendar } from "@open-workspace/calendar/alchemy";` and
   `modules: [Email(), Calendar()]`.
3. `bun run deploy`

### Added

- The calendar (`@open-workspace/calendar`, `Calendar()` after `Email()`):
  - day, week, month and agenda views;
  - events that repeat in their own time zone;
  - guests invited by mail;
  - today's events on Home;
  - reminders as notifications.
- Teams' calendars: turn one on from the team's page in Administration →
  Teams, and everyone on the team sees it and can add and change its events.
- Invitations in mail show a card above the message with Accept, Maybe and
  Decline, and the clashes with your day. A reply or cancellation changes
  an event only if the sender's domain passed DMARC and the sender is the
  organizer (or the guest who replies).
- Booking pages at `/book/<your-link>`:
  - working hours, a break after each meeting, notice, horizon and a daily
    cap;
  - a guest can cancel or move a booking from their email;
  - a time is booked once, even when two guests ask at the same moment;
  - teams have their own at `/book/<team>`: each meeting goes to whoever is
    free, shared out evenly, or takes everyone together.
- Subscription links for phones and other calendars (without guests'
  addresses; they end when the person is disabled), `.ics` import checked
  as the app checks an event, and the calendar in the daily backup.
- CalDAV at `/caldav`, found from `/.well-known/caldav`, for Apple
  Calendar, DAVx⁵, Thunderbird and other calendar apps. They sign in with an
  app password or with OAuth. If you change your answer to an invitation in
  the app, the answer goes to the organizer.
  - Settings → Calendar makes a profile that adds the calendars to an
    iPhone, iPad or Mac without typing a server or a password: scan the QR
    code, or download it on the device.
  - Apps sync only what changed (sync tokens), including changes made in
    the web app or by mail.
  - Guests of events saved in an app are invited, updated and cancelled by
    mail, as in the web app.
  - An app sees colleagues' busy times (free-busy) when you add them as
    guests, without what the events are.
  - Moving an event to another calendar in an app tells no one; deleting
    one tells its guests a couple of minutes later.
- App passwords (Settings → App passwords) for apps that can't sign in with
  OAuth. Each works only where you chose and is shown once. Revoking it,
  disabling the person or recovering their account signs the app out.
  Modules turn them on for a protected resource with `appPasswords: true`,
  and `resourceChallenges` offers Basic auth. Administrators see a person's
  app passwords on their page in People, and can revoke one.
- `bun create @open-workspace` asks which modules to install: Mail and
  Calendar, both checked (`--modules email,calendar`, `email`, `calendar` or
  `none`). Without Mail it skips the mail domains' checks and AI. With the
  calendar and an AI provider, it also asks whether the model may look for
  appointments in incoming mail (`calendar.mail_events`; off with
  `--no-mail-events`). `bun run update` updates the calendar too.
- `bunx @open-workspace/create import calendar` brings calendars from `.ics`
  files and Google Takeout, or everyone's from a Google Workspace (a service
  account) or Microsoft 365 (an Entra app). Guests aren't emailed. Running it
  again brings what changed there, and keeps what changed here since.
  "Manage calendars" lets someone import for others. The setup wizard offers it
  after a deploy.
- The calendar works without mail (`modules: [Calendar()]`): events,
  reminders, booking pages, subscription links and CalDAV, without guests or
  booking emails. Modules use another module's Worker functions when it's
  installed through `moduleServices` (mail offers its own as
  `moduleServices("email")`), and a handler for an uninstalled module's
  events no longer fails the deploy.
- `bunx @open-workspace/create import backup`, run in the workspace's project,
  finds its backups in Cloudflare, asks which to restore and copies it itself.
  A restore also brings back people's photos and the members of teams declared
  in `alchemy.run.ts`, and says at the end what is left to do.
- A module whose AI feature name `ai.features` can't take fails the deploy
  with its name, instead of offering a feature no one can turn on.
- Modules can put a card above every message (`email.everyMessageCards`),
  beside those for a kind of attachment (`email.messageCards`).

### Fixed

- Closing a dialog a link opened no longer goes back to an unrelated page
  when Back had closed another dialog just before.
- The mail app loads on Safari 16 and older Chrome, which don't know a
  newer kind of regular expression its team address icons used.
- The app shows even when one of its screens' code is slow to download;
  that screen loads when opened.
- A team inbox switched to forward or alias saves even when its icon field
  held something that isn't an emoji. A new team inbox's preview no longer
  shows an Auto colour other than the one it gets.
- On a phone, an open message's header keeps the sender's name readable, with
  the time and delivery under it, and a dark message no longer shows through
  the bar above it.
- An answer to a newsletter stays in its conversation. It used to open a
  conversation of its own, as a private answer to a group does.
- On a phone, fields for addresses, links and handles no longer capitalize or
  "correct" what you type, and show the keyboard with `@`.
- A sorting rule that can't be saved yet takes you to the field to fix. On a
  phone it could be above the screen, and the button seemed to do nothing.
- On a phone, the tab bar no longer covers a page's form while you type.
- After Back and a reload, mail stopped showing new messages until the next
  reload.
- A reply opened from the top of a long conversation comes into view, and
  typing in it brings its text back. Cc, Bcc and Reply-to take focus as they
  open; a forward starts in To.
- On a phone, a new message to many people keeps room for its text.
- "Insert signature" puts it on a line of its own, and only once.
- Another folder's list starts at its top, and the mouse wheel scrolls the
  folder strip.
- Back closes Block, Unsubscribe, "Filter messages like this" and
  Administration → Blocked senders' dialog.
- Escape while renaming a folder cancels the rename, not the whole dialog.
- Dialogs open on their first field, not on the close button, and long titles
  wrap.
- Forms in Administration name the field to fix: a team's taken handle, an
  app's redirect URLs and origins, an address that can't be created, and
  forwards the server would refuse.
- A date or time that can't be read is asked for again. The old one used to be
  saved instead.
- "/" typed in an open list no longer opens search.
- Escape, a click outside or × no longer drop what you wrote in an auto-reply,
  a signature or a rule made from a message: they ask first. Cancel still
  closes at once.
- A single sign-on app's Edit dialog changes only its own fields; it used to
  drop or save what you had changed under Access or Advanced. Saving with a
  mistake on another tab opens that tab.
- Settings → Connected apps also lists the apps an administrator added.
- Signing in from an app that is unknown or turned off shows a page saying so,
  not raw text.
- A logo that isn't square shows whole, not stretched.
- On an iPhone, a short settings page no longer scrolls away into an empty
  screen, and mail search results open at their top.
- The time and "today" are right as soon as the app comes back from the
  background. They could stay hours behind for up to a minute.
- A message whose sending fails after you left it stays in Drafts. After a
  failed send, the composer keeps the error and the focus, and ⌘/Ctrl + Enter
  sends again.
- A file dropped on a message's text is attached once, not twice.
- Mail you archived doesn't come back when the list fails to refresh, a failed
  bulk action keeps your selection, and the previous folder's mail can't be
  opened or deleted while another folder loads.
- A conversation that couldn't be opened has a "Try again" button.
- A quote from Outlook folds like others, instead of showing twice.
- Previews of HTML-only mail read as text: no capitals, no link addresses.
  Hebrew and Arabic mail reads from the right.
- Lists pasted from Word stay lists.
- Someone with several mailboxes of their own sees their addresses, not "Me"
  twice.
- People managers see an administrator's addresses without buttons the server
  refuses.
- Back on "Discard this draft?" closes only the question.
- A time typed with a dot ("9.15") is read.
- Senders' logos (BIMI) show again in the list and in messages. The rewritten
  mail app had lost them.
- Dates and times follow the device's language settings for the week's first
  day and the 24-hour clock. "5/6/27", "5/6" and "May 6" typed into a date
  are read.
- Returning to a reply right after leaving it opens what you typed last. It
  could open an older copy that then couldn't be saved or sent.
- Changing a message's sender changes its signature too, unless you edited
  it. The sender can be changed again after you remove an attached file.
- A shared inbox no longer marks a colleague's answer "You".
- With the keyboard, focus stays in the reading pane after Next, Previous,
  sending a reply and Undo, and on Save buttons in Administration.
- The PDF preview no longer turns the app's fields dark on a computer in dark
  mode.
- A single sign-on app you have no team for shows a page saying so, not raw
  text.
- A recovery link works in a browser that is still signed in, and says whom it
  signs out. An invitation opened there says it's for a new account.
- Some screens' own layout was lost to the app's base styles: a permission
  request, sign-in on a phone, and lists in Administration.
- Losing a shared mailbox while you read or write in it says so. It used to
  switch to another mailbox without a word.
- Everything in Settings and Administration that couldn't be loaded has a
  Retry button.
- "New webhook" and "New team" ask before dropping what you typed.
- Search results show the words that matched, and Sent shows whom you wrote to
  with their colour.
- Enter in a message's subject moves to its text.
- Minimized messages fit side by side, and notices no longer cover the
  composer.
- Tables sent from the composer keep their borders in other mail apps.
- Initials no longer show half of an emoji.
- A phone held sideways shows the top of a dialog, and a field at its end stays
  above the keyboard.
- Someone whose only extra permission is "Import mail" no longer sees an
  Administration icon that leads to Home.
- On a tablet, dialogs, search and the composer stay above the keyboard, and a
  reply's text stays in view.
- Sent mail keeps its blank lines and repeated spaces in other mail apps, and
  Hebrew and Arabic paragraphs read from the right.
- Removing a file from a message returns focus to its text, and forwarding
  more than 10 files says at once how many to remove.
- Selected mail that has left the list is no longer counted or acted on.
- A conversation stays open in Inbox when its folder is deleted.
- A message without text says so, and the unnamed files of a delivery report
  get names that open.
- Team managers are offered only the people they may manage.
- Settings → Sessions lists this device first, and its question names the
  session you revoke.
- A team's handle made from an accented name keeps its letters.
- A phone held sideways has room to write: the composer's fields were a thin
  strip above the keyboard, and the side icons scrolled the whole page.
- The list names the people in a conversation after you reply to them, not
  only you.
- "Add attachments" opens the file picker at once when files can come only
  from your device.
- Turning on notifications says so when the browser's notification service
  doesn't answer. It used to wait forever.
- Mail about an event in another year gives the year.
- A reply stays in view while you write it when a new message comes in above.
- Forwarded newsletters leave out text their sender had hidden, and tables keep
  their lines.
- Lists keep their numbers and bullets in a message's plain-text version, and
  automatic replies lose the gaps in theirs.
- Pictures you send are no wider than the message.
- Minimized messages no longer cover the account button or "New message".
- A single sign-on link opened twice or too late shows a page that says so.
- The field you type in has a blue border again.
- Ctrl K and ⌘K open search.

## 0.10.4 — 2026-12-19

### Fixed

- Closing a dialog (Edit, a new address, a signature) or search goes back
  to the page under it, so Back (or iOS's swipe) afterwards leaves the
  page instead of opening the dialog again.

## 0.10.3 — 2026-12-18

### Fixed

- On a phone, tapping search's field again no longer throws the screen up
  for a moment, the page doesn't show through between the field and the
  keyboard, and the field rides up and down with the keyboard.

## 0.10.2 — 2026-12-18

### Fixed

- On a phone, search's results stay on screen when the keyboard opens
  again (iOS pushed them up out of view), and closing search fades into
  the page instead of flashing.
- On a touch screen, a row or button no longer stays grey after a finger
  held it: hover styles apply only where a pointer hovers.

## 0.10.1 — 2026-12-18

### Fixed

- On a phone, search stays above the keyboard (an installed iOS app laid
  it out behind it), and its close button is round again.
- On a phone, New message sits above the search button, clear of the tab
  bar on phones with a home indicator, and the mailboxes' unread badges
  aren't cut off at the top.
- Mail's list no longer scrolls sideways when a row's name or subject is
  long: it ellipsizes, and the time stays in view.

## 0.10.0 — 2026-12-18

### Added

- A shared inbox can have an emoji and a colour, picked in its address's
  editor under **Teams**. The mail app shows the emoji in place of its
  initials and takes on the colour while it is open. Backups keep both.

### Fixed

- Moving around the app no longer shows a placeholder that the screen then
  pushes aside: the app loads its screens' code before it first shows, as
  0.8.0 did. Every loading placeholder (mail's skeletons, the account
  card's, a spinner) now waits 150ms before it shows, as loading rows
  already did, so a quick load shows none.
- A section's styles no longer reach other screens: **People**' Invite
  person sits beside the heading again, and **Delete this team** has its
  gap.
- A personal mailbox no longer says "Viewed by" under your own messages:
  only a shared inbox shows who read them, as before 0.9.0.
- In **Folders**, the move arrows sit at the end of every row.

## 0.9.0 — 2026-12-18

### Upgrade notes

For module authors:

- A module's browser part is written with Effect UI (`effect/ui`) instead
  of React. `ClientModule` takes view functions; see
  [Modules](https://openworkspace.dev/docs/modules). `react` and
  `react-dom` are no longer peer dependencies.
- A module's JSON API is an Effect `HttpApi` group, set as
  `WorkspaceModule.httpApi`. Hono routes still work for files and other
  binary responses.
- Mail's extension points are declared by `@open-workspace/email/client`.
- `@open-workspace/core/theme.css` is gone.

### Changed

- A new design for the web app: one rail on the left with Home, your apps
  and search, a floating tab bar on phones, and a Home page with your
  account, unread mail and the apps you can sign in to.
- The app has one light theme for now: the dark theme and Settings →
  Appearance are gone.
- People who manage the workspace reach Administration from the rail,
  above their photo, as well as from Settings.
- Home is shown only when it has at least three widgets on it (the apps'
  panels such as unread mail, and the apps you can sign in to; your account
  card doesn't count). Otherwise the workspace opens in its first app, and on phones the
  tab bar shows your account where Home would be.
- The mail list's header is simpler. Unread and Manage folders sit at the
  end of the folder pills. Refresh is gone, since the list keeps itself up
  to date; Retry still shows when an update fails. Sorting rules, AI sorting
  and blocked senders moved to Settings, each with a mailbox picker when you
  can open shared mailboxes.
- Search opens with `/` or by typing a letter anywhere outside a field.
- One search for everything: the mail list's own search field is gone.
  Search's Mail scope finds conversations in the open folder, and Enter (or
  "Show all mail results") opens that folder's list filtered by your
  words, marked "Results for …" with a button that clears it. The search
  stays in the address, so Back, Forward and reload keep it.
- What a screen shows is in its address, so Back undoes it and a link
  opens it: the Unread filter, search (`?find=`), an attachment's preview,
  a message's side panel, the folders dialog, People's
  search, an app's tab, and the dialogs that edit something (a person, a
  team, an app, an address, a signature, an auto-reply, the workspace
  name, the release notes). Opening and closing each is a step of its
  own; typing in a search and switching tabs aren't.
- The composer uses OpenWorkspace's own editor. Messages are written in the
  same HTML, with these differences:
  - Markdown shortcuts such as `**bold**` are no longer applied while you
    type or paste.
  - Text typed right after a link isn't added to the link.
  - Pasted links keep only their address.
  - Copied text names attached files instead of showing a placeholder.
  - Pasting a table from Excel or Numbers no longer also attaches a picture
    of it.
- Several compose windows can stay open, minimized at the bottom.
- A signature, an auto-reply and a forward destination each have their own
  Save.
- Leaving a message you're writing is held only while it has unsaved edits
  or uploads: the draft is saved first, then the move goes on. A message
  that is already sending finishes even if you close its window.
- Live mail updates reconnect as soon as the browser is back online.

### Fixed

- Links in the editor can't use look-alike schemes such as `javaſcript:`.

## 0.8.0 — 2026-12-08

### Upgrade notes

The first deploy upgrades Alchemy's state store in your Cloudflare account
and asks first; in CI, deploy with `--yes`.

In `alchemy.run.ts`:

- `apps` is now `ssoApps`.
- `Team({ slug })` is now `Team({ handle })`.
- AI features sit under the module that offers them:
  `ai: { features: { email: { classification, translation } } }`.

For integrations:

- Webhook payloads have a documented shape. `email.*` events no longer carry
  `aiClassification`, `transportState`, `transportError` or
  `deliveryStatuses`, `from` is one address or null instead of a list, and
  `authentication` is a short summary. In `mailbox.*` events, `mailbox` has
  no `domain`, and `members` sits next to it, with `permissions` in place of
  `canSend`. See [Webhooks](https://openworkspace.dev/docs/webhooks).
- The MCP tool `list_addresses` is now `list_workspace_mailboxes`.
- `/api` is the web app's own and can change in any release. Use MCP, JMAP
  and webhooks.

For module authors: packages export only their public entry points, and
`hono`, `drizzle-orm`, `react` and `zod` are peer dependencies.

### Added

- `bun create` stops early on an account without Workers Paid, and lists the
  Email Routing rules a mail domain already has.

### Changed

- A mail domain must be a zone of its own: a deploy with a subdomain in
  `domains` stops before setting up mail.
- Removing `backups` keeps the backup bucket instead of failing every later
  deploy.
- Alchemy 2.0.0-beta.88, Effect 4.2 and Bun 1.4.5.

## 0.7.5 — 2026-12-06

### Changed

- New projects using OpenAI directly get `gpt-6-luna` for AI sorting and
  translation, as with Cloudflare.

### Fixed

- AI sorting tells business proposals from promotion better.

## 0.7.4 — 2026-12-06

### Added

- Mail apps that ask for the IETF's mail scope
  (`urn:ietf:params:oauth:scope:mail`) get mail access, and a mail app that
  names no resource can use JMAP. Allodia Mail & Calendar and Sterna Mail now
  sign in. [MCP and JMAP](https://openworkspace.dev/docs/mcp-and-jmap#apps-that-work)
  lists the apps that work.
- Web mail apps on other sites can call JMAP: it answers CORS for any origin,
  since it takes only bearer tokens.

## 0.7.2 — 2026-12-06

### Added

- Sessions are bound to the device in browsers that support Device Bound
  Session Credentials (Chrome on Windows and macOS): a stolen session
  cookie no longer signs in elsewhere. Sessions from before are bound the next
  time the app opens in such a browser. Other browsers sign in as before.
- `signIn: { sessions: "device-bound" }` keeps sessions only in browsers
  that bind them to the device; elsewhere, sign-in explains why it can't
  keep you signed in. Sessions from before that no browser bound sign out.
- `signIn: { passkeys: "device-bound" }` in alchemy.run.ts takes only new
  passkeys that stay on one device, such as a security key, and refuses
  synced ones (iCloud Keychain, Google Password Manager, password managers).
  Passkeys added before keep working.
- `webfinger: true` answers WebFinger on the workspace's domains with the
  workspace as the OIDC issuer, so apps that find it from an address, such
  as Tailscale, can use it for sign-in.
- MTA-STS is on: Gmail, Microsoft 365 and other senders that honor it
  deliver to your domains only over TLS. `Email({ mtaSts: false })` turns it
  off, for a domain that also gets mail elsewhere or serves its own MTA-STS
  policy: set it before upgrading such a domain, or the deploy stops at its
  `_mta-sts` or `mta-sts` record.
- The deploy adds the workspace's report address to each domain's DMARC
  record, keeping its policy, or creates one that only reports.
  `Email({ dmarc: { policy } })` sets the policy; `dmarc: false` leaves the
  record alone.
- **Administration → Delivery reports** shows the daily reports senders and
  receivers mail to `tls-reports@` and `dmarc-reports@` on your domains:
  mail delivered to you over TLS, and who sent mail as you and whether it
  passed DMARC.
- Mail apps that ask only for an address find JMAP at
  `https://<mail domain>/.well-known/jmap`.

### Upgrade notes

- The deploy now adds Worker routes on each mail domain
  (`/.well-known/jmap`, and `/.well-known/webfinger` with `webfinger`) and
  the custom domain `mta-sts.<domain>`. Deploying with `alchemy login`
  needs nothing more; an API token needs **Workers Routes: Edit** on those
  zones. The routes answer only where the domain is proxied by Cloudflare.
- A domain that already has an MTA-STS policy of its own needs
  `Email({ mtaSts: false })` before this deploy (see Added).

## 0.7.1 — 2026-12-05

### Fixed

- SCIM provisioning works: every sync failed on its first request with
  "Illegal invocation".
- Senders' BIMI logos download again; each failed with "The logo could not be
  downloaded".
- The consent screen asks to "See your teams that can use this app".

### Changed

- The deploy applies SSO apps and webhooks declared in alchemy.run.ts once
  the Worker is live, instead of the Worker on a later request. A team an
  app names that doesn't exist fails the deploy and names it.
- Teams can be declared in alchemy.run.ts with `Team`: their name, handle
  and description, read-only in the admin UI. People are put on them in the
  workspace. A team with the handle that exists is taken over.

## 0.7.0 — 2026-12-04

### Changed

- A team member's "send" switch is a team permission now, so other modules
  can add their own per-member switches.
- A person's address is their sign-in, kept with them; making another of
  their mailboxes primary changes what they sign in with.
- The administration tools for addresses moved to the mail module, with
  `list_addresses` to see them all; `get_administration` no longer lists
  mailboxes.
- The MCP tool `get_administration` also answers with the scopes the app was
  granted, so an agent no longer takes administrator-only scopes for missing.
- AI features belong to the modules that offer them; `ai.features` naming
  one no installed module offers fails the deploy instead of doing nothing.
  The Worker binds Workers AI only with a `cloudflare` provider.

### Upgrade notes

- `mailDomains` in alchemy.run.ts is now `domains`, and `--mail-domains` is
  `--domains`: they are the workspace's domains, which everyone signs in
  with. Rename it before you deploy this version.
- Core no longer knows about mailboxes: addresses, delivery and who may
  send from a team's addresses belong to the mail module. For module
  authors, the `mailboxSaved`, `mailboxDeleted` and `mailboxAccessChanged`
  hooks, `createMailboxAddress` and the `teamAddress`/`userAddress` sections
  are gone; there are new hooks for people and teams (`personCreating`,
  `personCreated`, `personRenamed`, `teamsChanged`), team permissions, and
  resources that events are about (see Modules).
- Backups made before this version can't be restored by it.
- Mail webhook deliveries still queued or retrying when you deploy this
  version are marked failed; later events are delivered as usual.
- API renames, for scripts and agents that call the admin API: a webhook's
  `mailboxIds` is `resourceIds` (and its list's `mailboxes` is `resources`);
  a team member's `canSend` is `permissions` (`["send_mail"]`); in
  `/api/admin/state`, `mailDomains` is `domains`, a person's
  `personalEmail` is `email`, and `mailboxes` and `unlistedMailDomains` are
  gone (addresses are at `/api/admin/mailboxes`).

## 0.6.6 — 2026-12-03

### Changed

- MCP clients are pointed at every workspace scope, not only mail, so
  ChatGPT and others can also see people and, once an administrator ticks
  them on the consent screen, use the administration tools.
- The consent screen starts with each area folded to one line, so a request
  for many scopes still fits on one screen.
- The app switcher lists Calendar and Drive as coming soon, beside Git.

## 0.6.5 — 2026-12-03

### Changed

- An app that asks for scopes it may not have gets the rest instead of an
  error: an SSO app those its administrator didn't tick, an AI app `groups`
  or scopes the workspace doesn't know.
- ID tokens and userinfo also carry `given_name` and `family_name` (with
  `profile`) and `preferred_username`, the email address (with `profile` and
  `email`).

### Fixed

- ChatGPT can connect to the MCP server: apps whose metadata document signs
  token requests with a key (`private_key_jwt`) are accepted, and AI apps may
  ask for `openid`, `profile` and `email`, which ChatGPT and Gemini CLI do.
- Cursor can register itself: an app may come back at its own scheme
  (`cursor://…`), and a registration's unknown scopes, grant types and
  authentication method are replaced instead of refused.
- MCP Inspector and other browser-based clients can read the server's
  metadata, register and get tokens.
- A refresh repeated within 30 seconds, by a retry or a second process with
  the same refresh token, no longer signs the app out: each gets a pair of
  its own.
- Apps that send `prompt=select_account` can sign in.
- The MCP server answers at `/mcp/` as at `/mcp`.
- A refused sign-in from an AI app no longer makes the browser ask for a user
  name and password.

## 0.6.4 — 2026-12-02

### Added

- AI agents can subscribe to workspace events over MCP (the Events
  extension): new mail, mail sent, and changes to people and addresses. They
  poll, keep a stream open, or register a webhook, and resume from where they
  left off for up to a week. See
  [MCP and JMAP → Events](https://openworkspace.dev/docs/mcp-and-jmap#events).
- MCP tools describe what they answer with (`outputSchema`), so agents know
  the shape of a result before calling.

### Changed

- Creating a public OIDC application through the admin API answers
  `clientSecret: null` instead of leaving the field out.

### Fixed

- On iOS, pulling down Settings or Administration no longer drags the whole
  screen and its header away from the top.

## 0.6.3 — 2026-12-02

### Changed

- The consent screen is a compact list of checkboxes, by area: you choose
  which permissions an app gets, and it gets only those. Administration
  starts unchecked. Asked again, the screen starts from your earlier answers
  and marks what the app never asked for before as **New**; an app asking
  only for what you already answered goes straight back.
- Unchecking a permission an app already had ends its tokens, so it signs in
  again with less. Allowing more keeps them.
- **Allow** needs at least one permission besides signing in and staying
  connected, when the app asks for one.

### Fixed

- On iOS, the status bar of the installed app takes the header's colour in
  Settings and Administration.
- AI sorting no longer shows a high spam likelihood on mail it judged
  legitimate.

## 0.6.2 — 2026-12-02

### Fixed

- A device whose browser replaced its push subscription subscribes again on
  its own and keeps getting notifications. A browser that only lets a click
  subscribe gets an offer to turn them on again when the app starts.
- `bun run update` run again after a failed install or deploy installs and
  deploys, instead of saying the project is already on the release.
- The installed app on iOS 26 and later no longer has a frosted blur over
  its top bar.
- Claude Code can sign in to the MCP server: an app's `http://localhost`
  redirect, like `http://127.0.0.1`'s, may come back on any port.

## 0.6.1 — 2026-12-02

### Fixed

- Deploying with mail failed with "Module email binds EMAIL_ROUTING_ACCOUNT_ID,
  which module email binds".

## 0.6.0 — 2026-12-02

### Added

- An administrator can delete a disabled person under **Administration →
  People**, with their addresses and what each app keeps for them. Webhooks
  get `user.deleted`.
- Modules can handle workspace events with `on` on `WorkspaceModule`, e.g.
  `"email.received"`: run from a queue after the change, with retries (see
  [Modules → Events](https://openworkspace.dev/docs/modules#events)).
- `@open-workspace/email/module` lets other modules send mail from a mailbox
  on a person's behalf (`sendMail`) and read received messages (see
  [Modules → Sending mail](https://openworkspace.dev/docs/modules#sending-mail)).
- Modules can have cron schedules of their own (`crons` on
  `WorkspaceModuleInfra`), and a `personErased` hook.
- Modules can send push notifications with `sendPush` (see
  [Modules → Push notifications](https://openworkspace.dev/docs/modules#push-notifications)).
- Modules can serve an OAuth protected resource of their own, as mail does
  JMAP: `protectedResources` on `WorkspaceModule`, checked with
  `resourceAccessToken` and `resourceChallenge` (see
  [Modules → Protected resources](https://openworkspace.dev/docs/modules#protected-resources)).
- Modules can add sections to a person's and a team's card under
  Administration (`person`, `team` on `ClientModule`), blocks to **Settings →
  Notifications** (`notifications`), and a sentence to what **Delete person**
  says is deleted (`personErasure`). A module's route about a person takes
  `guardUserTarget`, as core's do.
- Modules can extend each other's screens through typed slots
  (`ClientExtensions`, `extensions` on `ClientModule`). Mail offers actions on
  a message and on an attachment, cards above a message for parts such as a
  `text/calendar` invitation, and places to attach files from in the composer
  (see [Modules → Mail's slots](https://openworkspace.dev/docs/modules#mails-slots)).
- Mail's slots also take recipient suggestions, panels beside an open
  conversation, and composer entries that insert text or a link at the cursor.
- The installed app is in the system's share sheet: what is shared opens
  **/share**, where a module's share target takes it (`shareTargets` on
  `ClientModule`). Mail's **New message** opens the composer with the text and
  files (see [Modules → Share targets](https://openworkspace.dev/docs/modules#share-targets)).

### Changed

- Push notifications belong to the workspace, not to mail: a device is turned
  on under **Settings → Notifications**, and every app's notifications reach
  it. Which mailboxes notify you is on the same page, no longer under
  **Settings → Mail → Notifications**.
- A JMAP token carries only mail scopes: others an app asks for with it are
  dropped before consent.
- `import backup` streams each object from disk, and takes objects as large
  as the workspace's Cloudflare plan lets a request be (100 MB on Free and
  Pro), instead of 25 MiB.
- Module backups stream objects, so a module can back up files larger than a
  Worker's memory.
- Every module's hook runs even when another module's fails.
- The Worker refuses to start, or the deploy fails, when two modules handle
  incoming mail or use the same queue role or binding, when a module handles
  an event no module sends, or when a module's server has another name than
  its `WorkspaceModuleInfra`.

### Fixed

- Uploading an attachment whose content type has parameters, such as
  `text/calendar; method=REQUEST`, no longer fails.
- Updating a workspace no longer fails when core or a module brings a new
  migration, or when a module is added: each module's D1 migrations are
  their own history, in `__alchemy_migrations_<module>`.

### Upgrade notes

- A workspace deployed before this release needs one manual step, right
  before its first deploy of this release:
  1. Update the project without deploying:
     `bunx @open-workspace/create@latest update --no-deploy`.
  2. Find the workspace's D1 database name: `bunx wrangler d1 list`, or
     **D1** in the Cloudflare dashboard.
  3. Move mail's migration history to its own table:

     ```sh
     bunx wrangler d1 execute <database> --remote --command "
     CREATE TABLE \"__alchemy_migrations_email\" (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric, name text, applied_at TEXT);
     INSERT INTO \"__alchemy_migrations_email\" (hash, created_at, name, applied_at)
       SELECT hash, created_at, substr(name, length('modules/email/') + 1), applied_at
       FROM __alchemy_migrations WHERE name GLOB 'modules/email/*' ORDER BY id;
     DELETE FROM __alchemy_migrations WHERE name GLOB 'modules/email/*';"
     ```

     Run it again for every other module with migrations, with `email`
     replaced by the module's name.

  4. Deploy: `bun run deploy`.

  Skipping step 3 stops the deploy with `RewrittenMigrationHistoryError`,
  naming the `modules/email/…` migrations; nothing is changed, so run it and
  deploy again. After step 3, don't deploy an older release: it would try
  to run mail's migrations again. For local development, delete `.alchemy`
  to start over with the demo data.

- `seed` files run again on every deploy that changes a migration (and on
  the first deploy of this release), so their statements must be safe to
  repeat, e.g. `INSERT OR IGNORE`.

- Move `pushContact`, if you set it, from `Email({ … })` to
  `OpenWorkspace({ … })`.
- A device gets notifications again once the app is opened on it after the
  update; nobody has to turn them on again. Mailbox choices are kept.
- Modules:
  - The `sessionsEnded` hook is gone; core drops a device's notifications
    with its session.
  - A backup's `putObject` takes `{ body, size, sha256 }` (a stream or bytes;
    `backupObject(bytes)` hashes bytes) and resolves to the object's name.
    `restore` gets `object` as a stream `{ body, size, sha256 }`, and
    `restoreScopes` sees only the line (see
    [Modules → Backups](https://openworkspace.dev/docs/modules#backups)).
  - `authenticateAccessToken`, `jmapResourceUri` and
    `jmapProtectedResourceMetadataUrl` are removed; use `resourceAccessToken`
    and `resourceChallenge`.

## 0.5.2 — 2026-11-30

### Added

- `bun run update` in a workspace's project moves it to the latest release,
  with the Alchemy and Effect versions that release needs, and deploys it.
  Administration's update notice points to it. A project created before this
  release gets the script by running `bunx @open-workspace/create@latest
  update` once.

### Changed

- Administration shows a new release within an hour of it coming out,
  instead of up to six hours.
- Alchemy 2.0.0-beta.87 and Effect 4.1.7.

### Upgrade notes

- A project needs the new Alchemy and Effect versions with this release.
  `bunx @open-workspace/create@latest update` sets them, installs and
  deploys.

## 0.5.1 — 2026-11-30

### Fixed

- Turning on someone whose invitation was revoked gives them back an
  invitation, instead of an active account they can't sign in to.
- A message Email Sending refused no longer shows a week later as a lost copy
  under **Mail archive**.
- Undoing a spam report no longer reverts a teammate's change made meanwhile.
- A team's footer sits below its addresses.
- An app registered by anyone no longer sends its sign-in errors back to
  itself for people who never approved it.
- The consent screen shows an app's whole host name instead of cutting off
  its end.
- An app needs `mail.send` as well as `mail.organize` to set an auto-reply or
  a signature.
- Only someone who can open a mail webhook's mailboxes can rotate its signing
  secret.
- Auto-replies go only to an envelope sender that SPF or a verified From
  proves, so a stranger can't aim them at someone else.
- A trusted sender's warnings are hidden only for mail proven to be from
  them. Unverified mail claiming the workspace's own domain shows a danger
  warning.
- DMARC counts only when it passed for the From address shown, and imported
  mail no longer keeps authentication results from its own headers.
- An administrator's app token needs `admin.access` to rename, disable or
  sign out another administrator.
- SAML: longer RelayState values (up to 2 KB) are accepted, and a signed
  request from an app without a certificate is treated as unsigned when
  signing isn't required.
- OIDC: native apps' loopback redirects may use any port (RFC 8252), and
  `/userinfo` accepts a lowercase `bearer`.
- A webhook can be renamed or turned off after one of its mailboxes is
  deleted.
- A reply-all to a list post, arriving directly, stays in the list's thread.
- JMAP: a method that fails answers `serverFail` instead of failing the whole
  request, so a client doesn't send a message twice.
- `import idp` takes `--include-suspended` and `--groups`; Okta users who are
  locked out or whose password expired are imported.
- `import mbox` uses the Date header for messages whose From line has no
  time zone (Thunderbird).

### Upgrade notes

- An app (MCP or OAuth) that sets auto-replies or signatures now needs
  `mail.send` as well as `mail.organize`; connect it again to grant it.

## 0.5.0 — 2026-11-28

### Added

- The setup wizard suggests `workspace.<domain>`, offers to remove conflicting
  MX records after confirmation, and prints migration commands after deployment.
- Directory migration from Microsoft Entra ID, Okta, Keycloak and CSV. Supported
  OIDC and SAML applications can be imported disabled for review, including
  SAML applications from service provider metadata.
- Mailbox rules, out-of-office auto-replies, per-mailbox signatures, and
  server-side drafts that JMAP apps share.
- Aliases, forwards, catch-all and plus addressing for mailboxes and teams.
- Daily backups of the workspace and each app's data, to a bucket of their
  own, and restoring them. Turn them on with `backups` in `alchemy.run.ts`
  (see [Backups](https://openworkspace.dev/docs/configuration#backups)).
- An optional write-once archive of all mail (see
  [Mail archive](https://openworkspace.dev/docs/configuration#mail-archive)).
- Trash and Spam can be emptied, and empty themselves automatically.
- JMAP: drafts and forwards shared with the web app, Email/import,
  Email/queryChanges, and incremental Foo/changes.
- Search covers sender and recipient addresses, and finds quoted text
  separately from what the sender wrote.
- Administration shows when a new version is out, with what changed since the
  version you run.

### Changed

- New mail folders appear after Inbox. Mail actions take effect immediately and
  can be undone.
- Administration opens on Branding for workspace administrators.

### Fixed

- Restored mail rejoins its conversation and isn't duplicated.
- Sent mail shows as read in JMAP apps; long bodies and delivery statuses are
  kept.
- A disabled person's forwards stop sending their mail on.
- Changing a team's members checks each person who changes.

### Upgrade notes

- Modules: `deferWebhookTask` takes only the task; background work uses
  `waitUntil` from `cloudflare:workers`. The `sessionRevoked(db, { userId,
  sessionId })` hook is now `sessionsEnded(db, userId)`, called whenever a
  person's sessions end (signed out, revoked, replaced or pushed out).
  `ClientModule.prefetch` no longer gets `search`. Core's tables (`users`,
  `teams`, `mailboxes`…) are imported from `@open-workspace/core/schema`
  instead of `/module`, and a module's `tsconfig.json` needs
  `"ESNext.TypedArrays"` in `lib`. New helpers: `inJsonList(column, ids)`
  filters by a long id list in one query, and `insertRowSlices` inserts many
  rows within D1's bound-value limit.
- Automatic deletion counts from when a conversation entered Trash or Spam,
  so conversations already there before the update stay until the folder is
  emptied.
- Each mailbox rebuilds its search index the first time it opens after the
  update; a very large mailbox may take a few seconds longer to open once.

## 0.4.2 — 2026-11-13

### Fixed

- One broken incoming message can no longer stall a mailbox.
- Spam replies no longer move the conversation they answer; Not spam puts a
  reply back in its conversation and opens it.
- AI sorting files only new conversations into folders.
- Signing a session out ends its push notifications.
- Attachment uploads are held to the size they declared, and images that
  can't be proxied are left out of mail.
