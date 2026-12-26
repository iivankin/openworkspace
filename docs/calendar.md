# Using the calendar

Everyone gets a calendar, in **Calendar** in the app and on their phone. It
works on its own; with mail installed, it also sends and answers invitations.

New workspaces come with it. To add it to one that doesn't have it, run
`bun add --exact @open-workspace/calendar@<your version>` in the project, set
`modules: [Email(), Calendar()]` in `alchemy.run.ts` with `Calendar` from
`@open-workspace/calendar/alchemy`, and deploy.

## Events

- **New event** adds one to the calendar you pick. **Settings → Calendar**
  sets which one new events go to, your time zone and the day weeks start on.
- An event can repeat. When you change or delete one, choose this event, this
  and following ones, or all of them.
- Reminders come as push notifications.
- Guests you add get an invitation from the mailbox you pick, and hear of
  changes and cancellations. Their answers show on the event.

## Invitations in mail

A message with an invitation shows **Accept**, **Maybe** and **Decline**. Your
answer goes to the organizer, and the event goes on your calendar.

A message that names an appointment, such as a doctor's visit or a flight,
shows **Add to calendar**. It is found in an attached `.ics` file, in the
message's own markup, or by a model with the `calendar.mail_events` feature on
([Configuration](configuration.md#ai)). Turn it off for yourself in
**Settings → Calendar → Appointments in mail**.

## Booking pages

A booking page lets anyone pick a free time with you, without an account. Yours
are in **Settings → Booking pages**. Two are ready and turned off: a 15-minute
chat and a 30-minute meeting.

- Set the days and hours guests can book, the notice you need, how far ahead
  they can book, a break after each meeting and the most a day.
- Guests see times in their own time zone, only when you're free.
- Bookings go on your calendar. With **Send emails from** set, guests get an
  invitation and can move or cancel the booking.
- A Cloudflare Turnstile check keeps bots off the form. The deploy sets it up.

To serve the pages on a domain of their own, set `bookingHostname`:

```ts
modules: [Email(), Calendar({ bookingHostname: "cal.acme.com" })],
```

The hostname must be in a zone of the workspace's Cloudflare account. Links to
the old address keep working.

## Team calendars and booking pages

A team can have a calendar. Everyone on the team sees it beside their own, and
can add and change its events. A team can also have booking pages, where guests
book:

- **whoever is free**, with meetings shared out equally, or
- **everyone together**, at times all hosts are free.

Turn both on under **Administration → Teams**, on the team's page. This needs
the "Manage calendars" permission, which administrators always have.

## Phones and other apps

Changes sync both ways, for your calendars and your teams'.

- **iPhone, iPad and Mac**: open **Settings → Calendar → Add calendars**, scan
  the code or download the profile, then install it. The device says the profile
  isn't signed.
- **Android and other apps**: in DAVx⁵ or another CalDAV app, add an account
  with the server, user name and password of a new app password
  (**Settings → App passwords**).

Apps get calendars and events. Make new calendars in the workspace: Apple's
apps can't add one.

To show a calendar somewhere that can't sign in, make a **Link** to it in
**Settings → Calendar**. Anyone with the link can read its events, without
their guests.

## Import and export

**Import** in **Settings → Calendar** adds the events of an `.ics` file of up
to 2 MB. For larger files, a Google Takeout or a whole organization, see
[Migration](migration.md#calendars). **Export** downloads a calendar as an
`.ics` file.
