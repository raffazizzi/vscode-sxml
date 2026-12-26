import { XINCLUDE_LOCAL, XINCLUDE_NS } from "../constants";
import { normalizeSchemaUrl, readText } from "../utils/resources";
import { SaxesParser } from "@salve-iterum/saxes";
import { window, workspace } from "vscode";

import type { SourceSegment } from "../types";
import type { SaxesAttributeNS, SaxesTag } from "@salve-iterum/saxes";

const isInclude = (node: SaxesTag) => node.uri === XINCLUDE_NS && node.local === XINCLUDE_LOCAL;

// Relative hrefs are resolved against baseUri, the location of xmlSource.
// If segments is given, it is filled with the parts of xmlSource that were kept, in order.
export async function resolveXIncludes(xmlSource: string, baseUri?: string, depth = 0, segments: SourceSegment[] = []): Promise<string> {
  const config = workspace.getConfiguration("sxml");
  const depthLimit = config.get("xincludeDepth") as number || 50;
  const enabled = config.get("xincludeSupport") !== false;
  const parser = new SaxesParser({ xmlns: true, position: true });
  const outputParts: (string | Promise<string>)[] = [];

  // Which outputParts are copied from xmlSource, and from what offset.
  const copied = new Map<number, number>();
  let lastPos = 0;

  // The xi:include being read, and how many are open: its xi:fallback may contain others,
  // which are replaced along with it.
  let include = { href: undefined as string | undefined, start: 0, line: 0, column: 0 };
  let openIncludes = 0;

  parser.on("opentag", (node: SaxesTag) => {
    if (!isInclude(node)) return;
    if (depth >= depthLimit) {
      // Too deep, just skip the include and continue.
      window.showInformationMessage("Maximum XInclude depth reached, skipping further includes.");
      return;
    }
    if (++openIncludes > 1) return;
    include = {
      href: (node.attributes.href as SaxesAttributeNS | undefined)?.value,
      // The parser is just past the ">" of the tag, and "<" can't appear inside it.
      start: xmlSource.lastIndexOf("<", parser.position - 1),
      line: parser.line,
      column: parser.column
    };
  });

  // Also called for self-closing tags.
  parser.on("closetag", (node: SaxesTag) => {
    if (!isInclude(node) || openIncludes === 0 || --openIncludes > 0) return;

    copied.set(outputParts.length, lastPos);
    outputParts.push(xmlSource.substring(lastPos, include.start));
    lastPos = parser.position;

    // Wrap what replaces the include in processing instructions, for validate.ts to map errors back.
    // Lines are only needed for the top-level document.
    const { href, line, column } = include;
    const endLine = parser.line;
    const wrap = (content: string, uri = "") => depth > 0
      ? `<?xml-xi-nested-enter uri="${uri}"?>${content}<?xml-xi-nested-leave?>`
      : `<?xml-xi-map-enter uri="${uri}" parent-line="${line}" parent-col="${column}" parent-end-line="${endLine}"?>${content}<?xml-xi-map-leave?>`;

    if (!enabled || href === undefined) {
      outputParts.push(wrap(""));
      return;
    }
    const url = normalizeSchemaUrl(href, baseUri);
    if (!url) {
      outputParts.push(wrap("<?xml-xi-error?>", encodeURI(href)));
      return;
    }
    outputParts.push(readText(url)
      .then((doc) => resolveXIncludes(doc.replace(/^\s*<\?xml.*?\?>\s*/, ""), url, depth + 1))
      .catch(() => "<?xml-xi-error?>")
      .then((content) => wrap(content, url)));
  });

  try {
    // Run the parser over the source XML.
    parser.write(xmlSource).close();
  } catch (err) {
    // if it is deeper, stop including.
    // if the document with xi:includes is not well-formed, we cannot resolve includes.
    if (depth > 0 || outputParts.length === 0) {
      return xmlSource;
    }
  }

  // Append any remaining text after the last xi:include.
  copied.set(outputParts.length, lastPos);
  outputParts.push(xmlSource.substring(lastPos));

  // Wait for all file I/O and recursive calls to complete, then join the parts.
  const resolvedParts = await Promise.all(outputParts);
  let length = 0;
  resolvedParts.forEach((part, i) => {
    const from = copied.get(i);
    if (from !== undefined) segments.push({ from, to: length, length: part.length });
    length += part.length;
  });
  return resolvedParts.join("");
}
