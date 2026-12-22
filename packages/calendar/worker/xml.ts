/**
 * The little XML WebDAV needs: a namespace-aware reader for request bodies
 * (PROPFIND, REPORT, PROPPATCH, MKCALENDAR) and a writer's escaping. The
 * Workers runtime has no DOMParser. Bodies are small and come from
 * clients, so a DOCTYPE (entity expansion) is refused and depth is capped.
 */

export type XmlElement = {
  /** The namespace URI ("DAV:"), or "" for none. */
  readonly ns: string;
  /** The local name ("propfind"). */
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: readonly XmlElement[];
  /** The text directly inside, entities decoded. */
  readonly text: string;
};

export class XmlError extends Error {}

const MAX_DEPTH = 64;

const NAME = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?/u;

const named = new Map([
  ["lt", "<"],
  ["gt", ">"],
  ["amp", "&"],
  ["quot", '"'],
  ["apos", "'"],
]);

function decode(text: string) {
  return text.replaceAll(
    /&(#x[\da-fA-F]+|#\d+|[a-z]+);/gu,
    (whole, entity: string) => {
      if (entity.startsWith("#x")) {
        const code = Number.parseInt(entity.slice(2), 16);

        return code <= 0x10_ff_ff ? String.fromCodePoint(code) : whole;
      }

      if (entity.startsWith("#")) {
        const code = Number(entity.slice(1));

        return code <= 0x10_ff_ff ? String.fromCodePoint(code) : whole;
      }

      const value = named.get(entity);

      if (value === undefined) throw new XmlError(`Unknown entity &${entity};`);

      return value;
    }
  );
}

type Open = {
  qname: string;
  attributes: Map<string, string>;
  scope: Map<string, string>;
  children: XmlElement[];
  text: string;
};

function resolve(open: Open, qname: string, attribute = false) {
  const colon = qname.indexOf(":");
  const prefix = colon === -1 ? "" : qname.slice(0, colon);
  const name = colon === -1 ? qname : qname.slice(colon + 1);

  // An unprefixed attribute is in no namespace (Namespaces in XML §6.2).
  if (prefix === "" && attribute) return { ns: "", name };
  const ns = open.scope.get(prefix);

  if (ns === undefined) {
    if (prefix === "") return { ns: "", name };
    throw new XmlError(`Undeclared prefix ${prefix}`);
  }

  return { ns, name };
}

/** Reads a document; its root element. Throws `XmlError` on anything malformed. */
export function parseXml(source: string) {
  const stack: Open[] = [];
  let root: XmlElement | null = null;
  let at = 0;

  const fail = (message: string): never => {
    throw new XmlError(`${message} at ${at}`);
  };

  while (at < source.length) {
    const lt = source.indexOf("<", at);
    const textEnd = lt === -1 ? source.length : lt;
    const between = source.slice(at, textEnd);
    const parent = stack.at(-1);

    if (parent) parent.text += decode(between);
    else if (between.trim() !== "") fail("Text outside the root element");

    if (lt === -1) break;
    at = lt;

    if (source.startsWith("<?", at)) {
      const end = source.indexOf("?>", at);

      if (end === -1) fail("Unclosed processing instruction");
      at = end + 2;
    } else if (source.startsWith("<!--", at)) {
      const end = source.indexOf("-->", at);

      if (end === -1) fail("Unclosed comment");
      at = end + 3;
    } else if (source.startsWith("<![CDATA[", at)) {
      const end = source.indexOf("]]>", at);

      if (end === -1) fail("Unclosed CDATA");

      if (parent) {
        parent.text += source.slice(at + 9, end);
      } else {
        fail("CDATA outside the root element");
      }

      at = end + 3;
    } else if (source.startsWith("<!", at)) {
      fail("A DOCTYPE isn't allowed");
    } else if (source.startsWith("</", at)) {
      const end = source.indexOf(">", at);

      if (end === -1) fail("Unclosed end tag");
      const qname = source.slice(at + 2, end).trim();
      const open = stack.pop();

      if (!open || open.qname !== qname) fail(`Mismatched </${qname}>`);
      else {
        const element = {
          ...resolve(open, open.qname),
          attributes: open.attributes,
          children: open.children,
          text: open.text,
        };

        const outer = stack.at(-1);

        if (outer) outer.children.push(element);
        else root = element;
      }

      at = end + 1;
    } else {
      at += 1;
      const qname = NAME.exec(source.slice(at))?.[0];

      if (qname) {
        at += qname.length;
      } else {
        fail("A tag without a name");
      }

      if (root !== null) fail("A second root element");
      const raw = new Map<string, string>();

      for (;;) {
        const space = /^\s*/u.exec(source.slice(at))?.[0] ?? "";
        at += space.length;

        if (source.startsWith("/>", at) || source.startsWith(">", at)) break;

        if (space === "") fail("Attributes need space between them");

        const attribute =
          /^([A-Za-z_][\w.:-]*)\s*=\s*("([^"<]*)"|'([^'<]*)')/u.exec(
            source.slice(at)
          );

        if (attribute?.[1]) {
          if (raw.has(attribute[1])) fail(`Attribute ${attribute[1]} twice`);
          raw.set(attribute[1], decode(attribute[3] ?? attribute[4] ?? ""));
          at += attribute[0].length;
        } else {
          fail("A malformed attribute");
        }

        if (at >= source.length) fail("Unclosed start tag");
      }

      const scope = new Map(
        parent?.scope ?? [["xml", "http://www.w3.org/XML/1998/namespace"]]
      );

      for (const [key, value] of raw) {
        if (key === "xmlns") scope.set("", value);
        else if (key.startsWith("xmlns:")) scope.set(key.slice(6), value);
      }

      const open: Open = {
        qname: qname ?? "",
        attributes: new Map(),
        scope,
        children: [],
        text: "",
      };

      for (const [key, value] of raw) {
        if (key !== "xmlns" && !key.startsWith("xmlns:")) {
          const { ns, name } = resolve(open, key, true);
          open.attributes.set(ns === "" ? name : `${ns}${name}`, value);
        }
      }

      if (source.startsWith("/>", at)) {
        at += 2;

        const element = {
          ...resolve(open, open.qname),
          attributes: open.attributes,
          children: [],
          text: "",
        };

        if (parent) parent.children.push(element);
        else root = element;
      } else {
        at += 1;

        if (stack.length >= MAX_DEPTH) fail("Nested too deep");
        stack.push(open);
      }
    }
  }

  if (stack.length > 0) fail("Unclosed element");

  return root ?? fail("No root element");
}

/** The children of `element` with this namespace and name. */
export const childrenOf = (element: XmlElement, ns: string, name: string) =>
  element.children.filter((child) => child.ns === ns && child.name === name);

/** The first child of `element` with this namespace and name. */
export const childOf = (element: XmlElement, ns: string, name: string) =>
  element.children.find((child) => child.ns === ns && child.name === name);

/** Text for an XML text node or attribute value. */
export const escapeXml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
