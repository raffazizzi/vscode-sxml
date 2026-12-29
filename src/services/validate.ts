import { ERR_SCHEMA, ERR_VALID, ERR_WELLFORM, NO_ERR } from "../constants";
import { SaxesParser } from "@salve-iterum/saxes";
import { Diagnostic } from "vscode";

import type { XMLDocumentManager } from "../core/XMLDocumentManager";
import type { ValidationResult, TagInfo } from "../types";
import type { DefaultNameResolver, Grammar } from "salve-annos";
import type { Base } from "salve-annos/lib/salve/name_patterns";
import type { SaxesAttributeNS, SaxesError, SaxesTag } from "@salve-iterum/saxes";

// Some code in this file is derived from:
// https://github.com/mangalam-research/salve/blob/0fd149e44bc422952d3b095bfa2cdd8bf76dd15c/lib/salve/parse.ts
// Mozilla Public License 2.0

export async function validateDocument(manager: XMLDocumentManager, signal: AbortSignal): Promise<ValidationResult | void> {
  if (signal.aborted) return;

  const grammar = manager.getGrammar();
  const xmlSource = await manager.documentText;
  const parser = manager.parser;
  const nameResolver = manager.nameResolver;

  if (parser && nameResolver) {
    const result = validateXml(manager, xmlSource, grammar, nameResolver, parser, signal);
    // Without its schema, the document was only checked for well-formedness.
    if (result?.errorType === NO_ERR && manager.schemaFailed) result.errorType = ERR_SCHEMA;
    return result;
  }
}

function validateXml(
  manager: XMLDocumentManager,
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
  // URIs of the included files being read, the innermost last.
  const includes: string[] = [];

  // Offsets are in xmlSource. By default, an error starts at the last tag before its end, or at the start of the line.
  function report(message: string, end: number, start?: number) {
    const before = (char: string) => xmlSource.lastIndexOf(char, end - 1);
    start ??= Math.max(before("<"), before("\n") + 1, before("\r") + 1);
    const uri = includes[includes.length - 1];
    const file = uri && (uri.split(/[?#]/)[0].split("/").pop() || uri);
    const range = manager.toDocumentRange(start, end);
    if (range) diagnostics.push(new Diagnostic(range, file ? `${file}: ${message}` : message));
  }

  function fireEvent(name: string, args: string[], tagInfo?: TagInfo): void {
    const ret = walker?.fireEvent(name, args);
    if (ret instanceof Array) {
      error = ERR_VALID;
      errorCount += ret.length;

      for (const err of ret) {
        const names = err.getNames();
        const namesMsg = names.map((n: Base) => {
            const name = n.toJSON();
            let ns = name.ns ? `(${name.ns})` : "";
            return `"${name.name}" ${ns}`;
        }).join(" ");

        // When the error is expressed on endTag, it should still be reported on the startTag.
        report(`${err.msg} — ${namesMsg}`, tagInfo?.end ?? parser.position);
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
      if (pi.target === "xml-xi-enter") {
        includes.push(pi.body.match(/uri="([^"]*)"/)?.[1] ?? "");
      } else if (pi.target === "xml-xi-leave") {
        includes.pop();
      } else if (pi.target === "xml-xi-error") {
        error = ERR_VALID;
        errorCount++;
        report("Could not resolve XInclude", parser.position);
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
        end: parser.position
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
    error = ERR_WELLFORM;
    // saxes errors carry their position; errors thrown by our own handlers don't, so fall back to the parser's.
    const end = e.position ?? parser.position;
    // saxes reports entity errors just after the "&" that starts the reference,
    // not where it noticed the problem (possibly many lines later).
    report(e.message, end, e.code === "entity" ? end - 1 : undefined);
  }

  return {
    errorType: error,
    errorCount,
    diagnostics
  };
}
