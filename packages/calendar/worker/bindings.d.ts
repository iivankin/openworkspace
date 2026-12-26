// A script, not a module: its interface merges into the global Env.
interface Env {
  /** The booking form's Cloudflare Turnstile widget, which a deploy makes; `alchemy dev` has none. */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  /** The booking pages' own hostname (`Calendar({ bookingHostname })`), empty when they're at /book. */
  BOOKING_HOSTNAME?: string;
  /** Encrypts the app password in a configuration profile's link (profile.ts). */
  CALENDAR_LINK_KEY: string;
}
