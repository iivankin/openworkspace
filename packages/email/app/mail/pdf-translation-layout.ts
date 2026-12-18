import { Predicate } from "effect";
import { AnnotationMode, OPS, Util } from "pdfjs-dist";
import type { PDFPageProxy } from "pdfjs-dist";

/** One line of a PDF page's text, where it sits in the page at scale 1. */
export type PdfTextBlock = {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly fontSize: number;
  readonly fontFamily: string;
  readonly bold: boolean;
  readonly italic: boolean;
  /** It has letters to translate (not just numbers or symbols). */
  readonly translate: boolean;
};

export type PdfTranslationLayout = {
  readonly width: number;
  readonly height: number;
  readonly blocks: readonly PdfTextBlock[];
  /** The page's text-drawing operations, left out when the translated page is painted. */
  readonly omittedOperations: readonly number[];
};

const textOperations = new Set<number>([
  OPS.showText,
  OPS.showSpacedText,
  OPS.nextLineShowText,
  OPS.nextLineSetSpacingShowText,
]);

/**
 * A page's text lines and the operations that draw them, so the page can be
 * painted without its text and the translation laid over it. Throws (with a
 * sentence for the person) when the page's text can't be replaced in place.
 */
export async function getPdfTranslationLayout(page: PDFPageProxy) {
  const [content, operators] = await Promise.all([
    page.getTextContent(),
    page.getOperatorList({ annotationMode: AnnotationMode.DISABLE }),
  ]);

  // Text used as a clipping path cannot be removed without changing the graphics.
  // Invisible OCR text also needs a different approach: the scan already contains text.
  if (
    operators.fnArray.some(
      (op, i) =>
        op === OPS.setTextRenderingMode && operators.argsArray[i]?.[0] !== 0
    )
  ) {
    throw new Error(
      "Inline translation is unavailable for this page's text rendering"
    );
  }

  const viewport = page.getViewport({ scale: 1 });
  const blocks: PdfTextBlock[] = [];

  for (const item of content.items) {
    if (!("str" in item) || !item.str.trim()) continue;
    const style = content.styles[item.fontName];
    const transform = Util.transform(viewport.transform, item.transform);

    if (
      !style ||
      style.vertical ||
      Math.abs(transform[1]) > 0.01 ||
      Math.abs(transform[2]) > 0.01 ||
      transform[0] <= 0 ||
      transform[3] >= 0
    ) {
      throw new Error("Inline translation is unavailable for rotated text");
    }

    const fontSize = Math.abs(transform[3]);
    let name = "";

    try {
      // A PDF.js font object; only its name is read.
      const font = page.commonObjs.get(item.fontName);

      name =
        Predicate.hasProperty(font, "name") && Predicate.isString(font.name)
          ? font.name
          : "";
    } catch {
      name = "";
    }

    blocks.push({
      text: item.str,
      x: transform[4],
      y: transform[5] - (style.ascent ?? 0.8) * fontSize,
      width: Math.max(item.width, 1),
      fontSize,
      fontFamily: style.fontFamily,
      bold: /bold|black|heavy/iu.test(name),
      italic: /italic|oblique/iu.test(name),
      translate: /\p{L}/u.test(item.str),
    });
  }

  return {
    width: viewport.width,
    height: viewport.height,
    blocks,
    // Use the public render filter instead of covering glyphs with rectangles;
    // PDF backgrounds, logos and table rules retain their original paint order.
    omittedOperations: operators.fnArray.flatMap((op, i) =>
      textOperations.has(op) ? [i] : []
    ),
  };
}

/** The layout with its translated blocks' text replaced, in order. */
export function withTranslations(
  layout: PdfTranslationLayout,
  translations: readonly string[]
) {
  let index = 0;

  return {
    ...layout,
    blocks: layout.blocks.map((block) => {
      if (!block.translate) return block;
      const text = translations[index] ?? block.text;
      index += 1;

      return { ...block, text: text.replaceAll(/\s+/gu, " ") };
    }),
  };
}
