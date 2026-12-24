/** "Kate Morgan <kate@example.com>" or "kate@example.com", wherever they are in a pasted list. */
const GUEST =
  /(?:"(?<quoted>[^"]*)"|(?<plain>[^<>,;"@]*))\s*<(?<named>[^<>\s]+)>|(?<bare>[^\s,;]+)/gu;

/** The Guests field's people, each address once, as typed or pasted from an address line. */
export function guestList(value: string) {
  const guests = new Map<string, { address: string; name: string | null }>();

  for (const { groups = {} } of value.matchAll(GUEST)) {
    const address = groups.named ?? groups.bare ?? "";
    const name = (groups.quoted ?? groups.plain ?? "").trim();
    const key = address.toLowerCase();

    if (!guests.get(key)?.name) {
      guests.set(key, { address, name: name === "" ? null : name });
    }
  }

  return [...guests.values()];
}
