/**
 * Document → plain text with Tiptap's `getText` rules plus the composer's
 * serializers (composer-link-text.ts), so `bodyText` stays what it was:
 * `\n\n` before every block that isn't first (container blocks count, so a
 * list item gives `\n\n\n\n`), `\n` per hard break, links as
 * `label (href)` unless the label is the href, tables as tab-separated rows.
 * Tiptap left out what list items start with; here they have "- " or "1. ".
 */
import { Mark } from "../model/node.ts";
import type { Fragment, Node, TextNode } from "../model/node.ts";
import { isListName } from "../model/schema.ts";
import type { SentAssets } from "./html.ts";

export const LINKED_ATTACHMENT_TEXT_PREFIX = "openworkspace-attachment:";

export function linkTargetSuffix(label: string, href: string) {
  return href && label.trim() !== href ? ` (${href})` : "";
}

/** How an atom reads as text. */
export type AtomText = (node: Node) => string;

/**
 * The sent text: a linked attachment is a token the Worker replaces with
 * `name: url` (or its filename before upload), an inline image its
 * filename, a plain attachment nothing, a stored image its alt.
 */
export function sentAtomText(assets: SentAssets | null, clipboard = false) {
  return ((node) => {
    if (node.type === "storedImage") return String(node.attr("alt") ?? "");

    if (!assets) return "";
    const asset = assets.getAsset(String(node.attr("assetId") ?? ""));

    if (!asset) return "";

    if (assets.isLinked(asset.id)) {
      const text =
        asset.uploadId && !clipboard
          ? `[[${LINKED_ATTACHMENT_TEXT_PREFIX}${asset.uploadId}]]`
          : asset.filename;

      return `\n\n${text}\n\n`;
    }

    return asset.intent === "inline" ? asset.filename : "";
  }) satisfies AtomText;
}

/** `markers`: list items start with "- " or "1. ". */
export function plainText(
  doc: Node,
  atomText: AtomText,
  { markers = true }: { readonly markers?: boolean } = {}
) {
  let label = "";

  const getText = (content: Fragment): string => {
    let text = "";
    /** What a list item starts with, until its first words are written. */
    let marker = "";

    const write = (value: string) => {
      if (value === "") return;
      text += marker + value;
      marker = "";
    };

    const walk = (
      fragment: Fragment,
      base: number,
      list?: { readonly node: Node; readonly indent: string }
    ) => {
      fragment.forEach((node, offset, index) => {
        const pos = base + offset;

        if (markers && node.type === "listItem" && list) {
          marker =
            list.node.type === "orderedList"
              ? `${list.indent}${Number(list.node.attr("start") ?? 1) + index}. `
              : `${list.indent}- `;
        }

        if (node.isBlock && pos > 0) text += "\n\n";

        if (node.type === "table") {
          text += node.content.content
            .map((row) =>
              row.content.content
                .map((cell) => getText(cell.content))
                .join("\t")
            )
            .join("\n");

          return;
        }

        if (node.type === "hardBreak") {
          text += "\n";

          return;
        }

        if (node.type === "composerAsset" || node.type === "storedImage") {
          write(atomText(node));

          return;
        }

        if (node.isText) {
          // SAFETY: isText holds only for TextNode instances.
          const value = (node as TextNode).text;
          const link = Mark.find(node.marks, "link");

          if (!link) {
            write(value);

            return;
          }

          // Bold or italic can split one link into several text nodes.
          label += value;
          const next = fragment.maybeChild(index + 1);

          if (next?.isText && link.isInSet(next.marks)) {
            write(value);

            return;
          }

          write(value + linkTargetSuffix(label, String(link.attrs.href ?? "")));
          label = "";

          return;
        }

        if (isListName(node.type)) {
          walk(node.content, pos + 1, {
            node,
            indent: list ? `${list.indent}  ` : "",
          });
          marker = "";

          return;
        }

        walk(node.content, pos + 1, list);
      });
    };

    walk(content, 0);

    return text;
  };

  return getText(doc.content);
}
