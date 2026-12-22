import { describe, expect, it } from "bun:test";

import { parseXml, XmlError } from "../../worker/xml.ts";
import type { XmlElement } from "../../worker/xml.ts";

/** An element as "{ns}name", its text and children, for comparing. */
type Outline = (string | Outline)[];

const outline = (element: XmlElement): Outline => [
  `{${element.ns}}${element.name}`,
  ...(element.text.trim() === "" ? [] : [element.text.trim()]),
  ...element.children.map(outline),
];

describe("parseXml", () => {
  it.each([
    [
      "a default namespace",
      '<propfind xmlns="DAV:"><prop><getetag/></prop></propfind>',
      ["{DAV:}propfind", ["{DAV:}prop", ["{DAV:}getetag"]]],
    ],
    [
      "prefixes, as Apple writes them",
      '<?xml version="1.0" encoding="UTF-8"?>\n<A:propfind xmlns:A="DAV:"><A:prop><B:getctag xmlns:B="http://calendarserver.org/ns/"/></A:prop></A:propfind>',
      [
        "{DAV:}propfind",
        ["{DAV:}prop", ["{http://calendarserver.org/ns/}getctag"]],
      ],
    ],
    [
      "a prefix redeclared inside",
      '<d:a xmlns:d="DAV:"><d:b xmlns:d="urn:x"/><d:c/></d:a>',
      ["{DAV:}a", ["{urn:x}b"], ["{DAV:}c"]],
    ],
    [
      "the default namespace undone",
      '<a xmlns="DAV:"><b xmlns=""/></a>',
      ["{DAV:}a", ["{}b"]],
    ],
    [
      "entities, numeric references and CDATA",
      '<a xmlns="DAV:">x &amp; &lt;y&gt; &#65;&#x42; <![CDATA[<raw & text>]]></a>',
      ["{DAV:}a", "x & <y> AB <raw & text>"],
    ],
    [
      "comments and whitespace around the root",
      '<!-- hi -->\n<a xmlns="DAV:"><!-- inside --><b/></a>\n',
      ["{DAV:}a", ["{DAV:}b"]],
    ],
    [
      "single-quoted attributes",
      "<C:comp-filter xmlns:C='urn:ietf:params:xml:ns:caldav' name='VEVENT'/>",
      ["{urn:ietf:params:xml:ns:caldav}comp-filter"],
    ],
  ])("reads %s", (_, source, expected) => {
    expect(outline(parseXml(source))).toEqual(expected);
  });

  it("keeps attributes by name", () => {
    const element = parseXml(
      '<C:time-range xmlns:C="urn:ietf:params:xml:ns:caldav" start="20260101T000000Z" end="20260201T000000Z"/>'
    );

    expect([...element.attributes]).toEqual([
      ["start", "20260101T000000Z"],
      ["end", "20260201T000000Z"],
    ]);
  });

  it.each([
    ["a DOCTYPE (entity expansion)", '<!DOCTYPE a [<!ENTITY x "y">]><a/>'],
    ["an undeclared prefix", "<d:a/>"],
    ["a mismatched end tag", '<a xmlns="DAV:"><b></a></b>'],
    ["an unclosed element", '<a xmlns="DAV:"><b/>'],
    ["two roots", "<a/><b/>"],
    ["text outside the root", "hello<a/>"],
    ["an unknown entity", "<a>&nbsp;</a>"],
    ["a duplicate attribute", '<a x="1" x="2"/>'],
    ["nothing", "   "],
    ["nesting past the limit", `${"<a>".repeat(100)}${"</a>".repeat(100)}`],
  ])("refuses %s", (_, source) => {
    expect(() => parseXml(source)).toThrow(XmlError);
  });
});
