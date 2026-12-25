import { homedir } from "node:os";
import { resolve } from "node:path";

import type { Ui } from "./ui.ts";

async function field(ui: Ui, message: string, initialValue?: string) {
  return (
    await ui.text({
      message,
      initialValue,
      validate: (value) =>
        value.trim() && !/[\r\n]/u.test(value) && !value.includes("\u001B")
          ? undefined
          : "Enter a value on one line",
    })
  ).trim();
}

async function file(ui: Ui, message: string) {
  const value = await field(ui, message);

  return resolve(
    value.startsWith("~/") ? resolve(homedir(), value.slice(2)) : value
  );
}

/** Printed commands must survive a paste into a shell, including paths containing single quotes. */
function shellWord(value: string) {
  return /^[a-zA-Z0-9_./:@%+=,-]+$/u.test(value)
    ? value
    : `'${value.replaceAll("'", "'\"'\"'")}'`;
}

const either = new Intl.ListFormat("en", { type: "disjunction" });

export async function migrationGuide(
  ui: Ui,
  url: string,
  primary: string,
  { mail, calendar }: { mail: boolean; calendar: boolean }
) {
  const source = await ui.select({
    message: `Bring ${either.format([
      "people",
      "single sign-on apps",
      ...(mail ? ["mail"] : []),
      ...(calendar ? ["calendars"] : []),
    ])} from somewhere else?`,
    initialValue: "skip",
    options: [
      { value: "skip", label: "Skip for now" },
      {
        value: "entra",
        label: "Microsoft 365 / Entra ID",
        hint: "People, groups and SSO apps",
      },
      { value: "okta", label: "Okta", hint: "People, groups and SSO apps" },
      {
        value: "keycloak",
        label: "Keycloak",
        hint: "Realm export with users and clients",
      },
      {
        value: "google",
        label: "Google Workspace",
        hint: "People, groups and SAML app metadata",
      },
      { value: "csv", label: "CSV directory", hint: "People and groups" },
      {
        value: "saml",
        label: "SAML app metadata",
        hint: "One service provider XML file",
      },
      ...(mail
        ? [
            { value: "fastmail", label: "Fastmail mailbox" },
            { value: "imap", label: "IMAP mailbox" },
            { value: "mbox", label: "Mbox or Google Takeout" },
          ]
        : []),
      ...(calendar
        ? [{ value: "ics", label: ".ics files or Google Takeout calendars" }]
        : []),
      { value: "backup", label: "OpenWorkspace backup" },
    ],
  });

  if (source === "skip") return;
  const commands: string[][] = [];

  switch (source) {
    case "entra": {
      ui.info(
        "Use an Entra public client with delegated User.Read.All, GroupMember.Read.All, Member.Read.Hidden and Application.Read.All, admin consent and public client flows enabled."
      );

      const tenant = await field(ui, "Entra directory (tenant) ID");
      commands.push([
        "idp",
        "entra",
        "--tenant",
        tenant,
        "--client-id",
        await field(ui, "Entra application (client) ID"),
      ]);

      if (
        calendar &&
        (await ui.confirm({
          message:
            "Bring everyone's calendars too? It takes another Entra app, with the application permissions User.Read.All and Calendars.Read and a client secret.",
          initialValue: false,
        }))
      ) {
        commands.push([
          "calendar",
          "--tenant",
          tenant,
          "--client-id",
          await field(ui, "That app's application (client) ID"),
        ]);
      }

      break;
    }

    case "okta": {
      ui.info(
        "The import asks for a read-only Okta API token unless OKTA_API_TOKEN is set."
      );
      commands.push([
        "idp",
        "okta",
        "--org",
        await field(ui, "Okta organization URL"),
      ]);
      break;
    }

    case "google": {
      const key = await file(
        ui,
        "Path to the Google service account or Desktop OAuth client JSON"
      );

      const args = ["people", "--google-credentials", key];
      const calendars: string[] = [];

      if (
        await ui.confirm({
          message: "Is this a service account key?",
          initialValue: false,
        })
      ) {
        const admin = await field(
          ui,
          "Google super administrator email",
          `admin@${primary}`
        );

        args.push("--admin", admin);

        // Only a service account reads everyone's.
        if (
          calendar &&
          (await ui.confirm({
            message:
              "Bring everyone's calendars too? Requires the Google Calendar API and the calendar.readonly scope.",
            initialValue: true,
          }))
        ) {
          calendars.push(
            "calendar",
            "--google-credentials",
            key,
            "--admin",
            admin
          );
        }
      }

      if (
        await ui.confirm({
          message:
            "Import Google group posting rules and collaborative inbox settings? Requires the Groups Settings API.",
          initialValue: false,
        })
      ) {
        args.push("--group-settings");
      }

      commands.push(args);

      if (calendars.length > 0) commands.push(calendars);

      if (
        await ui.confirm({
          message: "Include an app's SAML service provider metadata?",
          initialValue: false,
        })
      ) {
        commands.push([
          "idp",
          "saml",
          "--file",
          await file(ui, "Path to the app's service provider XML"),
        ]);
      }

      break;
    }

    case "keycloak": {
      commands.push([
        "idp",
        source,
        "--file",
        await file(ui, "Path to the realm export JSON including users"),
      ]);
      break;
    }

    case "csv": {
      ui.info(
        "CSV columns: type,name,email,groups. Use user or group rows and separate group names with semicolons."
      );
      commands.push([
        "idp",
        source,
        "--file",
        await file(ui, "Path to the directory CSV"),
      ]);
      break;
    }

    case "saml": {
      commands.push([
        "idp",
        source,
        "--file",
        await file(ui, "Path to the app's service provider XML"),
      ]);
      break;
    }

    case "mbox": {
      commands.push([
        "mbox",
        await file(ui, "Path to an mbox file or extracted Takeout folder"),
        "--into",
        await field(ui, "Destination mailbox address"),
      ]);
      break;
    }

    case "fastmail":
    case "imap": {
      const host =
        source === "fastmail"
          ? "imap.fastmail.com"
          : await field(ui, "Source IMAP hostname");

      const user = await field(ui, "Source IMAP username");
      commands.push([
        "imap",
        "--host",
        host,
        "--user",
        user,
        "--into",
        await field(
          ui,
          "Destination mailbox address",
          user.includes("@") ? user : undefined
        ),
      ]);
      break;
    }

    case "ics": {
      commands.push([
        "calendar",
        await file(ui, "Path to an .ics file or a folder of them"),
        "--into",
        await field(ui, "Whose calendar (their address)", `admin@${primary}`),
      ]);
      break;
    }

    case "backup": {
      commands.push([
        "backup",
        await file(ui, "Path to the downloaded backup snapshot folder"),
      ]);
      break;
    }

    default: {
      throw new Error(`Unknown migration source: ${source}`);
    }
  }

  ui.info(
    "After creating the first administrator, preview the import, then run the import command to apply it."
  );

  for (const args of commands) {
    const command = [
      "bunx",
      "@open-workspace/create",
      "import",
      ...args,
      "--workspace",
      url,
    ]
      .map(shellWord)
      .join(" ");

    ui.step("Preview");
    ui.commands(`${command} --dry-run`);
    ui.step("Apply after reviewing the preview");
    ui.commands(command);
  }
}
