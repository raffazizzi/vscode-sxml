import { ERR_SCH } from "../constants";
import { SaxesParser } from "@salve-iterum/saxes";
import { Diagnostic, Uri, window } from "vscode";

import type { XMLDocumentManager } from "../core/XMLDocumentManager";
import type { ValidationResult, NodePath } from "../types";
import type { SaxesAttributeNS, SaxesTag } from "@salve-iterum/saxes";
import type { SchematronJob, SchematronResult } from "../workers/schematronWorker";
import { matchPath, parseXPath } from "../utils/xpath";

// eslint-disable-next-line @typescript-eslint/naming-convention
declare const __non_webpack_require__: NodeRequire;

let extensionUri: Uri;
let webWorkerUrl: string | undefined;

export function initSchematronWorker(uri: Uri) {
  extensionUri = uri;
}

// Extension files are served from another origin than the extension host, and web workers
// must be same-origin, so load the bundle once and start workers from a blob URL.
async function getWebWorkerUrl(): Promise<string> {
  if (!webWorkerUrl) {
    const scriptUri = Uri.joinPath(extensionUri, "dist", "web", "schematronWorker.js");
    const response = await fetch(scriptUri.toString(true));
    if (!response.ok) throw new Error(`Failed to fetch ${scriptUri}: ${response.statusText}`);
    webWorkerUrl = URL.createObjectURL(await response.blob());
  }
  return webWorkerUrl;
}

// Runs Schematron in a worker: worker_threads on desktop, a Web Worker in the browser.
async function runSchematron(job: SchematronJob, signal: AbortSignal): Promise<SchematronResult> {
  const isNode = typeof process !== "undefined" && Boolean(process.versions?.node);
  const url = isNode ? "" : await getWebWorkerUrl();
  if (signal.aborted) return {};

  return new Promise((resolve, reject) => {
    let worker: { terminate: () => unknown };
    if (isNode) {
      const { Worker: NodeWorker } = __non_webpack_require__("worker_threads") as typeof import("worker_threads");
      const nodeWorker = new NodeWorker(
        Uri.joinPath(extensionUri, "dist", "schematronWorker.js").fsPath,
        { workerData: job }
      );
      nodeWorker.on("message", resolve);
      nodeWorker.on("error", reject);
      worker = nodeWorker;
    } else {
      const webWorker = new Worker(url);
      webWorker.onmessage = (e) => {
        webWorker.terminate();
        resolve(e.data);
      };
      webWorker.onerror = (e) => {
        e.preventDefault();
        webWorker.terminate();
        reject(new Error(e.message));
      };
      webWorker.postMessage(job);
      worker = webWorker;
    }

    signal.addEventListener("abort", () => {
      worker.terminate();
      resolve({});
    });
  });
}

export async function validateWithSchematron(manager: XMLDocumentManager, signal: AbortSignal): Promise<ValidationResult | void> {
  if (signal.aborted) return;

  const sch = manager.getSchematron();

  if (!sch.rawText) return;

  const xmlSource = await manager.documentText;

  let result: SchematronResult;
  try {
    result = await runSchematron({
      xmlSource,
      schematronSource: sch.rawText,
      embedded: sch.embedded ?? false
    }, signal);
  } catch (err) {
    // The worker could not be loaded or crashed. The next validation tries again.
    result = { error: String(err) };
  }

  if (signal.aborted) return;

  if (result.error) {
    // only report to user if error is not because of xml parsing (well-formedness)
    if (result.errorName !== "XError") {
      console.error('Schematron validation failed:', result.error);
      window.showInformationMessage("Schematron validation failed.");
    }
    return;
  }

  const errors = result.errors;
  const diagnostics: Diagnostic[] = [];
  const errorCount = errors ? errors.length : 0;

  try {
    if (errors?.length) {
      const lineStarts = [0];
      for (const eol of xmlSource.matchAll(/\r\n?|\n/g)) lineStarts.push(eol.index! + eol[0].length);
      for (const err of errors) {
        if (signal.aborted) return;
        const errLoc = await locateSchErrInXML(xmlSource, err.location);
        if (errLoc) {
          const [startLine, startColumn, endLine, endColumn] = errLoc;
          // xmlSource has XIncludes resolved, so its lines are not the document's.
          const errorRange = manager.toDocumentRange(
            lineStarts[startLine] + startColumn,
            lineStarts[endLine] + endColumn
          );
          if (errorRange) diagnostics.push(new Diagnostic(errorRange, err.text));
        }
      }
    }
  } catch (error) {
    console.error('Could not map Schematron results to the document:', error);
    return;
  }

  return {
    errorType: ERR_SCH,
    errorCount,
    diagnostics
  };
}

export async function locateSchErrInXML(xml: string, xpath: string): Promise<[number, number, number, number] | null> {
  // gives the xpath expression, finds the line number using saxes parser
  const steps = parseXPath(xpath);
  const parser = new SaxesParser({ xmlns: true, position: true });

  const pathStack: NodePath[] = [];
  const siblingCountStack: Record<string, number>[] = [];

  let currentTagName: string | null = null;
  let tagStartPos: { line: number; column: number } | null = null;
  // Attributes of the element being opened, by name as written; reset at each start tag.
  let attributePositions: {
    [key: string]: { startLine: number; startCol: number; endLine: number; endCol: number };
  } = {};

  return new Promise((resolve, reject) => {
    let found = false;

    parser.on("opentagstart", (tag) => {
      currentTagName = null;
      attributePositions = {};
      // parser.columnIndex (UTF-16, like VS Code) is just past the character
      // that ends the name, so this lands on the first character of the name.
      tagStartPos = { line: parser.line - 1, column: parser.columnIndex - tag.name.length - 1};
      siblingCountStack.push({});
    });

    parser.on("attribute", (attr) => {
      if (!attr.prefix && attr.local === "xmlns") return;
      const name =
        attr.prefix !== undefined && attr.prefix !== "" ? `${attr.prefix}:${attr.local}` : attr.local;
      // Measure the attribute in the source: attr.value has entities expanded
      // and whitespace normalized, and there may be spaces around "=".
      const end = parser.position; // just past the closing quote
      let i = xml.lastIndexOf(xml[end - 1], end - 2) - 1; // before the opening quote
      while (/[\s=]/.test(xml[i])) i--;
      const start = i + 1 - name.length;
      const lines = xml.slice(start, end).split(/\r\n?|\n/);
      const endLine = parser.line - 1;
      const endCol = parser.columnIndex;
      const startCol = lines.length === 1
        ? endCol - (end - start)
        : start - (Math.max(xml.lastIndexOf("\n", start - 1), xml.lastIndexOf("\r", start - 1)) + 1);

      attributePositions[name] = { startLine: endLine - (lines.length - 1), startCol, endLine, endCol };
    });

    parser.on("opentag", (tag: SaxesTag) => {
      if (found) return;

      const ns = tag.uri ?? "";
      const local = tag.local;
      currentTagName = tag.name;

      const parentSiblings = siblingCountStack[siblingCountStack.length - 2];
      const key = `${ns || ""}|${local}`;
      if (parentSiblings) {
        parentSiblings[key] = (parentSiblings[key] ?? 0) + 1;
      }

      const index = parentSiblings?.[key] ?? 1;
      pathStack.push({ ns, local: local || "", index });

      if (steps.length === 0) {
        // Document-node location ("/"): anchor on the root element
        if (tagStartPos && currentTagName) {
          found = true;
          const startLine = tagStartPos.line;
          const startCol = tagStartPos.column;
          resolve([startLine, startCol, startLine, startCol + currentTagName.length]);
        }
        return;
      }

      const lastStep = steps[steps.length - 1];

      if (
        pathStack.length === steps.length &&
        !lastStep.isAttribute &&
        matchPath(pathStack, steps)
      ) {
        found = true;
        if (tagStartPos && currentTagName) {
          const startLine = tagStartPos.line;
          const startCol = tagStartPos.column;
          const endLine = tagStartPos.line;
          const endCol = tagStartPos.column + currentTagName.length;
          resolve([startLine, startCol, endLine, endCol]);
        } else {
          resolve(null); // fallback
        }
      }

      // Handle attribute path
      if (
        lastStep?.isAttribute &&
        pathStack.length === steps.length - 1 &&
        matchPath(pathStack, steps.slice(0, -1))
      ) {
        // Namespaces are only resolved once the start tag is complete.
        const attr = Object.values(tag.attributes as Record<string, SaxesAttributeNS>)
          .find(a => (a.uri ?? "") === lastStep.name.namespace && a.local === lastStep.name.local);
        const pos = attr && attributePositions[attr.name];
        if (pos) {
          found = true;
          resolve([pos.startLine, pos.startCol, pos.endLine, pos.endCol]);
        }
      }
    });

    parser.on("closetag", () => {
      pathStack.pop();
      siblingCountStack.pop();
    });

    parser.on("error", reject);

    parser.on("end", () => {
      if (!found) resolve(null);
    });

    parser.write(xml).close();
  });
}
