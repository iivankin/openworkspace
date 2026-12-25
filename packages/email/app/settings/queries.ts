import { CoreApi } from "@open-workspace/core/shared/api";
/**
 * Mail's settings and administration reads and writes, over the mail API's
 * `mailSettings` and `mailAdmin` groups. Each screen provides the ones it
 * uses with `MailClient.layer`.
 */
import { CoreClient } from "@open-workspace/core/ui";
import { Query, UiHttpApi } from "effect/ui";

import { MailApi } from "../../shared/api/mail-api.ts";
import { MailClient, MailTag, toMailError } from "../mail/api.ts";

/** A refusal's sentence, or what to do when the workspace couldn't be reached. */
export const failureText = (cause: unknown) => toMailError(cause).message;

export const SignatureTag = Query.Tag("mail-settings/signature");
export const AutoReplyTag = Query.Tag("mail-settings/auto-reply");

export const NotificationPreferencesTag = Query.Tag(
  "mail-settings/notification-preferences"
);

export const AddressesTag = Query.Tag("mail-admin/addresses");

/** Core's people and teams (GET /api/admin/state): the names the panels need. Core's own reads share the tag. */
export const AdminStateTag = Query.Tag("admin/state");
export const BlockedSendersTag = Query.Tag("mail-admin/blocked-senders");
export const ArchiveTag = Query.Tag("mail-admin/archive");

export const ForwardDestinationsTag = Query.Tag(
  "mail-admin/forward-destinations"
);

const api = { api: MailApi, client: MailClient } as const;

// Settings

/** GET /api/mail/signature: the signed-in person's own signature. */
export class GetSignature extends UiHttpApi.QueryService<GetSignature>()(
  "mail-settings/GetSignature",
  {
    ...api,
    staleTime: "30 seconds",
    group: "mailSettings",
    endpoint: "signature",
    tags: [SignatureTag],
  }
) {}

/** PUT /api/mail/signature. The mailbox list carries signatures too. */
export class SaveSignature extends UiHttpApi.CommandService<SaveSignature>()(
  "mail-settings/SaveSignature",
  {
    ...api,
    group: "mailSettings",
    endpoint: "saveSignature",
    invalidates: () => [SignatureTag, MailTag],
  }
) {}

/** GET /api/mail/auto-replies: the person's own mailboxes that may answer. */
export class GetAutoReplyMailboxes extends UiHttpApi.QueryService<GetAutoReplyMailboxes>()(
  "mail-settings/GetAutoReplyMailboxes",
  {
    ...api,
    staleTime: "30 seconds",
    group: "mailSettings",
    endpoint: "autoReplyMailboxes",
  }
) {}

/** GET /api/mail/mailboxes/:id/auto-reply */
export class GetAutoReply extends UiHttpApi.QueryService<GetAutoReply>()(
  "mail-settings/GetAutoReply",
  {
    ...api,
    group: "mailSettings",
    endpoint: "autoReply",
    staleTime: "1 minute",
    tags: [AutoReplyTag],
  }
) {}

/** PUT /api/mail/mailboxes/:id/auto-reply; the answer is the saved state. */
export class SaveAutoReply extends UiHttpApi.CommandService<SaveAutoReply>()(
  "mail-settings/SaveAutoReply",
  {
    ...api,
    group: "mailSettings",
    endpoint: "saveAutoReply",
    invalidates: () => [AutoReplyTag],
  }
) {}

/** PATCH /api/mail/mailboxes/:id/auto-reply `{ enabled: false }`: the banner's Turn off. */
export class TurnOffAutoReply extends UiHttpApi.CommandService<TurnOffAutoReply>()(
  "mail-settings/TurnOffAutoReply",
  {
    ...api,
    group: "mailSettings",
    endpoint: "turnOffAutoReply",
    invalidates: () => [AutoReplyTag],
  }
) {}

/** GET /api/notifications/preferences: which mailboxes notify the person. */
export class GetNotificationPreferences extends UiHttpApi.QueryService<GetNotificationPreferences>()(
  "mail-settings/GetNotificationPreferences",
  {
    ...api,
    staleTime: "30 seconds",
    group: "mailSettings",
    endpoint: "notificationPreferences",
    tags: [NotificationPreferencesTag],
  }
) {}

/** PUT /api/notifications/preferences/:mailboxId */
export class SetNotificationPreference extends UiHttpApi.CommandService<SetNotificationPreference>()(
  "mail-settings/SetNotificationPreference",
  {
    ...api,
    group: "mailSettings",
    endpoint: "setNotificationPreference",
    mode: "concurrent",
    runGroup: ["params"],
    invalidates: () => [NotificationPreferencesTag],
  }
) {}

// Administration

/** GET /api/admin/mailboxes: every address, with the domains new ones may use. */
export class GetAddresses extends UiHttpApi.QueryService<GetAddresses>()(
  "mail-admin/GetAddresses",
  {
    ...api,
    group: "mailAdmin",
    endpoint: "addresses",
    staleTime: "30 seconds",
    // They name the people and teams they belong to.
    tags: [AddressesTag, AdminStateTag],
  }
) {}

export class GetDirectory extends UiHttpApi.QueryService<GetDirectory>()(
  "mail-admin/GetDirectory",
  {
    api: CoreApi,
    client: CoreClient,
    group: "adminPeople",
    endpoint: "state",
    staleTime: "30 seconds",
    tags: [AdminStateTag],
  }
) {}

// A person's primary mailbox is their sign-in, and lists show mailboxes: all refresh.
const addressChanged = () => [
  AddressesTag,
  MailTag,
  ForwardDestinationsTag,
  AdminStateTag,
];

export class CreateAddress extends UiHttpApi.CommandService<CreateAddress>()(
  "mail-admin/CreateAddress",
  {
    ...api,
    group: "mailAdmin",
    endpoint: "createAddress",
    invalidates: addressChanged,
  }
) {}

export class UpdateAddress extends UiHttpApi.CommandService<UpdateAddress>()(
  "mail-admin/UpdateAddress",
  {
    ...api,
    group: "mailAdmin",
    endpoint: "updateAddress",
    invalidates: addressChanged,
  }
) {}

export class MakePrimary extends UiHttpApi.CommandService<MakePrimary>()(
  "mail-admin/MakePrimary",
  {
    ...api,
    group: "mailAdmin",
    endpoint: "makePrimary",
    invalidates: addressChanged,
  }
) {}

export class DeleteAddress extends UiHttpApi.CommandService<DeleteAddress>()(
  "mail-admin/DeleteAddress",
  {
    ...api,
    group: "mailAdmin",
    endpoint: "deleteAddress",
    invalidates: addressChanged,
  }
) {}

/** GET /api/mail/forward-destinations/:mailboxId: whether each confirmed Cloudflare's email. */
export class GetForwardDestinations extends UiHttpApi.QueryService<GetForwardDestinations>()(
  "mail-admin/GetForwardDestinations",
  {
    ...api,
    staleTime: "30 seconds",
    group: "mailAdmin",
    endpoint: "forwardDestinations",
    tags: [ForwardDestinationsTag],
  }
) {}

/** POST /api/mail/forward-destinations/:mailboxId: adds the ones Email Routing lacks again. */
export class AddForwardDestinations extends UiHttpApi.CommandService<AddForwardDestinations>()(
  "mail-admin/AddForwardDestinations",
  {
    ...api,
    group: "mailAdmin",
    endpoint: "addForwardDestinations",
    invalidates: () => [ForwardDestinationsTag],
  }
) {}

/** GET /api/mail/team-signatures/:mailboxId */
export class GetTeamSignature extends UiHttpApi.QueryService<GetTeamSignature>()(
  "mail-admin/GetTeamSignature",
  {
    ...api,
    staleTime: "30 seconds",
    group: "mailAdmin",
    endpoint: "teamSignature",
    tags: [SignatureTag],
  }
) {}

export class SaveTeamSignature extends UiHttpApi.CommandService<SaveTeamSignature>()(
  "mail-admin/SaveTeamSignature",
  {
    ...api,
    group: "mailAdmin",
    endpoint: "saveTeamSignature",
    invalidates: () => [SignatureTag, MailTag],
  }
) {}

export class GetBlockedSenders extends UiHttpApi.QueryService<GetBlockedSenders>()(
  "mail-admin/GetBlockedSenders",
  {
    ...api,
    staleTime: "30 seconds",
    group: "mailAdmin",
    endpoint: "blockedSenders",
    tags: [BlockedSendersTag],
  }
) {}

export class BlockSender extends UiHttpApi.CommandService<BlockSender>()(
  "mail-admin/BlockSender",
  {
    ...api,
    group: "mailAdmin",
    endpoint: "blockSender",
    invalidates: () => [BlockedSendersTag],
  }
) {}

export class UnblockSender extends UiHttpApi.CommandService<UnblockSender>()(
  "mail-admin/UnblockSender",
  {
    ...api,
    group: "mailAdmin",
    endpoint: "unblockSender",
    mode: "concurrent",
    runGroup: ["query"],
    invalidates: () => [BlockedSendersTag],
  }
) {}

export class GetArchive extends UiHttpApi.QueryService<GetArchive>()(
  "mail-admin/GetArchive",
  {
    ...api,
    staleTime: "30 seconds",
    group: "mailAdmin",
    endpoint: "archive",
    tags: [ArchiveTag],
  }
) {}

export class RunArchive extends UiHttpApi.CommandService<RunArchive>()(
  "mail-admin/RunArchive",
  {
    ...api,
    group: "mailAdmin",
    endpoint: "runArchive",
    invalidates: () => [ArchiveTag],
  }
) {}

export class GetDeliveryReports extends UiHttpApi.QueryService<GetDeliveryReports>()(
  "mail-admin/GetDeliveryReports",
  {
    ...api,
    staleTime: "30 seconds",
    group: "mailAdmin",
    endpoint: "deliveryReports",
  }
) {}
