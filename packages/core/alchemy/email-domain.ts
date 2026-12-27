/*
 * Email Routing and Email Sending of a domain that may have used them before
 * the workspace: what was on already stays on when the workspace goes.
 * Alchemy's own resources can't tell: its routing always turns off, taking
 * the owner's forwarding with it, and its sending refuses to deploy.
 *
 * Both answer to the type names of Alchemy's, which workspaces deployed
 * before these have in their state: replacing those would turn mail off.
 * There `before` is missing, and both turn off as they always did.
 */
import * as emailRouting from "@distilled.cloud/cloudflare/email-routing";
import * as emailSending from "@distilled.cloud/cloudflare/email-sending";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

export type EmailRouting = Resource<
  "OpenWorkspace.EmailRouting",
  { zoneId: string },
  {
    zoneId: string;
    /** Whether it was on before the workspace. */
    before?: boolean;
  }
>;

export const EmailRouting = Resource<EmailRouting>(
  "OpenWorkspace.EmailRouting",
  { aliases: ["Cloudflare.Email.Routing"] }
);

const routingProvider = Provider.succeed(EmailRouting, {
  stables: ["zoneId"],

  reconcile: Effect.fn(function* ({
    news,
    output,
  }: {
    news: EmailRouting["Props"];
    output?: EmailRouting["Attributes"];
  }) {
    const { zoneId } = news;

    const before =
      output?.zoneId === zoneId
        ? output.before
        : (yield* emailRouting.getEmailRouting({ zoneId })).enabled;

    yield* emailRouting.enableEmailRouting({ zoneId });

    return { zoneId, before };
  }),

  delete: ({ output }: { output: EmailRouting["Attributes"] }) =>
    output.before
      ? Effect.void
      : emailRouting
          .disableEmailRouting({ zoneId: output.zoneId })
          .pipe(Effect.ignore),

  read: ({ output }: { output?: EmailRouting["Attributes"] }) =>
    Effect.succeed(output),
  list: () => Effect.succeed([]),
});

export type EmailSending = Resource<
  "OpenWorkspace.EmailSending",
  { zoneId: string; name: string },
  {
    zoneId: string;
    subdomainId: string;
    name: string;
    /** Whether it was on before the workspace. */
    before?: boolean;
  }
>;

export const EmailSending = Resource<EmailSending>(
  "OpenWorkspace.EmailSending",
  { aliases: ["Cloudflare.Email.SendingSubdomain"] }
);

const sendingProvider = Provider.succeed(EmailSending, {
  stables: ["zoneId", "subdomainId", "name"],

  reconcile: Effect.fn(function* ({
    news,
    output,
  }: {
    news: EmailSending["Props"];
    output?: EmailSending["Attributes"];
  }) {
    const { zoneId, name } = news;

    const existing = yield* emailSending.listSubdomains.items({ zoneId }).pipe(
      Stream.filter((subdomain) => subdomain.name === name),
      Stream.runHead,
      Effect.map(Option.getOrUndefined)
    );

    const { tag: subdomainId } =
      existing ?? (yield* emailSending.createSubdomain({ zoneId, name }));

    // Cloudflare turns it on once it sees the DNS records it added.
    yield* emailSending.getSubdomain({ zoneId, subdomainId }).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("5 seconds"),
        until: (subdomain) => subdomain.enabled,
        times: 12,
      })
    );

    return {
      zoneId,
      subdomainId,
      name,
      before: output ? output.before : existing !== undefined,
    };
  }),

  delete: ({ output }: { output: EmailSending["Attributes"] }) =>
    output.before
      ? Effect.void
      : emailSending
          .deleteSubdomain({
            zoneId: output.zoneId,
            subdomainId: output.subdomainId,
          })
          .pipe(
            Effect.catchTag("SendingSubdomainNotFound", () => Effect.void),
            Effect.asVoid
          ),

  read: ({ output }: { output?: EmailSending["Attributes"] }) =>
    Effect.succeed(output),
  list: () => Effect.succeed([]),
});

/** The providers for `EmailRouting` and `EmailSending`. */
export const emailDomainProviders = () =>
  Layer.mergeAll(routingProvider, sendingProvider);
