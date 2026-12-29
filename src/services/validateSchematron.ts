import { ERR_SCH } from "../constants";
import { SaxesParser } from "@salve-iterum/saxes";
import { Diagnostic, Uri, window } from "vscode";

import type { XMLDocumentManager } from "../core/XMLDocumentManager";
import type { ValidationResult, NodePath } from "../types";
import type { SaxesTagNS } from "@salve-iterum/saxes";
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

  const errors = result.errors ?? [];
  const diagnostics: Diagnostic[] = [];

  try {
    for (const err of errors) {
      // xmlSource has XIncludes resolved, so its offsets are not the document's.
      const location = locateSchErrInXML(xmlSource, err.location);
      const range = location && manager.toDocumentRange(...location);
      if (range) diagnostics.push(new Diagnostic(range, err.text));
    }
  } catch (error) {
    console.error('Could not map Schematron results to the document:', error);
    return;
  }

  return {
    errorType: ERR_SCH,
    errorCount: errors.length,
    diagnostics
  };
}

/** Offsets in xml of what the XPath points to: an element's name in its start tag, or a whole attribute. */
export function locateSchErrInXML(xml: string, xpath: string): [number, number] | undefined {
  const steps = parseXPath(xpath);
  const attributeStep = steps[steps.length - 1]?.isAttribute ? steps.pop() : undefined;
  const parser = new SaxesParser({ xmlns: true, position: true });

  const path: NodePath[] = [];
  const siblingCounts: Record<string, number>[] = [{}];
  // Attributes of the element being opened, by name as written.
  let attributes: Record<string, [number, number]> = {};
  let found: [number, number] | undefined;

  parser.on("opentagstart", () => {
    attributes = {};
  });

  parser.on("attribute", ({ name }) => {
    // Measure the attribute in the source: its value has entities expanded
    // and whitespace normalized, and there may be spaces around "=".
    const end = parser.position; // just past the closing quote
    let i = xml.lastIndexOf(xml[end - 1], end - 2) - 1; // before the opening quote
    while (/[\s=]/.test(xml[i])) i--;
    attributes[name] = [i + 1 - name.length, end];
  });

  parser.on("opentag", (tag: SaxesTagNS) => {
    if (found) return;

    const { uri: ns, local } = tag;
    const counts = siblingCounts[siblingCounts.length - 1];
    const key = `${ns}|${local}`;
    counts[key] = (counts[key] ?? 0) + 1;
    path.push({ ns, local, index: counts[key] });
    siblingCounts.push({});

    // The document node ("/") has no steps: use the root element.
    if (steps.length > 0 && !matchPath(path, steps)) return;

    if (attributeStep) {
      // Namespaces are only resolved once the start tag is complete.
      const { namespace, local } = attributeStep.name;
      const attr = Object.values(tag.attributes)
        .find(a => a.uri === namespace && a.local === local);
      found = attr && attributes[attr.name];
    } else {
      const start = xml.lastIndexOf("<", parser.position - 1) + 1;
      found = [start, start + tag.name.length];
    }
  });

  parser.on("closetag", () => {
    path.pop();
    siblingCounts.pop();
  });

  parser.on("error", (err) => {
    if (!found) throw err;
  });

  parser.write(xml).close();
  return found;
}
