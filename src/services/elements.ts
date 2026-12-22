import { SaxesParser } from "@salve-iterum/saxes";

export interface ElementRange {
  name: string;
  openStart: number; // offset of "<" in the start tag
  openEnd: number; // offset just after ">" in the start tag
  closeStart: number; // offset of "<" in the end tag
  closeEnd: number; // offset just after ">" in the end tag
  selfClosing: boolean;
}

// Elements in the text, innermost first. If the text is not well formed, returns only
// those that closed before the first error: after it, tags can't be paired reliably.
export function parseElements(text: string): ElementRange[] {
  const parser = new SaxesParser({ position: true });
  const stack: { name: string; openStart: number; openEnd: number }[] = [];
  const elements: ElementRange[] = [];

  parser.on("opentag", (tag) => {
    const openEnd = parser.position;
    // "<" cannot appear inside a start tag, so the last one before ">" starts it.
    const openStart = text.lastIndexOf("<", openEnd - 1);
    stack.push({ name: tag.name, openStart, openEnd });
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
