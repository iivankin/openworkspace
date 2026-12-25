# Migrate from Microsoft 365

Import people, groups and apps from Entra ID, mail over IMAP, and calendars. See
[Migration](migration.md) for the cutover steps.

## People, teams and apps

1. In the Entra admin center, register a single-tenant app. Under
   **Authentication**, turn on **Allow public client flows**.
2. Grant admin consent for these delegated Microsoft Graph permissions:
   `User.Read.All`, `GroupMember.Read.All`, `Member.Read.Hidden` and
   `Application.Read.All`.
3. On the registration's **Overview**, copy the directory (tenant) ID and the
   application (client) ID.
4. Run the import:

```sh
bunx @open-workspace/create import idp entra --tenant "$TENANT_ID" --client-id "$CLIENT_ID" \
  --workspace https://workspace.acme.com --dry-run
```

The command shows Microsoft's
[device sign-in](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-device-code)
instructions. Sign in as an administrator who can read the directory.

What carries over:

- Members, their aliases, groups and memberships; guests are skipped.
- Microsoft 365 groups keep whether they accept mail from outside. Other
  mail-enabled groups accept mail only from the workspace. Exchange moderation
  and per-sender restrictions don't carry over.
- OIDC app registrations, with the browser origins of single-page apps'
  redirect URLs. Apps that are both public and confidential are skipped.
- SAML enterprise apps with one identifier and one reply URL. For other SAML
  apps, see [SAML apps](migration-other.md#saml-apps).

## Mail

Microsoft 365 needs an OAuth access token over IMAP, which you get yourself.

```sh
bunx @open-workspace/create import imap \
  --host outlook.office365.com --user ada@acme.com --access-token "$TOKEN" \
  --workspace https://workspace.acme.com --into ada@acme.com
```

See [IMAP](migration-other.md#imap) for how folders map and how to import many
accounts.

## Calendars

An administrator can't read others' calendars, so this takes an app that signs
in as itself.

1. Register another single-tenant app in the Entra admin center.
2. Grant admin consent for these **application** permissions of Microsoft
   Graph: `User.Read.All` and `Calendars.Read`.
3. Create a client secret.
4. After importing the people, run:

```sh
MICROSOFT_CLIENT_SECRET=… bunx @open-workspace/create import calendar \
  --tenant "$TENANT_ID" --client-id "$CLIENT_ID" \
  --workspace https://workspace.acme.com --dry-run
```

5. Delete the app when you're done.

- Each person gets the calendars they own. Shared calendars, holidays and
  birthdays are left out.
- Guests, disabled accounts and people without an Exchange mailbox are skipped.
- `--only ada@acme.com,ben@acme.com` imports just those people. `--map
  people.csv` takes rows of `Microsoft 365 address,workspace address`.
