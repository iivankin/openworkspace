/**
 * Mail, when this workspace installs it. The calendar works without it:
 * events, reminders, feeds, booking pages and CalDAV need no mail; inviting
 * guests, booking confirmations and the cards in messages do. Mail's
 * services come from core (`moduleServices`), not from importing the
 * package, so a workspace without mail doesn't need it.
 */
import { moduleServices } from "@open-workspace/core/module";
import type { ModuleEvent } from "@open-workspace/core/module";
// Types only: declares mail's services in `ModuleServices`.
import type { ModuleMail } from "@open-workspace/email/module";

/** Whether this workspace has mail. */
export const mailInstalled = () => moduleServices("email") !== undefined;

/** The mailboxes a person sends from, their own first; none without mail. */
export async function sendingMailboxes(env: Env, userId: string) {
  return (await moduleServices("email")?.sendingMailboxes(env, userId)) ?? [];
}

/** What a person may do with a mailbox; null when they can't see it, or without mail. */
export async function mailboxAccessOf(
  env: Env,
  input: { userId: string; mailboxId: string }
) {
  return (await moduleServices("email")?.mailboxAccessOf(env, input)) ?? null;
}

/** A received message's MIME; null without mail. */
export async function readReceivedMessage(
  env: Env,
  input: { mailboxId: string; messageId: string }
) {
  return (
    (await moduleServices("email")?.readReceivedMessage(env, input)) ?? null
  );
}

/** What an `email.received` event names: only mail sends it, so mail is there. */
export function mailEventData(event: ModuleEvent) {
  const mail = moduleServices("email");

  if (!mail) throw new Error(`${event.type} came without mail installed`);

  return mail.mailEventData(event);
}

/**
 * Sends a message from a mailbox: null when sent, or why it wasn't (the
 * sender can't send from the mailbox, the message is invalid, or there's
 * no mail).
 */
export async function sendMail(env: Env, message: ModuleMail) {
  const mail = moduleServices("email");

  if (!mail) return "This workspace has no mail to send it with";

  try {
    await mail.sendMail(env, message);

    return null;
  } catch (error) {
    if (mail.isMailSendError(error)) return error.message;
    throw error;
  }
}
