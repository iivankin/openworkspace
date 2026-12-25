/**
 * Zone names people look for. Browsers and Workers list zones under the
 * names CLDR froze ("Europe/Kiev", "Asia/Calcutta"), though they take the
 * current ones too.
 */
const renamed = new Map([
  ["Africa/Asmera", "Africa/Asmara"],
  ["America/Buenos_Aires", "America/Argentina/Buenos_Aires"],
  ["America/Godthab", "America/Nuuk"],
  ["Asia/Calcutta", "Asia/Kolkata"],
  ["Asia/Katmandu", "Asia/Kathmandu"],
  ["Asia/Rangoon", "Asia/Yangon"],
  ["Asia/Saigon", "Asia/Ho_Chi_Minh"],
  ["Atlantic/Faeroe", "Atlantic/Faroe"],
  ["Europe/Kiev", "Europe/Kyiv"],
  ["Pacific/Enderbury", "Pacific/Kanton"],
  ["Pacific/Ponape", "Pacific/Pohnpei"],
  ["Pacific/Truk", "Pacific/Chuuk"],
]);

/** A zone by its current name: "Europe/Kyiv" for "Europe/Kiev". */
export const currentZone = (zone: string) => renamed.get(zone) ?? zone;

/** Every zone the runtime knows, by its current name, UTC first. */
export const allZones = (() => {
  try {
    const names = Intl.supportedValuesOf("timeZone").map(currentZone);

    return [
      "UTC",
      ...[...new Set(names)].filter((zone) => zone !== "UTC").sort(),
    ];
  } catch {
    return ["UTC"];
  }
})();

/** A zone's name as people read it: "America/New York". */
export const zoneText = (zone: string) =>
  currentZone(zone).replaceAll("_", " ");
