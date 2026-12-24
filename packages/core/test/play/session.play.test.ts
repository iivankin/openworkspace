import { expect, test } from "bun:test";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";

import { goto, playApp } from "../../testing/play/app.ts";
import type { Sent } from "../../testing/play/fake-api.ts";
import { demoApi, sam } from "./demo.fixture.ts";

const { role } = HtmlLocator;

const home = role("heading", { name: /^Good \w+, Sam$/u });
const checkFailed = role("heading", { name: "Could not check session" });
const retry = role("button", { name: "Retry" });
const passkey = role("button", { name: "Continue with passkey" });
const demo = role("button", { name: "Open the demo as an administrator" });

const isBootstrap = (sent: Sent) =>
  sent.method === "GET" && sent.path === "/api/bootstrap";

// Home lists the person's SSO apps.
const fakes = { account: { apps: () => ({ ok: true as const, apps: [] }) } };

for (const failure of ["server", "network"] as const) {
  test(`keeps a session recoverable after an initial ${failure} error`, () => {
    const api = demoApi(sam, {
      ...fakes,
      account: {
        ...fakes.account,
        sessions: () => ({ ok: true, sessions: [] }),
      },
    });

    let failing = true;

    api.intercept((sent) =>
      failing && isBootstrap(sent)
        ? failure === "network"
          ? "network"
          : Response.json(
              { ok: false, error: { message: "Temporarily unavailable" } },
              { status: 503 }
            )
        : undefined
    );

    return playApp({ url: "/settings/sessions", api }, (play, browser) =>
      Effect.gen(function* () {
        // The check is tried twice more before it fails.
        yield* TestClock.adjust("1 second");
        yield* play.expect(checkFailed).toExist();
        expect(api.sent.filter(isBootstrap).length).toBe(3);
        yield* play.expect(passkey).toBeAbsent();
        expect(browser.path()).toBe("/settings/sessions");

        failing = false;
        yield* play.click(retry);
        yield* play
          .expect(role("heading", { name: "Sessions", level: 1 }))
          .toExist();
        expect(browser.path()).toBe("/settings/sessions");
        // Nothing signed the person out.
        expect(api.requests("POST", "/api/auth/logout")).toHaveLength(0);

        // A confirmed missing session still leads to sign-in, unlike a failed check.
        api.user = null;
        yield* goto("/");
        const reloaded = yield* browser.reload();
        yield* reloaded.expect(passkey).toExist();
      })
    );
  });
}

test("a session check that fails later keeps the app and what is being written", () => {
  const api = demoApi({ ...sam, role: "member", permissions: [] }, fakes);

  return playApp({ url: "/?find=", api }, (play) =>
    Effect.gen(function* () {
      const search = role("combobox", { name: /Search/u });
      yield* play.type(search, "invoice");

      const checks = () => api.sent.filter(isBootstrap).length;
      const before = checks();
      api.intercept((sent) => (isBootstrap(sent) ? "network" : undefined));

      // The laptop wakes before its Wi-Fi.
      yield* TestClock.adjust("20 seconds");
      yield* TestHost.setVisible(false);
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;
      yield* TestClock.adjust("1 second");

      expect(checks()).toBeGreaterThan(before);
      yield* play.expect(checkFailed).toBeAbsent();
      yield* play.expect(search).toHaveValue("invoice");
    })
  );
});

test("shows the sign-in once a request finds the session ended elsewhere", () => {
  const api = demoApi(
    { ...sam, role: "member", permissions: [] },
    {
      ...fakes,
      account: {
        ...fakes.account,
        sessions: () => ({ ok: true, sessions: [] }),
      },
    }
  );

  return playApp({ url: "/", api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(home).toExist();

      // Signed out from another device, with this page still open.
      api.user = null;
      api.intercept((sent) =>
        sent.path === "/api/auth/sessions"
          ? Response.json(
              { ok: false, error: { code: "UNAUTHORIZED", message: "no" } },
              { status: 401 }
            )
          : undefined
      );
      yield* goto("/settings/sessions");

      yield* play.expect(passkey).toExist();
    })
  );
});

test("retries the session check after a confirmed sign-in or sign-out", () => {
  const api = demoApi(null, fakes);
  let failing = false;

  api.intercept((sent) =>
    failing && isBootstrap(sent)
      ? new Response(null, { status: 503 })
      : undefined
  );

  return playApp({ url: "/", api }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(demo).toExist();

      failing = true;
      yield* play.click(demo);
      yield* TestClock.adjust("1 second");
      yield* play.expect(checkFailed).toExist();
      yield* play.expect(demo).toBeAbsent();
      failing = false;
      yield* play.click(retry);
      yield* play.expect(home).toExist();

      // Signing out is on the account card in Settings.
      yield* goto("/settings/profile");
      const signOut = role("button", { name: "Sign out" });
      failing = true;
      yield* play.click(signOut);
      yield* TestClock.adjust("1 second");
      yield* play.expect(checkFailed).toExist();
      yield* play.expect(signOut).toBeAbsent();
      failing = false;
      yield* play.click(retry);
      yield* play.expect(demo).toExist();

      // Each was sent once: a failed check doesn't repeat them.
      expect(api.requests("POST", "/api/auth/mock/login")).toHaveLength(1);
      expect(api.requests("POST", "/api/auth/logout")).toHaveLength(1);
    })
  );
});
