import type { NodePath, XPathStep } from "../types";

// One step, such as /Q{http://www.tei-c.org/ns/1.0}p[2] or /@Q{}n.
const STEP = /\/(@?)Q\{([^}]*)\}([^\[\/@]+)(?:\[(\d+)\])?/gy;
// Schematron rules can also be about these. They have no name, so their errors are placed on the element around them.
const UNNAMED_NODE = /\/(?:text\(\)|comment\(\)|processing-instruction\(.*\))(?:\[\d+\])?$/;

/** The steps of a path to an element or attribute. The document node ("/") has none. */
export function parseXPath(xpath: string): XPathStep[] {
  if (xpath === "/") return [];
  const path = xpath.replace(UNNAMED_NODE, "");
  const matches = [...path.matchAll(STEP)];
  const parsed = matches.reduce((length, [step]) => length + step.length, 0);
  if (parsed < path.length) throw new Error(`Unexpected XPath at position ${parsed}: ${xpath}`);
  return matches.map(([, at, namespace, local, index]) => ({
    name: { namespace, local },
    isAttribute: at === "@",
    index: at ? undefined : Number(index ?? 1),
  }));
}

export function matchPath(path: NodePath[], steps: XPathStep[]): boolean {
  if (path.length !== steps.length) return false;
  return path.every((p, i) => {
    const s = steps[i];
    return (
      p.ns === s.name.namespace &&
      p.local === s.name.local &&
      (!s.index || p.index === s.index)
    );
  });
}
