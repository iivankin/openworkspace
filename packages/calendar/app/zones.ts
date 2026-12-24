/** Every zone the browser knows. */
const zones = (() => {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return ["UTC"];
  }
})();

/** A zone's name as people read it: "America/New York". */
export const zoneText = (zone: string) => zone.replaceAll("_", " ");

/** A time zone field's choices, the current one among them. */
export const zoneOptions = (current: string) =>
  (zones.includes(current) ? zones : [current, ...zones]).map(
    (zone) => [zone, zoneText(zone)] as const
  );
