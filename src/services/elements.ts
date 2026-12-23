import { SaxesParser } from "@salve-iterum/saxes";

export interface ElementRange {
  name: string;
  openStart: number; // offset of "<" in the start tag
  openEnd: number; // offset just after ">" in the start tag
  closeStart: number; // offset of "<" in the end tag
  closeEnd: number; // offset just after ">" in the end tag
  selfClosing: boolean;
  xmlns: string; // namespace declarations in the start tag, e.g. ` xmlns="urn:x"`
}

// Elements in the text, innermost first. If the text is not well formed, returns only
// those that closed before the first error: after it, tags can't be paired reliably.
export function parseElements(text: string): ElementRange[] {
  const parser = new SaxesParser({ position: true });
  const stack: Pick<
    ElementRange,
    "name" | "openStart" | "openEnd" | "xmlns"
  >[] = [];
  const elements: ElementRange[] = [];

  parser.on("opentag", (tag) => {
    const openEnd = parser.position;
    // "<" cannot appear inside a start tag, so the last one before ">" starts it.
    const openStart = text.lastIndexOf("<", openEnd - 1);
    // Namespace declarations as source text (so "&" is re-escaped), for splitTags to repeat.
    const xmlns = Object.entries(tag.attributes)
      .filter(([name]) => name === "xmlns" || name.startsWith("xmlns:"))
      .map(([name, uri]) => ` ${name}="${uri.replace(/&/g, "&amp;")}"`)
      .join("");
    stack.push({ name: tag.name, openStart, openEnd, xmlns });
  });

  parser.on("closetag", (tag) => {
    const open = stack.pop();
    if (!open) return;
    if (tag.isSelfClosing) {
      elements.push({
        ...open,
        closeStart: open.openEnd,
        closeEnd: open.openEnd,
        selfClosing: true,
      });
      return;
    }
    const closeEnd = parser.position;
    const closeStart = text.lastIndexOf("</", closeEnd - 1);
    // saxes reports a mismatched end tag only after closing the element with it.
    if (text.slice(closeStart + 2, closeEnd - 1).trimEnd() !== open.name) return;
    elements.push({ ...open, closeStart, closeEnd, selfClosing: false });
  });

  // saxes doesn't read the DTD, so entities declared there look undefined. They
  // don't affect the tags, so carry on.
  parser.on("error", (err) => {
    if (!err.message.endsWith("undefined entity.")) throw err;
  });

  try {
    parser.write(text).close();
  } catch {
    // Not well formed: keep what closed before the error.
  }
  return elements;
}

// The innermost element whose tags or content contain the offset.
export function findEnclosing(
  elements: ElementRange[],
  offset: number,
): ElementRange | undefined {
  return elements.find((e) => e.openStart < offset && offset < e.closeEnd);
}

// The tags to insert at the offset to split the element there, or undefined if it can't
// be split. Other attributes aren't repeated: an xml:id, for one, must be unique.
export function splitTags(text: string, offset: number): string | undefined {
  const elements = parseElements(text);
  const el = findEnclosing(elements, offset);
  // Only split in the content, not in a tag, and never a self closing element.
  if (!el || el.selfClosing) return;
  if (offset < el.openEnd || offset > el.closeStart) return;
  const tags = `</${el.name}><${el.name}${el.xmlns}>`;
  // Try it: a split adds exactly one element. It doesn't in the root, or inside a
  // comment, CDATA section, processing instruction or entity reference.
  const result = text.slice(0, offset) + tags + text.slice(offset);
  return parseElements(result).length === elements.length + 1
    ? tags
    : undefined;
}

// The innermost element whose full range strictly contains [start, end].
export function findParent(
  elements: ElementRange[],
  start: number,
  end: number,
): ElementRange | undefined {
  return elements.find(
    (e) =>
      e.openStart <= start &&
      end <= e.closeEnd &&
      (e.openStart < start || end < e.closeEnd),
  );
}
