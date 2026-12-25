/** The locale dates are written in, for a device's own locale and clock; undefined is the device's. */
export const dateLocaleFor = (own: string, twelveHours: boolean) =>
  /^en\b/iu.test(own) ? undefined : `en-GB-u-hc-${twelveHours ? "h12" : "h23"}`;

const device = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
}).resolvedOptions();

/**
 * The app speaks English, so dates do too, whatever the device's language
 * (not "Today, пятница"): an English device keeps its own spelling, and any
 * other gets the day before the month and the clock its people use. Every
 * date on screen is formatted with it.
 */
export const dateLocale = dateLocaleFor(device.locale, device.hour12 === true);
