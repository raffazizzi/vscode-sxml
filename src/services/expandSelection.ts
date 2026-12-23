import { Range, SelectionRange } from "vscode";
import type { Position, SelectionRangeProvider, TextDocument } from "vscode";
import { parseElements } from "../utils/elements";
import type { ElementRange } from "../utils/elements";

export default class ElementSelectionRangeProvider implements SelectionRangeProvider {
  private cache = new Map<
    string,
    { version: number; elements: ElementRange[] }
  >();

  // Parse once per document version, not once per keypress.
  private elementsFor(document: TextDocument): ElementRange[] {
    const key = document.uri.toString();
    const hit = this.cache.get(key);
    if (hit && hit.version === document.version) return hit.elements;
    const elements = parseElements(document.getText());
    this.cache.set(key, { version: document.version, elements });
    return elements;
  }

  clear(document: TextDocument) {
    this.cache.delete(document.uri.toString());
  }

  provideSelectionRanges(
    document: TextDocument,
    positions: Position[],
  ): SelectionRange[] {
    const elements = this.elementsFor(document);
    return positions.map((position) => {
      const offset = document.offsetAt(position);
      // Elements around the cursor, innermost first. The end is exclusive: between two
      // siblings both would match, and neither can be the other's parent.
      const chain = elements.filter(
        (e) => e.openStart <= offset && offset < e.closeEnd,
      );
      // Build from the outermost element inward, so each parent is the next level up.
      let range: SelectionRange | undefined;
      for (let i = chain.length - 1; i >= 0; i--) {
        const e = chain[i]!;
        range = new SelectionRange(
          new Range(
            document.positionAt(e.openStart),
            document.positionAt(e.closeEnd),
          ),
          range,
        );
      }
      return range ?? new SelectionRange(new Range(position, position));
    });
  }
}
