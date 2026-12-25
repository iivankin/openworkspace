import {
  base64UrlToBytes,
  bytesToBase64Url,
  createAppPassword,
  createDb,
  unusedAppPassword,
} from "@open-workspace/core/module";
import type { AppEnv } from "@open-workspace/core/module";
import { Hono } from "hono";

import { CALDAV_PATH, PROFILE_PATH } from "../shared/module.ts";
import { escapeXml } from "./xml.ts";

/**
 * A configuration profile (`.mobileconfig`): the file an iPhone, iPad or Mac
 * sets up a CalDAV account from, with the server, the user name and a new
 * app password in it. The device opens it from a link (Safari installs
 * profiles, and a phone gets there by a QR code), without a session. So the
 * link holds the app password, encrypted: nothing else is stored, and the
 * address in a log or a history gives nothing away. It works for ten
 * minutes, and until the password is first used or revoked.
 */
const LINK_MS = 10 * 60_000;

/** Its name in Settings → App passwords. */
const PASSWORD_NAME = "iPhone, iPad or Mac";

const IV_BYTES = 12;

async function linkKey(env: Env) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`calendar-profile:${env.CALENDAR_LINK_KEY}`)
  );

  return await crypto.subtle.importKey("raw", digest, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

async function seal(env: Env, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));

  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await linkKey(env),
    new TextEncoder().encode(text)
  );

  return bytesToBase64Url(new Uint8Array([...iv, ...new Uint8Array(sealed)]));
}

/** What `seal` was given; null for anything it didn't make. */
async function unseal(env: Env, token: string) {
  try {
    const bytes = new Uint8Array(base64UrlToBytes(token));

    const text = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.subarray(0, IV_BYTES) },
      await linkKey(env),
      bytes.subarray(IV_BYTES)
    );

    return new TextDecoder().decode(text);
  } catch {
    return null;
  }
}

/** Makes an app password and the link its profile is at. */
export async function startProfile(env: Env, userId: string) {
  const { password } = await createAppPassword(createDb(env.DB), userId, {
    name: PASSWORD_NAME,
    resources: [CALDAV_PATH],
  });

  const token = await seal(env, `${Date.now() + LINK_MS} ${password}`);

  return `${env.IDENTITY_PROVIDER_ORIGIN}${PROFILE_PATH}/${token}`;
}

function profile(
  origin: string,
  person: { id: string; email: string },
  password: string
) {
  const { hostname, host, port, protocol } = new URL(origin);
  const secure = protocol === "https:";
  // The person's next profile replaces this one, and its account with it.
  const identifier = `dev.openworkspace.calendar.${hostname}.${person.id}`;
  const uuid = () => crypto.randomUUID().toUpperCase();

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadVersion</key><integer>1</integer>
  <key>PayloadIdentifier</key><string>${escapeXml(identifier)}</string>
  <key>PayloadUUID</key><string>${uuid()}</string>
  <key>PayloadDisplayName</key><string>Calendar (${escapeXml(host)})</string>
  <key>PayloadDescription</key><string>Adds the calendars of ${escapeXml(person.email)}.</string>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadType</key><string>com.apple.caldav.account</string>
      <key>PayloadVersion</key><integer>1</integer>
      <key>PayloadIdentifier</key><string>${escapeXml(identifier)}.caldav</string>
      <key>PayloadUUID</key><string>${uuid()}</string>
      <key>PayloadDisplayName</key><string>Calendar</string>
      <key>CalDAVAccountDescription</key><string>${escapeXml(host)}</string>
      <key>CalDAVHostName</key><string>${escapeXml(hostname)}</string>
      <key>CalDAVPort</key><integer>${port || (secure ? "443" : "80")}</integer>
      <key>CalDAVUseSSL</key><${secure}/>
      <key>CalDAVUsername</key><string>${escapeXml(person.email)}</string>
      <key>CalDAVPassword</key><string>${escapeXml(password)}</string>
    </dict>
  </array>
</dict>
</plist>
`;
}

export const profileRoutes = new Hono<AppEnv>().get(
  `${PROFILE_PATH}/:token`,
  async (c) => {
    c.header("cache-control", "private, no-store");
    const sealed = await unseal(c.env, c.req.param("token"));
    const [expires, password] = sealed?.split(" ") ?? [];

    const person =
      password !== undefined && Number(expires) > Date.now()
        ? await unusedAppPassword(createDb(c.env.DB), password)
        : null;

    if (person === null || password === undefined) {
      return c.text(
        "This link has expired or was used already. Make a new one in Settings → Calendar.",
        410
      );
    }

    return c.body(
      profile(c.env.IDENTITY_PROVIDER_ORIGIN, person, password),
      200,
      {
        "content-type": "application/x-apple-aspen-config; charset=utf-8",
        "content-disposition": `attachment; filename="Calendar.mobileconfig"`,
      }
    );
  }
);
