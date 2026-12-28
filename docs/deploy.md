# Deploy

OpenWorkspace runs in your own Cloudflare account. One command creates a
project and deploys it.

## What you need

- Bun, or a macOS or Linux shell to install it
- A Cloudflare account on the Workers Paid plan
- Each mail domain added to that account as a zone. The app's hostname must be
  in one of those zones too.

## Create and deploy

On macOS or Linux, run the installer. It offers to install Bun if you don't
have it.

```sh
curl -fsSL https://openworkspace.dev/install.sh | sh
```

If you have Bun, you can run the same wizard directly:

```sh
bun create @open-workspace
```

The wizard asks for:

1. A project name. It creates the folder (for example `acme-workspace/`).
2. A Cloudflare sign-in. If a browser opens, choose **OAuth** and **All
   Scopes**, then approve. An existing Alchemy login is reused.
3. The Cloudflare account, if you have more than one.
4. The modules: Mail and Calendar, both checked. Without Mail, the wizard
   skips the mail checks below and AI, and the calendar can't invite guests
   or email booking confirmations.
5. Your domains. If you pick several, you also choose the primary one.
6. The app's hostname. The default is `workspace.<primary domain>`.
7. An AI provider: Cloudflare AI Gateway, OpenAI, Anthropic, or none. OpenAI
   and Anthropic need an API key, unless `OPENAI_API_KEY` or
   `ANTHROPIC_API_KEY` is already set. With the calendar, it also asks whether
   the model may look for appointments in incoming mail to offer "Add to
   calendar" (`calendar.mail_events`). The model then reads every incoming
   message that isn't spam or an invitation.

Then it writes the project, makes a first git commit, and offers to deploy.
When done, it prints the workspace URL and the import commands for your
migration source.

You'll work with three files:

| File             | What it's for                                                                 |
| ---------------- | ----------------------------------------------------------------------------- |
| `alchemy.run.ts` | Your workspace's settings. See [Configuration](configuration.md).             |
| `.env`           | API keys for outside services, uploaded as secrets on deploy. Git ignores it. |
| `package.json`   | The `deploy`, `plan`, `dev`, `destroy` and `logs` scripts.                    |

Always use these scripts, on every machine and in CI: they deploy the
`production` stage. A bare `alchemy deploy` creates a second, empty workspace on
the same domains.

If you skip the deploy, or it fails, the project stays. Fix the problem and run:

```sh
cd acme-workspace
bun run deploy
```

To use an API token instead of a browser login, set `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID`. The deploy creates resources of many kinds, and a
token missing a permission fails partway through. Give it:

- **Account:** Workers Scripts, D1, Workers R2 Storage, Queues, Containers,
  Cloudflare Images, Email Routing Addresses, Email Sending, Turnstile, Account
  API Tokens (the deploy makes tokens of its own), all **Edit**; Account Settings
  **Read**; with the `cloudflare` AI provider, Workers AI and AI Gateway
  **Read**.
- **Zone**, for the hostname's zone and each mail domain: Zone **Read**; DNS,
  Workers Routes and Email Routing Rules **Edit**.

The browser login asks for all of these itself.

## Sign in for the first time

Open `https://<hostname>`. Enter your name and a personal address on one of
your mail domains, and register a passkey. You become the administrator. Then
invite everyone else (see [Mail](mail.md)).

## Mail domains

Each deploy sets up mail for your domains in Cloudflare, including the MX, SPF,
DKIM and DMARC records.

Each mail domain must be a zone of its own in your Cloudflare account, such as
`example.com`. A subdomain such as `eu.example.com` can't be a mail domain yet.

If a domain still has another provider's MX records, the wizard lists them. You
can remove them yourself, let the wizard remove them, or deploy later.
Removing them stops delivery to the old provider. `--yes` and `--no-deploy`
leave them in place.

If a domain already uses Cloudflare Email Routing, the wizard lists its rules.
The deploy points the catch-all at the workspace. An address with a rule of its
own keeps that rule, and its mail goes past the workspace until you delete it.

If you're bringing existing mail over, keep access to the old provider. See
[Migration](migration.md#cutover-steps).

Only addresses you create in the workspace receive mail. Mail to any other
address on your domains is rejected.

## After the first deploy

Both steps are optional:

- With the Cloudflare AI provider, add credits in the Cloudflare dashboard
  under **AI → AI Gateway → Credits Available → Manage**. AI features stop
  working when credits run out, including in local development. See
  [AI](configuration.md#ai).
- For Spamhaus blocklist checks on incoming mail, get a Data Query Service key
  from Spamhaus. Add it to `.env` as `SPAMHAUS_DQS_KEY` and deploy again.

Push notifications need no setup. People turn them on under **Settings →
Notifications**.

Profile photos and the logo are resized by Cloudflare Images. The free 5,000
resizes a month are plenty. Past them, the original image is shown until the
month ends.

## Update

Read the release's upgrade notes first. **Administration** shows them when an
update is available. Then, in the project, run:

```sh
bun run update
```

It installs the latest release and deploys it. Add `--no-deploy` to deploy
later yourself. If it fails, fix the cause and run it again.

OpenWorkspace pins its Alchemy and Effect versions, and a release may move
them. `update` sets the project to the versions the release names; use those.

A project created before 0.5.2 has no `update` script. Run
`bunx @open-workspace/create@latest update` once to add it.

## Keep the Alchemy state

Alchemy's state records which Worker, database and buckets are the
workspace's, and holds its signing keys. Each Cloudflare resource's name ends
in a random suffix kept there.

If the state is lost, the next deploy can't find the old resources. It creates
a second, empty workspace beside them, with new keys. The old data stays where
it was, but the new workspace doesn't see it. To recover, deploy the new one
and [restore a backup](configuration.md#restore) into it, with
`bunx @open-workspace/create import backup`. SAML apps then need
the new certificate, and people have to turn push notifications on again.

## Going back to an older release

Updates only go forward. A release can change the database, and an older one
won't deploy over it. If an update breaks something, deploy a fix or the next
release. In an emergency, you can roll the Worker back to an earlier version
in the Cloudflare dashboard (the Worker's **Deployments** tab) until then; the next
deploy replaces it.

## Scripted runs

With `--yes`, or without a terminal, the wizard asks nothing. It uses the
defaults below and stops when a choice has no default.

```sh
bun create @open-workspace acme-workspace --yes \
  --account "Acme" --domains acme.com,acme.org --hostname workspace.acme.com --ai cloudflare
```

| Flag                   | Default                                                               |
| ---------------------- | --------------------------------------------------------------------- |
| `--account <id\|name>` | The only account; required when the login reaches several             |
| `--profile <name>`     | `$ALCHEMY_PROFILE`, else `default`                                    |
| `--domains <list>`     | The account's only zone; required when it has several                 |
| `--hostname <host>`    | `workspace.<primary domain>`                                          |
| `--ai <provider>`      | `cloudflare`; also `openai`, `anthropic` (key from the env) or `none` |
| `--modules <list>`     | `email,calendar`; or `email`, `calendar` alone, or `none`             |
| `--no-mail-events`     | Off: with AI and the calendar, AI looks for appointments in mail      |
| `--no-deploy`          | Off: the project is deployed                                          |
| `--no-git`             | Off: a git repository is created                                      |
| `--yes`, `-y`          | Off: you're asked for anything without a default                      |

A scripted run needs an existing Alchemy login, or `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID`. It won't deploy while a mail domain has another
provider's MX records.

## Telemetry

The wizard counts installs. When its deploy finishes, it sends one empty
request to `openworkspace.dev`, and we keep only the number of installs per day.
Nothing about you or your workspace is sent, and the workspace itself sends
nothing.

To opt out, set `DO_NOT_TRACK=1`:

```sh
curl -fsSL https://openworkspace.dev/install.sh | DO_NOT_TRACK=1 sh
```
