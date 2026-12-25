import { allZones, currentZone, zoneText } from "../shared/zone-names";

export { zoneText };

/** A time zone field's choices, the current one among them. */
export const zoneOptions = (current: string) =>
  // Under the name it's kept by, which the field's value has to match.
  (allZones.includes(currentZone(current))
    ? allZones.map((zone) => (zone === currentZone(current) ? current : zone))
    : [current, ...allZones]
  ).map((zone) => [zone, zoneText(zone)] as const);
