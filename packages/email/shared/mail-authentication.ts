/**
 * Sender authentication as reported by Cloudflare Email Routing in the
 * headers it prepends to every inbound message. Parsed at ingestion (or
 * lazily from the stored original) by `worker/mail/auth-headers.ts`.
 */

export {
  authResults,
  AuthResult,
  DmarcPolicy,
  DkimResult,
  UpstreamAuthenticationClaim,
  ArcSealer,
  SenderVerdict,
  SenderVerdictReason,
  InboundAuthentication,
  ListUnsubscribeReason,
  ListUnsubscribe,
  MessageSecurity,
} from "./api/sender-schemas.ts";
