import {
  isValidExternalEmailAddress,
  normalizeExternalEmailAddress,
  PEOPLE_READ_SCOPE,
  WORKSPACE_SCOPE,
} from "@open-workspace/core/shared";
import {
  ApiFailure,
  Authenticated,
  OAuthScope,
} from "@open-workspace/core/shared/api";
import { Effect, Schema, SchemaTransformation } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import {
  isMailboxIcon,
  listPostingPolicies,
  mailboxColors,
  mailboxDeliveries,
  MAX_FORWARD_DESTINATIONS,
} from "../../addresses.ts";
import { BLOCK_SENDERS_SCOPE } from "../../permissions.ts";
import { MailGuard } from "../mail-guard.ts";
import {
  maxItems,
  maxLength,
  minItems,
  minLength,
  rule,
  ruleAt,
  TrimmedString,
} from "../rules.ts";
import { SignatureInput, SignatureView } from "./mail-settings.ts";

const ok = { ok: Schema.Literal(true) };
const Done = Schema.Struct(ok);

/* Addresses ------------------------------------------------------------ */

export const MailboxDelivery = Schema.Literals(mailboxDeliveries);

export const MailboxColor = Schema.Literals(mailboxColors);

/** A team address's icon: one emoji. */
export const MailboxIcon = Schema.String.check(
  rule(isMailboxIcon, "Use one emoji")
);

export const ListPostingPolicy = Schema.Literals(listPostingPolicies);

/** An address as Administration lists it. Dates are ISO strings. */
export const AdminAddress = Schema.Struct({
  id: Schema.String,
  address: Schema.String,
  displayName: Schema.String,
  ownerUserId: Schema.NullOr(Schema.String),
  teamId: Schema.NullOr(Schema.String),
  delivery: MailboxDelivery,
  listPosting: ListPostingPolicy,
  isPrimary: Schema.Boolean,
  aliasOf: Schema.NullOr(Schema.String),
  forwardTo: Schema.NullOr(Schema.Array(Schema.String)),
  catchAll: Schema.Boolean,
  /** A team address's emoji and colour in the mail app; null for none. */
  icon: Schema.NullOr(Schema.String),
  color: Schema.NullOr(MailboxColor),
  domain: Schema.String,
  createdByUserId: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  kind: Schema.Literals(["personal", "shared"]),
});

export type AdminAddress = typeof AdminAddress.Type;

export const AdminAddresses = Schema.Struct({
  ...ok,
  mailboxes: Schema.Array(AdminAddress),
  /** The workspace's domains, primary first: where new addresses may go. */
  domains: Schema.Array(Schema.String),
  /**
   * Domains of existing addresses that `domains` no longer lists. Those
   * addresses keep working; no new address can be created on them.
   */
  unlistedDomains: Schema.Array(Schema.String),
});

export type AdminAddresses = typeof AdminAddresses.Type;

/** An outside address, as core's `emailSchema` checks it; the server normalizes it. */
const EmailAddress = Schema.String.check(
  rule(isValidExternalEmailAddress, "Enter a valid email address"),
  maxLength(254)
).pipe(
  Schema.decodeTo(
    Schema.String,
    SchemaTransformation.transform({
      decode: (value: string) => normalizeExternalEmailAddress(value),
      encode: (value: string) => value,
    })
  )
);

/** A forward's outside addresses: distinct, lowercase, at most five. */
const ForwardTo = Schema.Array(EmailAddress)
  .check(minItems(1), maxItems(MAX_FORWARD_DESTINATIONS))
  .pipe(
    Schema.decodeTo(
      Schema.Array(Schema.String),
      SchemaTransformation.transform({
        decode: (values: readonly string[]) => {
          const distinct: readonly string[] = [
            ...new Set(values.map((value) => value.toLowerCase())),
          ];

          return distinct;
        },
        encode: (values: readonly string[]) => values,
      })
    )
  );

const Id = Schema.String.check(minLength(1));
const DisplayName = TrimmedString.check(minLength(2), maxLength(80));

/**
 * How an address delivers. An alias names the mailbox it delivers into, a
 * forward its outside addresses; only an inbox can be its domain's
 * catch-all. The server checks them against the stored addresses.
 */
const deliveryFields = {
  aliasOf: Schema.optionalKey(Schema.NullOr(Id)),
  forwardTo: Schema.optionalKey(Schema.NullOr(ForwardTo)),
  catchAll: Schema.optionalKey(Schema.Boolean),
};

/** A team address's face in the mail app: one emoji and a colour, each null for none. */
const faceFields = {
  icon: Schema.optionalKey(Schema.NullOr(MailboxIcon)),
  color: Schema.optionalKey(Schema.NullOr(MailboxColor)),
};

/** A new address: it belongs to one person, or is shared by the members of one team. */
export const AddressInput = Schema.Struct({
  address: EmailAddress,
  displayName: DisplayName,
  ownerUserId: Schema.NullOr(Id),
  teamId: Schema.NullOr(Id),
  /** Defaults to "inbox". */
  delivery: MailboxDelivery.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("inbox" as const))
  ),
  /** Defaults to "workspace". */
  listPosting: ListPostingPolicy.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("workspace" as const))
  ),
  ...deliveryFields,
  ...faceFields,
}).check(
  ruleAt(
    "teamId",
    (input: {
      readonly ownerUserId: string | null;
      readonly teamId: string | null;
    }) => Boolean(input.ownerUserId) !== Boolean(input.teamId),
    "Choose either an owner or a team"
  ),
  ruleAt(
    "delivery",
    (input: { readonly delivery: string; readonly teamId: string | null }) =>
      input.delivery !== "list" || Boolean(input.teamId),
    "Only a team address can be a mailing list"
  ),
  ruleAt(
    "icon",
    (input: {
      readonly teamId: string | null;
      readonly icon?: string | null;
      readonly color?: string | null;
    }) => Boolean(input.teamId) || (!input.icon && !input.color),
    "Only a team address has an icon and a colour"
  )
);

export type AddressInput = typeof AddressInput.Type;

/** A change to an address: what it leaves out stays as it is. */
export const AddressChange = Schema.Struct({
  displayName: Schema.optionalKey(DisplayName),
  /** Team addresses only: the team. */
  teamId: Schema.optionalKey(Id),
  delivery: Schema.optionalKey(MailboxDelivery),
  listPosting: Schema.optionalKey(ListPostingPolicy),
  ...deliveryFields,
  ...faceFields,
});

export type AddressChange = typeof AddressChange.Type;

/* Workspace blocked senders ---------------------------------------------- */

export const BlockedSender = Schema.Struct({
  pattern: Schema.String,
  scope: Schema.Literals(["domain", "address"]),
  createdByName: Schema.NullOr(Schema.String),
  /** ISO string. */
  createdAt: Schema.String,
});

export type BlockedSender = typeof BlockedSender.Type;

const BlockPattern = TrimmedString.check(minLength(3), maxLength(320));

export const BlockSenderInput = Schema.Struct({
  pattern: BlockPattern,
  /** Also move mail already delivered from the pattern to Spam in every mailbox. Defaults to true. */
  moveExisting: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(true))
  ),
});

export type BlockSenderInput = typeof BlockSenderInput.Type;

/** What blocking moved to Spam; null when `moveExisting` was false. */
export const BlockedMailMoved = Schema.Struct({
  conversations: Schema.Number,
  mailboxes: Schema.Number,
  failedMailboxes: Schema.Number,
});

export type BlockedMailMoved = typeof BlockedMailMoved.Type;

export const SenderBlocked = Schema.Struct({
  ...ok,
  /** As stored: lowercase, a domain as `@example.com`. */
  pattern: Schema.String,
  moved: Schema.NullOr(BlockedMailMoved),
});

/* Mail archive ------------------------------------------------------------ */

export const ArchiveEntry = Schema.Struct({
  id: Schema.String,
  /** Null once its mailbox is gone. */
  mailbox: Schema.NullOr(Schema.String),
  direction: Schema.Literals(["incoming", "outgoing"]),
  status: Schema.Literals(["pending", "archived", "failed", "abandoned"]),
  attempts: Schema.Number,
  lastError: Schema.NullOr(Schema.String),
  /** Epoch milliseconds. */
  createdAt: Schema.Number,
});

export type ArchiveEntry = typeof ArchiveEntry.Type;

export const ArchiveStatus = Schema.Struct({
  /** False when deployed without `Email({ archive })`. */
  enabled: Schema.Boolean,
  years: Schema.NullOr(Schema.Number),
  archived: Schema.Number,
  pending: Schema.Number,
  failed: Schema.Number,
  abandoned: Schema.Number,
  /** The newest open and abandoned entries, at most 20. */
  open: Schema.Array(ArchiveEntry),
});

export type ArchiveStatus = typeof ArchiveStatus.Type;

/* Delivery reports --------------------------------------------------------- */

const domainTotals = {
  domain: Schema.String,
  reports: Schema.Number,
  passed: Schema.Number,
  failed: Schema.Number,
  /** Fewer than `reports` when only the newest were read for details. */
  detailed: Schema.Number,
};

export const TlsFailure = Schema.Struct({
  result: Schema.String,
  mx: Schema.NullOr(Schema.String),
  sendingIp: Schema.NullOr(Schema.String),
  count: Schema.Number,
  detail: Schema.NullOr(Schema.String),
  /** Epoch milliseconds of the newest report. */
  endsAt: Schema.Number,
  /** The domains that reported it, comma-separated. */
  reporter: Schema.String,
});

export type TlsFailure = typeof TlsFailure.Type;

export const TlsDomainReport = Schema.Struct({
  ...domainTotals,
  failures: Schema.Array(TlsFailure),
});

export type TlsDomainReport = typeof TlsDomainReport.Type;

export const DmarcSource = Schema.Struct({
  ip: Schema.String,
  messages: Schema.Number,
  passed: Schema.Number,
  failed: Schema.Number,
  reporters: Schema.Array(Schema.String),
  /** Epoch milliseconds. */
  lastSeen: Schema.Number,
});

export type DmarcSource = typeof DmarcSource.Type;

export const DmarcDomainReport = Schema.Struct({
  ...domainTotals,
  /** As the newest report gives it, and who sent that. */
  policy: Schema.NullOr(
    Schema.Struct({ value: Schema.String, reporter: Schema.String })
  ),
  sources: Schema.Array(DmarcSource),
});

export type DmarcDomainReport = typeof DmarcDomainReport.Type;

export const DeliveryReports = Schema.Struct({
  /** The window shown, in days. */
  days: Schema.Number,
  tls: Schema.Array(TlsDomainReport),
  dmarc: Schema.Array(DmarcDomainReport),
});

export type DeliveryReports = typeof DeliveryReports.Type;

/* Forward destinations -------------------------------------------------------- */

export const ForwardDestination = Schema.Struct({
  email: Schema.String,
  /** Null when Email Routing isn't connected. */
  status: Schema.NullOr(Schema.Literals(["confirmed", "waiting", "missing"])),
});

export type ForwardDestination = typeof ForwardDestination.Type;

export const ForwardDestinations = Schema.Struct({
  ...ok,
  /** False in local development, where there is no Email Routing. */
  connected: Schema.Boolean,
  destinations: Schema.Array(ForwardDestination),
});

const mailboxIdParams = { mailboxId: Schema.String };
const idParams = { id: Schema.String };
const changeScope = { anyOf: ["admin.people", "admin.teams"] } as const;
const workspaceScope = { allOf: [WORKSPACE_SCOPE] } as const;
const blockScope = { allOf: [BLOCK_SENDERS_SCOPE] } as const;

/**
 * Administration: addresses (personal ones with people, team ones with
 * teams), workspace blocked senders, the mail archive and delivery reports
 * (administrators), forward destinations and team signatures.
 */
export class MailAdminGroup extends HttpApiGroup.make("mailAdmin")
  .add(
    // Reading them is part of seeing the workspace; changing one is a
    // person's (admin.people) or a team's (admin.teams), as the server checks.
    HttpApiEndpoint.get("addresses", "/api/admin/mailboxes", {
      success: AdminAddresses,
      error: ApiFailure,
    }).annotate(OAuthScope, { allOf: [PEOPLE_READ_SCOPE] }),
    HttpApiEndpoint.post("createAddress", "/api/admin/mailboxes", {
      payload: AddressInput,
      success: Schema.Struct({ ...ok, mailboxId: Schema.String }).pipe(
        HttpApiSchema.status(201)
      ),
      error: ApiFailure,
    }).annotate(OAuthScope, changeScope),
    HttpApiEndpoint.patch("updateAddress", "/api/admin/mailboxes/:id", {
      params: idParams,
      payload: AddressChange,
      success: Done,
      error: ApiFailure,
    }).annotate(OAuthScope, changeScope),
    HttpApiEndpoint.post("makePrimary", "/api/admin/mailboxes/:id/primary", {
      params: idParams,
      success: Done,
      error: ApiFailure,
    }).annotate(OAuthScope, changeScope),
    HttpApiEndpoint.delete("deleteAddress", "/api/admin/mailboxes/:id", {
      params: idParams,
      success: Schema.Struct({ ...ok, mailboxId: Schema.String }),
      error: ApiFailure,
    }).annotate(OAuthScope, changeScope),

    HttpApiEndpoint.get("blockedSenders", "/api/admin/blocked-senders", {
      success: Schema.Struct({
        ...ok,
        blockedSenders: Schema.Array(BlockedSender),
      }),
      error: ApiFailure,
    }).annotate(OAuthScope, blockScope),
    HttpApiEndpoint.post("blockSender", "/api/admin/blocked-senders", {
      payload: BlockSenderInput,
      success: SenderBlocked,
      error: ApiFailure,
    }).annotate(OAuthScope, blockScope),
    HttpApiEndpoint.delete("unblockSender", "/api/admin/blocked-senders", {
      query: { pattern: BlockPattern },
      success: Done,
      error: ApiFailure,
    }).annotate(OAuthScope, blockScope),

    HttpApiEndpoint.get("archive", "/api/mail/archive", {
      success: Schema.Struct({ ...ok, ...ArchiveStatus.fields }),
      error: ApiFailure,
    }).annotate(OAuthScope, workspaceScope),
    /** Archive now: every open entry, without waiting for its backoff. */
    HttpApiEndpoint.post("runArchive", "/api/mail/archive/run", {
      success: Schema.Struct(ok).pipe(HttpApiSchema.status(202)),
      error: ApiFailure,
    }).annotate(OAuthScope, workspaceScope),

    HttpApiEndpoint.get("deliveryReports", "/api/mail/reports", {
      success: Schema.Struct({ ...ok, ...DeliveryReports.fields }),
      error: ApiFailure,
    }).annotate(OAuthScope, workspaceScope),

    // For the address editor under People or Teams; browser sessions only.
    HttpApiEndpoint.get(
      "forwardDestinations",
      "/api/mail/forward-destinations/:mailboxId",
      {
        params: mailboxIdParams,
        success: ForwardDestinations,
        error: ApiFailure,
      }
    ),
    /** Adds the forward's destinations Email Routing is missing again. */
    HttpApiEndpoint.post(
      "addForwardDestinations",
      "/api/mail/forward-destinations/:mailboxId",
      { params: mailboxIdParams, success: Done, error: ApiFailure }
    ),

    // A team address's signature, for people who manage teams; browser sessions only.
    HttpApiEndpoint.get(
      "teamSignature",
      "/api/mail/team-signatures/:mailboxId",
      {
        params: mailboxIdParams,
        success: SignatureView,
        error: ApiFailure,
      }
    ),
    HttpApiEndpoint.put(
      "saveTeamSignature",
      "/api/mail/team-signatures/:mailboxId",
      {
        params: mailboxIdParams,
        payload: SignatureInput,
        success: SignatureView,
        error: ApiFailure,
      }
    )
  )
  .middleware(MailGuard)
  .middleware(Authenticated) {}
