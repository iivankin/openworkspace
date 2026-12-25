import type { Context } from "hono";

import type { AppEnv } from "../env";

/** Whether a person's browser is opening a page (a link or a posted form), not an app calling. */
export const opensPage = (c: Context<AppEnv>) =>
  Boolean(c.req.header("accept")?.includes("text/html"));

/*
 * Every word on it is ours: nothing from the request is shown, and nothing
 * leads back to an address the request named.
 */
const page = (
  title: string,
  detail: string
) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px;box-sizing:border-box;background:#edeff4;color:#161c2b;font:15px/1.5 system-ui,sans-serif}
main{max-width:420px;box-sizing:border-box;padding:36px 32px;border-radius:28px;background:#fff;text-align:center}
h1{margin:0 0 12px;font-size:24px;line-height:1.25}
p{margin:0 0 20px;color:#5d6577}
a{color:#355cd4;font-weight:600}
</style></head><body><main><h1>${title}</h1><p>${detail}</p><a href="/">Go to OpenWorkspace</a></main></body></html>`;

const refusal = (html: string, status: number) =>
  new Response(html, {
    status,
    headers: {
      "cache-control": "no-store",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "content-type": "text/html; charset=utf-8",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });

/** What someone sees who comes to sign in to an app that is unknown here or turned off. */
export const appUnavailablePage = (status: number) =>
  refusal(
    page(
      "This app isn't available",
      "It isn't set up to sign in with this workspace, or an administrator turned it off. If you need it, ask an administrator."
    ),
    status
  );

/** What someone sees when an app sent them here with a request it isn't set up for. */
export const signInRefusedPage = (status: number) =>
  refusal(
    page(
      "This app can't sign you in",
      "It isn't set up right, so you can't be sent back to it. Tell an administrator: the redirect or ACS URL it uses may not be the one saved for it here."
    ),
    status
  );

/** What someone sees who opens an app's sign-in link again, or long after it was made. */
export const signInOverPage = (status: number) =>
  refusal(
    page(
      "This sign-in is over",
      "Its link was already used, or is too old. Open the app and sign in from there again."
    ),
    status
  );

/** What someone sees whose teams may not use the app they came to sign in to. */
export const appRefusedPage = (status: number) =>
  refusal(
    page(
      "You don't have access to this app",
      "None of your teams may use it. If you need it, ask an administrator."
    ),
    status
  );
