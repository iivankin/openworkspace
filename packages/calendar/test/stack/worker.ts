import { clearBucket, testWorker } from "@open-workspace/core/testing/worker";

/** A test request naming the booking pages' own hostname, as `Calendar({ bookingHostname })` sets it on a deploy. */
const BOOKING_HOSTNAME_HEADER = "x-test-booking-hostname";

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
        hostname === null ? env : { ...env, BOOKING_HOSTNAME: hostname },
        ctx
      );
    },
  } satisfies ExportedHandler<Env>;
}
