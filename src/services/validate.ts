import { ERR_SCHEMA, ERR_VALID, ERR_WELLFORM, NO_ERR } from "../constants";
import { SaxesParser } from "@salve-iterum/saxes";
import { Diagnostic, Range, workspace } from "vscode";

import type { XMLDocumentManager } from "../core/XMLDocumentManager";
import type { ValidationResult, TagInfo, XIncludeLocation } from "../types";
import type { DefaultNameResolver, Grammar } from "salve-annos";
import type { Base } from "salve-annos/lib/salve/name_patterns";
import type { SaxesAttributeNS, SaxesError, SaxesTag } from "@salve-iterum/saxes";

// Some code in this file is derived from:
// https://github.com/mangalam-research/salve/blob/0fd149e44bc422952d3b095bfa2cdd8bf76dd15c/lib/salve/parse.ts
// Mozilla Public License 2.0

export async function validateDocument(manager: XMLDocumentManager, signal: AbortSignal): Promise<ValidationResult | void> {
  if (signal.aborted) return;

  const grammar = manager.getGrammar();
  const docUri = manager.uri;
  const xmlSource = await manager.documentText;
  const parser = manager.parser;
  const nameResolver = manager.nameResolver;

  if (parser && nameResolver && docUri) {
    const result = validateXml(docUri.toString(), xmlSource, grammar, nameResolver, parser, signal);
    // Without its schema, the document was only checked for well-formedness.
    if (result?.errorType === NO_ERR && manager.schemaFailed) result.errorType = ERR_SCHEMA;
    return result;
  }
}

function validateXml(
  docUri: string,
  xmlSource: string,
  grammar: Grammar | undefined,
  nameResolver: DefaultNameResolver,
  parser: SaxesParser,
  signal: AbortSignal
): ValidationResult | void {

  if (signal.aborted) return;

  // Add an abort listener
  signal.addEventListener('abort', () => {
    try {
      parser.close();
    } catch {
      // Parser may throw if aborted before any content was written
    }
  });

  let error = NO_ERR;
  let errorCount = 0;
  const diagnostics: Diagnostic[] = [];
  const walker = grammar?.newWalker(nameResolver);
  const includeLocationStack: XIncludeLocation[] = [];
  const nestedIncludeStack: string[] = [];
  // This variable tracks the total number of lines added by includes,
  // minus the lines taken up by the <xi:include> tags themselves.
  let lineAdjustment = 0;

  function reportError(_lineNumber: number, _errorColumn: number, _startColumn: number, msg: string, precise = false) {
    const currentInclude = includeLocationStack.length > 0 ? includeLocationStack[includeLocationStack.length - 1] : null;
    let lineNumber = _lineNumber;
    let message = msg;
    let errorColumn = _errorColumn;
    let startColumn = _startColumn;

    if (currentInclude) {
      // Error is inside an included file. Point to the include tag in the parent document.
      lineNumber = currentInclude.line - 1; // Saxes line is 1-based.
      startColumn = 0;

      // Update error message
      let xiURI = currentInclude.uri;
      if (nestedIncludeStack.length > 0) {
        xiURI = nestedIncludeStack[nestedIncludeStack.length - 1];
      }
      const uriToShow = xiURI.split(/[?#]/)[0].split("/").pop() || xiURI;
      message = `${uriToShow}: ${msg}`;
      const document = workspace.textDocuments.find(doc => doc.uri.toString() === docUri);
      if (document) {
        const lineText = document.lineAt(lineNumber).text;
        // Try to find the whole <xi:include ... /> tag to highlight it.
        const tagMatch = lineText.match(/<xi:include\s+[^>]*>/);
        if (tagMatch && tagMatch.index !== undefined) {
            startColumn = tagMatch.index;
            errorColumn = startColumn + tagMatch[0].length;
        } else {
          // Fallback to the column from the parser if regex fails.
          startColumn = currentInclude.column > 0 ? currentInclude.column - 1 : 0;
          errorColumn = startColumn + 1;
        }
      }
    } else {
      // Error is in the main file. Adjust line number based on previous includes.
      lineNumber -= lineAdjustment;
      const document = workspace.textDocuments.find(doc => doc.uri.toString() === docUri.toString());
      if (document && !precise) {
        const lineText = document.lineAt(lineNumber).text;
        let errorCol0 = errorColumn - 1; // Convert to 0-based
        errorCol0 = Math.min(errorCol0, lineText.length - 1); // Ensure within bounds
        // Find the start of the tag by searching for "<" before the error column
        for (let i = errorCol0; i >= 0; i--) {
          if (lineText[i] === "<") {
              startColumn = i;
              break;
          }
        }
      }
    }
    return {
      lineNumber, message, errorColumn, startColumn
    }
  }

  function fireEvent(name: string, args: string[], tagInfo?: TagInfo): void {
    const ret = walker?.fireEvent(name, args);
    if (ret instanceof Array) {
      error = ERR_VALID;
      errorCount += ret.length;

      for (const err of ret) {
        let lineNumber = parser.line - 1; // Convert to 0-based line
        let errorColumn = parser.columnIndex;
        let startColumn = 0;
        let message = err.msg;

        // When the error is expressed on endTag, it should still be reported on the startTag.
        if (name === "endTag" && tagInfo) {
          lineNumber = (tagInfo.line || 1) - 1; // Convert to 0-based line
          errorColumn = (tagInfo.column || 0)
        }

        ({lineNumber, errorColumn, startColumn, message} = reportError(lineNumber, errorColumn, startColumn, message));

        // Create range from the start of the tag to the error column
        let range = new Range(lineNumber, startColumn, lineNumber, errorColumn);

        const names = err.getNames();
        const namesMsg = names.map((n: Base) => {
            const name = n.toJSON();
            let ns = name.ns ? `(${name.ns})` : "";
            return `"${name.name}" ${ns}`;
        }).join(" ");

        diagnostics.push(new Diagnostic(range, `${message} — ${namesMsg}`));
      }
    }
  }

  const tagStack: TagInfo[] = [];
  let textBuf = "";

  function flushTextBuf(): void {
    if (textBuf !== "") {
      fireEvent("text", [textBuf]);
      textBuf = "";
    }
  }

  try {
    parser.on("processinginstruction", (pi) => {
      const getAttr = (name: string) => (pi.body.match(new RegExp(`${name}="([^"]*)"`)) || [])[1];
      if (pi.target === "xml-xi-map-enter") {
        includeLocationStack.push({
          uri: getAttr("uri"),
          line: parseInt(getAttr("parent-line"), 10),
          column: parseInt(getAttr("parent-col"), 10),
          endLine: parseInt(getAttr("parent-end-line"), 10)
        });
      } else if (pi.target === "xml-xi-map-leave") {
        const justLeft = includeLocationStack.pop();
        if (justLeft) {
          // The adjustment is the number of lines in the resolved document up to this point,
          // minus the original line number where the include ends. This gives the net lines added.
          lineAdjustment = parser.line - justLeft.endLine;
        }
      } else if (pi.target === "xml-xi-error") {
        error = ERR_VALID;
        errorCount++;
        const { lineNumber, startColumn, errorColumn, message } = reportError(parser.line - 1, parser.columnIndex, 0, "Could not resolve XInclude");
        diagnostics.push(new Diagnostic(new Range(lineNumber, startColumn, lineNumber, errorColumn), message));
      } else if (pi.target === "xml-xi-nested-enter") {
        nestedIncludeStack.push(getAttr("uri"));
      } else if (pi.target === "xml-xi-nested-leave") {
        nestedIncludeStack.pop();
      }
    });

    parser.on("opentag", (node: SaxesTag) => {
      flushTextBuf();
      const names = Object.keys(node.attributes);
      const nsDefinitions = [];
      const attributeEvents = [];
      names.sort();
      for (const name of names) {
        const attr = node.attributes[name] as SaxesAttributeNS;
        if (name === "xmlns") { // xmlns="..."
          nsDefinitions.push(["", attr.value]);
        }
        else if (attr.prefix === "xmlns") { // xmlns:...=...
          nsDefinitions.push([attr.local, attr.value]);
        }
        else {
          attributeEvents.push(["attributeName", attr.uri, attr.local],
                                ["attributeValue", attr.value]);
        }
      }
      if (nsDefinitions.length !== 0) {
        nameResolver.enterContext();
        for (const definition of nsDefinitions) {
          nameResolver.definePrefix(definition[0], definition[1]);
        }
      }
      fireEvent("enterStartTag", [node.uri || "", node.local || ""]);
      for (const event of attributeEvents) {
        fireEvent(event[0], event.slice(1));
      }
      fireEvent("leaveStartTag", []);
      tagStack.push({
        uri: node.uri || "",
        local: node.local || "",
        name: node.name,
        hasContext: nsDefinitions.length !== 0,
        line: parser.line,
        column: parser.columnIndex
      });
    });

    parser.on("text", (text: string) => {
      textBuf += text;
    });

    parser.on("closetag", () => {
      flushTextBuf();
      const tagInfo = tagStack.pop();
      if (tagInfo === undefined) {
        errorCount++;
        throw new Error("stack underflow");
      }
      fireEvent("endTag", [tagInfo.uri, tagInfo.local], tagInfo);
      if (tagInfo.hasContext) {
        nameResolver.leaveContext();
      }
    });

    // Matches comments, PIs and parameter entities too, so that anything that
    // looks like a declaration inside them is skipped.
    const entityRe = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!ENTITY\s+(%\s+)?(\S+)\s+(["'])([\s\S]*?)\3\s*>/g;

    parser.on("doctype", (doctype: string) => {
      // saxes doesn't read the DTD, so collect internal general entities here.
      // Everything else in the DOCTYPE is legal XML that we don't use: ignore it.
      for (const [, parameter, name, , value] of doctype.matchAll(entityRe)) {
        // Per the XML spec, the first declaration of an entity is binding.
        if (name && !parameter && parser.ENTITIES[name] === undefined) {
          parser.ENTITIES[name] = value;
        }
      }
    });

    parser.on("end", () => {
      // The schema still expects something, usually because the root element was wrong.
      // That was already reported and counted, so this only makes sure that it isn't missed.
      if (walker && walker.end() !== false && error === NO_ERR) {
        error = ERR_VALID;
        errorCount++;
      }
    });

    parser.write(xmlSource).close();
  } catch(err) {
    // check if the validation has been aborted before reporting.
    if (signal.aborted) return;

    errorCount++;
    const e = err as SaxesError;
    let { message } = e;
    error = ERR_WELLFORM;
    // saxes errors carry their position (UTF-16 columns, like VS Code); errors
    // thrown by our own handlers don't, so fall back to the parser's.
    let lineNumber = (e.line ?? parser.line) - 1; // Convert to 0-based line
    let errorColumn = e.columnIndex ?? parser.columnIndex;
    // saxes reports entity errors just after the "&" that starts the reference,
    // not where it noticed the problem (possibly many lines later).
    const atAmp = e.code === "entity";
    let startColumn = atAmp ? errorColumn - 1 : 0;
    ({lineNumber, errorColumn, startColumn, message} = reportError(lineNumber, errorColumn, startColumn, message, atAmp));
    let range = new Range(lineNumber, startColumn, lineNumber, errorColumn);
    diagnostics.push(new Diagnostic(range, message));
  }

  return {
    errorType: error,
    errorCount,
    diagnostics
  };
}
