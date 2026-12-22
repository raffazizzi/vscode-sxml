import * as path from "path";
import * as url from "url";
import { Uri, window, workspace } from "vscode";
import { NodePath, XPathStep } from "./types";

export function normalizeSchemaUrl(schemaURL: string, baseUri?: string): string {
  try {
    new URL(schemaURL);
    return schemaURL;
  } catch (error) {
    const schemaPath = path.parse(schemaURL);
    // Determine if local path.
    if (schemaPath.root !== "") {
      return url.pathToFileURL(schemaURL).toString();
    } else {
      // NOT a full URL, treat as relative path
      const basePath = baseUri
        ? path.dirname(url.fileURLToPath(baseUri))
        : window.activeTextEditor?.document.uri.fsPath.split(/[\\/]/).slice(0, -1).join("/");
      return url.pathToFileURL(path.join(basePath ?? ".", schemaURL)).toString();
    }
  }
}

/** Reads a text file from the web, or through VS Code (which includes unsaved edits). */
export async function readText(uri: string): Promise<string> {
  if (/^https?:/.test(uri)) {
    const response = await fetch(uri);
    if (!response.ok) throw new Error(`Failed to fetch ${uri}: ${response.statusText}`);
    return response.text();
  }
  return (await workspace.openTextDocument(Uri.parse(uri))).getText();
}

export function truncate(str: string, n: number){
  return (str.length > n) ? str.substring(0, n-1) + "…" : str;
}

export function parseXPath(xpath: string): XPathStep[] {
  const steps: XPathStep[] = [];
  // "/" on its own is the document node, e.g. from a Schematron rule with context="/". It has no steps.
  if (xpath === "/") return steps;
  let pos = 0;
  while (pos < xpath.length) {
    if (xpath[pos] !== '/') {
      throw new Error(`Expected '/' at position ${pos}: ${xpath.slice(pos, pos + 20)}`);
    }
    pos++; // skip '/'
    // Check for @
    const isAttribute = xpath[pos] === '@';
    if (isAttribute) pos++;
    if (xpath.slice(pos, pos + 2) !== 'Q{') {
      throw new Error(`Expected 'Q{' at position ${pos}: ${xpath.slice(pos, pos + 20)}`);
    }
    pos += 2;
    const nsEnd = xpath.indexOf('}', pos);
    if (nsEnd === -1) {
      throw new Error(`Unterminated namespace at position ${pos}`);
    }
    const namespace = xpath.slice(pos, nsEnd);
    pos = nsEnd + 1;
    // Read local name
    const nameMatch = xpath.slice(pos).match(/^([^\[/@]+)/);
    if (!nameMatch) {
      throw new Error(`Missing local name at position ${pos}`);
    }
    const local = nameMatch[1];
    pos += local.length;
    // Optional index (for elements)
    let index: number | undefined = undefined;
    if (xpath[pos] === '[') {
      const idxEnd = xpath.indexOf(']', pos);
      if (idxEnd === -1) {
        throw new Error(`Unterminated index at position ${pos}`);
      }
      index = parseInt(xpath.slice(pos + 1, idxEnd), 10);
      pos = idxEnd + 1;
    }
    steps.push({
      name: { namespace, local },
      isAttribute,
      index: isAttribute ? undefined : index ?? 1,
    });
  }
  return steps;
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

export function makeStatusMsg(msg: string, icon: string, sch = false, tail?: string) {
  const _tail = tail ? ` ${tail}` : "";
  const fullMsg = `${msg}${_tail}`;
  return sch
    ? `$(gear~spin) ${fullMsg}; checking Schematron.`
    : `$(${icon}) ${fullMsg}.`
}

/**
 * Scans the full XML document text and returns every xml:id value found.
 * Supports both double-quoted and single-quoted attribute values.
 * Used to provide IDREF completion suggestions (TEI convention: resp="#someId").
 */
export function collectXmlIds(documentText: string): string[] {
  const ids: string[] = [];
  const idPattern = /xml:id\s*=\s*(?:"([^"]+)"|'([^']+)')/g;
  let match: RegExpExecArray | null;
  while ((match = idPattern.exec(documentText)) !== null) {
    const id = match[1] ?? match[2];
    if (id && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}
