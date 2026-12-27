import { Resolver } from "node:dns/promises";
import { request } from "node:https";
import type { LookupFunction } from "node:net";

import { Action } from "alchemy";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { getDomain } from "tldts";
import { z } from "zod";

export type WorkspaceDeclarationsInput = {
  /** The live Worker's origin: its domain, or the local runtime's URL. */
  url: string | undefined;
  key: Redacted.Redacted<string>;
  /** What the Worker applies; here so a change of them runs this again. */
  teams: Redacted.Redacted<string>;
  apps: Redacted.Redacted<string>;
  webhooks: Redacted.Redacted<string>;
};

const outcome = z.object({
  status: z.enum(["applied", "partial", "waiting"]),
  problems: z.array(z.string()),
});

const answer = z.object({
  teams: outcome,
  apps: outcome,
  webhooks: outcome,
});

/** A Worker just deployed (or its domain just attached) may not answer at once. */
const ATTEMPTS = 12;
const RETRY_MS = 5000;

/**
 * The addresses of a hostname the deploy may have only just made, from its
 * zone's own nameservers. Any other resolver, asked before the record is
 * there, goes on saying the name doesn't exist for half an hour: to the
 * deploy's next tries, and to the browser that then opens the workspace.
 */
async function newAddresses(hostname: string) {
  // Named here: on macOS, node:dns finds none of the system's resolvers.
  const publicDns = new Resolver({ timeout: 3000, tries: 2 });

  publicDns.setServers(["1.1.1.1", "8.8.8.8"]);

  const nameservers = await publicDns.resolveNs(
    getDomain(hostname) ?? hostname
  );

  const zone = new Resolver({ timeout: 3000, tries: 2 });

  zone.setServers(await publicDns.resolve4(nameservers[0] ?? ""));

  return zone.resolve4(hostname);
}

function postTo(
  addresses: string[],
  url: URL,
  headers: Record<string, string>
) {
  const found = addresses.map((address) => ({ address, family: 4 }));

  const lookup: LookupFunction = (_hostname, options, callback) => {
    if (options.all) callback(null, found);
    else callback(null, addresses[0] ?? "", 4);
  };

  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const sent = request(
      url,
      { method: "POST", headers, lookup, timeout: 10_000 },
      (response) => {
        let text = "";

        response.setEncoding("utf-8");
        response.on("data", (chunk: string) => (text += chunk));
        response.on("error", reject);
        response.on("end", () => {
          resolve({ status: response.statusCode ?? 0, text });
        });
      }
    );

    sent.on("timeout", () => sent.destroy(new Error("No answer in time")));
    sent.on("error", reject);
    sent.end();
  });
}

async function post(url: URL, headers: Record<string, string>, last: boolean) {
  if (url.protocol === "https:") {
    try {
      return await postTo(await newAddresses(url.hostname), url, headers);
    } catch (error) {
      const code = error instanceof Error && "code" in error && error.code;

      // Not there yet: the system's resolver isn't asked until the last try.
      if (!last && (code === "ENOTFOUND" || code === "ENODATA")) throw error;
      // Otherwise this network may allow only its own resolver or a proxy.
    }
  }

  const response = await fetch(url, { method: "POST", headers });

  return { status: response.status, text: await response.text() };
}

async function applyDeclarations(input: WorkspaceDeclarationsInput) {
  if (!input.url) {
    throw new Error("The Worker has no URL to apply the declarations at");
  }

  const url = new URL("/api/deploy/declarations", input.url);
  let failure = "";

  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one try after the other
      const { status, text } = await post(
        url,
        { authorization: `Bearer ${Redacted.value(input.key)}` },
        attempt === ATTEMPTS
      );

      if (status === 200) return answer.parse(JSON.parse(text));

      // A Worker that answers but refuses won't change its mind. Cloudflare's
      // own errors, before the domain is attached, aren't JSON.
      if (status >= 400 && status < 500 && text.startsWith("{")) {
        throw new Error(
          `The Worker refused to apply the declarations (${status}): ${text}`
        );
      }

      failure = `HTTP ${status}`;
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith("The Worker refused")
      ) {
        throw error;
      }

      failure = error instanceof Error ? error.message : String(error);
    }

    // oxlint-disable-next-line eslint/no-await-in-loop -- waiting before the next try
    await new Promise<void>((resolve) => {
      setTimeout(resolve, RETRY_MS);
    });
  }

  throw new Error(
    `Could not reach the Worker at ${url.origin} to apply the declarations: ${failure}`
  );
}

/**
 * Applies the teams, SSO apps and webhooks alchemy.run.ts declares, once the
 * Worker that holds them is live, as migrations run once the database
 * exists. The Worker does the work (it signs back-channel logouts and
 * queues SCIM syncs); this asks it to, with the deploy's key, and fails the
 * deploy on what didn't apply, such as a team an app names that doesn't
 * exist. Without an administrator yet nothing applies: the first one's
 * sign-up applies them.
 */
export const WorkspaceDeclarations = Action(
  "OpenWorkspace.Declarations",
  (input: WorkspaceDeclarationsInput) =>
    Effect.gen(function* () {
      const result = yield* Effect.tryPromise({
        try: () => applyDeclarations(input),
        catch: (error) =>
          error instanceof Error ? error : new Error(String(error)),
      });

      const problems = [
        ...result.teams.problems.map((problem) => `Team ${problem}`),
        ...result.apps.problems.map((problem) => `SSO app ${problem}`),
        ...result.webhooks.problems.map((problem) => `Webhook ${problem}`),
      ];

      if (problems.length) {
        return yield* Effect.fail(
          new Error(
            `Some declarations in alchemy.run.ts didn't apply:\n${problems
              .map((problem) => `  ${problem}`)
              .join("\n")}`
          )
        );
      }

      if (
        result.apps.status === "waiting" ||
        result.webhooks.status === "waiting"
      ) {
        yield* Effect.logInfo(
          "Teams, SSO apps and webhooks apply once the first administrator signs up"
        );
      }

      return result.apps.status;
    })
);
