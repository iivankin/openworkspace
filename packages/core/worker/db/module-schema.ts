/**
 * Core's tables a module may use (`@open-workspace/core/schema`): to
 * reference them from its own tables and to query them. Only these are
 * public; core's other tables can change in any release.
 *
 * `sessions`, `oidcGrants` and `webPushSubscriptions` are here for mail,
 * which joins them in its session checks, its JMAP push subscriptions and
 * its push notifications. Other modules shouldn't rely on them.
 */
export {
  oidcGrants,
  sessions,
  teamMembers,
  teamMembership,
  teams,
  users,
  webPushSubscriptions,
} from "./schema";
