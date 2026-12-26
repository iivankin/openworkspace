import { clearBucket, testWorker } from "@open-workspace/core/testing/worker";

/** A test request naming the booking pages' own hostname, as `Calendar({ bookingHostname })` sets it on a deploy. */
const BOOKING_HOSTNAME_HEADER = "x-test-booking-hostname";

/** A test request for a Worker with a Turnstile widget, as a deploy makes one. */
const TURNSTILE_HEADER = "x-test-turnstile";

const withHooks = testWorker({
  reset: async (env) => {
    await clearBucket(env.MAIL_STORAGE);
  },
});

// The calendar's test Worker: core's test routes, received mail emptied
// between files, and booking pages on their own hostname when a request asks.
export default function calendarTestWorker(
  workspace: Parameters<typeof withHooks>[0]
) {
  const handlers = withHooks(workspace);

  return {
    ...handlers,
    fetch(request, env, ctx) {
      const hostname = request.headers.get(BOOKING_HOSTNAME_HEADER);

      return handlers.fetch(
        request,
        {
          ...env,
          ...(hostname !== null && { BOOKING_HOSTNAME: hostname }),
          ...(request.headers.has(TURNSTILE_HEADER) && {
            TURNSTILE_SITE_KEY: "site-key",
            TURNSTILE_SECRET_KEY: "secret-key",
          }),
        },
        ctx
      );
    },
  } satisfies ExportedHandler<Env>;
}
