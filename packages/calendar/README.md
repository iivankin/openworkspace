# @open-workspace/calendar

The calendar for [OpenWorkspace](https://openworkspace.dev): events and
repeats in each person's time zone, invitations that come and go by mail,
public booking pages, subscription links for phones, `.ics` import and
reminders as push notifications.

```ts
// alchemy.run.ts
OpenWorkspace({
  hostname: "mail.acme.com",
  domains: ["acme.com"],
  modules: [Email(), Calendar()],
});
```

Mail is optional. Without `Email()` (`modules: [Calendar()]`), the
calendar keeps events, repeats, reminders, booking pages, subscription
links and CalDAV, but nobody can be invited, and booking pages email no
one. With `Email()`, listed before it:

- Invitations go out from the person's mailboxes.
- A message with an invitation shows a card with Accept, Maybe and Decline.
- A message that names an appointment, such as a booking, a doctor's visit or
  a flight, shows "Add to calendar". The calendar reads the `.ics` file
  attached to the message or its schema.org markup and, with the
  `calendar.mail_events` AI feature on, asks a model about the rest. Each
  person turns the cards off in Settings → Calendar.
- Replies and cancellations change an event only if the sender's domain
  passed DMARC and the sender is who the event names.

- An update from the organizer can change one occurrence of a series; that
  occurrence gets its own copy, and the person is asked again only if it
  moved. A guest's reply to one occurrence changes only that occurrence.
- On their calendar, the person answers or removes one occurrence of an
  invited series or all of it; the organizer hears about just that one.
  Ending the series from a date on is the organizer's to do.
- A booking page with upcoming bookings can't be deleted: they're cancelled
  or moved first, or the page is turned off.

Its data is in the workspace's D1 database. Reminders come from a cron that
runs every minute; an all-day event's reminder counts from midnight in the
person's time zone. Booking pages live at `/book/<handle>` and subscription
links at `/calendar-feeds/…`. Disabling a person or recovering their
account ends their subscription links. Confirmations go to the
address a guest types, which no one checks, so they carry only the
host's words (not the guest's name or notes), one address may book a host
three times a day, and a guest may move a booking five times. The booking
form uses Cloudflare Turnstile
when the optional secrets `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`
are set.

The first time a person opens their booking pages, they get a link made from
their name, which is theirs for good, and two pages, a 15-minute chat and a 30-minute meeting.
Both start turned off, so nothing can be booked until the person turns a page on.
A link with no page turned on shows nothing. A booking is kept for 30 days
after it ends; the event it made stays on the calendar. A limit of bookings a
day holds even when guests book at the same moment. Each calendar downloads as
an `.ics` file from Settings → Calendar. Agents with MCP can list the booking
pages (`list_booking_types`) and cancel a guest's booking (`cancel_booking`).

A team can have a calendar of its own. Someone with the `manage_calendars`
permission turns it on and picks its color on the team's page in
Administration → Teams. It has the team's name, and everyone on the team sees
it beside their own calendars, adds events and changes them; each person can
hide it for themselves. Its reminders go to everyone on the team who hasn't
hidden it. Invitations and a person's own bookings stay on their own
calendars. A team's events make no one busy, except a booked meeting, which
makes its hosts busy.

A team can have booking pages too, at `/book/<team>/<page>`. The same people
add them on the team's page, and pick who hosts: everyone on the team, whoever
joins it later too, or some of them.

- **Whoever is free**: guests see every time at least one host is free. The
  meeting goes on the calendar of the free host with the fewest bookings on
  that page.
- **Everyone together**: guests see only the times all hosts are free. The
  meeting goes on the team's calendar, turned on if it wasn't, and reminds
  only its hosts.

A page's emails come from a team's inbox or from the host's own address, and
its hosts are notified when a guest books, moves or cancels. Everyone on the
team finds the links in Settings → Booking pages. A team can't be deleted
while it has a calendar or booking pages.

The `manage_calendars` permission also imports calendars for others
(`bunx @open-workspace/create import calendar`, see
[Migration](https://openworkspace.dev/docs/migration#calendars)), and deletes a
person's calendar data, on their page in Administration → People. Their upcoming bookings are cancelled first; guests of
a page that sends mail from a mailbox are told. Events they added to teams'
calendars stay.

## Booking pages on their own domain

To serve the booking pages on a hostname of their own, as at
`https://cal.acme.com/<handle>/<slug>`, set `bookingHostname`. It must be in a
zone of the Cloudflare account; the deploy attaches it to the Worker.

```ts
modules: [Email(), Calendar({ bookingHostname: "cal.acme.com" })],
```

The links in the app and in confirmation mail then point there, and links to
`/book/…` on the workspace's hostname lead to the same page there. The
hostname serves only the booking pages, not the app or its API. Under
`alchemy dev` the pages stay at `/book`.

## CalDAV

Calendar apps sync at `/caldav` (RFC 4791). They find it from
`/.well-known/caldav`, on the workspace's address and on each of its
domains (`onDomains`). An app signs in one of two ways:

- With an app password (Settings → App passwords) and the person's
  address, over Basic auth. This is how Apple Calendar connects. On an
  iPhone: Settings → Apps → Calendar → Calendar Accounts → Add Account → Add
  Other Account → CalDAV Account, with the workspace's host as the server.
  Apple's apps send a password only over HTTPS, so `http://localhost` is
  refused.
- With OAuth, the way mail apps do JMAP. The token is issued for `/caldav`
  (or for MCP, when the app names no resource) and carries `calendar.read`
  and possibly `calendar.write`.

An iPhone, iPad or Mac needs none of that typing. Settings → Calendar makes
a configuration profile (`.mobileconfig`) with the server, the address and a
new app password for calendars in it. Its link, also shown as a QR code,
works for 10 minutes and until the password is first used. The profile isn't
signed, so the device says “Not Signed” when it's installed.

- Calendars hold events, not to-do lists, and the server says so, or an
  iPhone tries to make a list for its Reminders.
- Each calendar is a collection. An event, with its changed occurrences, is
  one `.ics` resource, under the name the app gave it.
- Supported: PROPFIND, the `calendar-multiget` and `calendar-query`
  REPORTs, and GET, PUT and DELETE with ETags. PROPPATCH changes a
  calendar's name and color.
- Apps sync by sync token (RFC 6578, `sync-collection`): they get only what
  changed since their last sync, including events deleted elsewhere.
  Triggers on `calendar_events` record every change in `calendar_changes`,
  whether it came from the web app, mail, a booking, an import or CalDAV.
  Changes are kept for 30 days. An older token is refused and the app
  starts over.
- A new calendar comes from an extended MKCOL (RFC 5689), at the name the
  app picked, which is the person's own (`calendar_calendars.dav_name`).
  Cloudflare's runtime answers MKCALENDAR with 501 before the Worker sees
  it, so apps that only send MKCALENDAR (Apple's) make calendars in the web
  app. Deleting a calendar works as in the web app: guests of what's to come
  are told (by the minute job, a few events at a time), and a calendar a
  booking page uses stays.
- The server schedules for apps (RFC 6638, `calendar-auto-schedule`):
  - Guests of an event saved in an app are invited from the organizer's
    mailbox, as in the web app. They hear of changes they'd see (time,
    title, place) and of being taken off, but not of the person's own
    reminders.
  - Guests the app invites itself (`SCHEDULE-AGENT=CLIENT`) are left alone,
    and so is someone else's event the app keeps, which is kept without
    its guests, as an import is.
  - Guests without one of the person's mailboxes to send from are refused
    (`valid-organizer`).
  - Changing the person's own answer to an invitation sends it to the
    organizer. An invitation accepted in the app from mail read elsewhere
    goes on the calendar as an invitation, and the answer goes back. An
    answer to one occurrence, or one occurrence removed (an EXDATE), goes
    to the organizer as that occurrence's.
  - Free-busy asked of the outbox comes from the workspace's calendars: the
    busy times of guests who are in the workspace, without what the events
    are.
  - The inbox stays empty: invitations arrive by mail, with a card to
    answer in the web app.
- Deleting an event in an app works as in the web app: guests are told, an
  invitation is declined, a booking is cancelled. They're told two minutes
  later (`calendar_removals`, sent by the minute job), because apps move an
  event to another calendar as a DELETE and a PUT, in either order: the
  PUT of the same UID takes the event back, and no one hears of the move.
  Mail for the event that came in between (a reply, a newer time) is
  applied again when it comes back. A notice that fails to send is tried
  again for a day.
- What an app writes is checked as in the web app (time zone, length,
  repeat rule); a VEVENT the calendar can't keep, such as one with RDATE,
  refuses the whole PUT instead of being dropped.
- Changing a booked event's time, in an app or the web app, moves its
  booking too; setting it to cancelled cancels the booking.

## Documentation

- [Using the calendar](https://openworkspace.dev/docs/calendar)
- [Development](https://openworkspace.dev/docs/development)
