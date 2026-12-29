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
async function runWorker(job: SchematronJob, signal?: AbortSignal): Promise<SchematronResult> {
  const isNode = typeof process !== "undefined" && Boolean(process.versions?.node);
  const url = isNode ? "" : await getWebWorkerUrl();
  if (signal?.aborted) return {};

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

    signal?.addEventListener("abort", () => {
      worker.terminate();
      resolve({});
    });
  });
}

// Compiling a schema like TEI's takes seconds, much longer than checking a document with it, so the compiled schemas
// used last are kept. Compiling goes on when a validation is aborted, so that typing doesn't start it over.
const MAX_COMPILED = 5;
const compiledSchemas = new Map<string, Promise<SchematronResult>>();

function compileSchematron(schematronSource: string, embedded: boolean): Promise<SchematronResult> {
  const key = `${embedded} ${schematronSource}`;
  const compiling = compiledSchemas.get(key) ?? runWorker({ schematronSource, embedded });
  compiledSchemas.delete(key); // Moves it to the end, as the last one used.
  compiledSchemas.set(key, compiling);
  if (compiledSchemas.size > MAX_COMPILED) compiledSchemas.delete(compiledSchemas.keys().next().value!);

  // Failures are not kept, so that the next validation tries again, and neither are schemas
  // that include XSLT files, because changes to those files would not be noticed.
  const forget = () => {
    if (compiledSchemas.get(key) === compiling) compiledSchemas.delete(key);
  };
  const includesFiles = /<xsl\w*:(include|import)\s/.test(schematronSource);
  compiling.then(({ compiled }) => {
    if (!compiled || includesFiles) forget();
  }, forget);
  return compiling;
}

export async function validateWithSchematron(manager: XMLDocumentManager, signal: AbortSignal): Promise<Omit<ValidationResult, "errorType"> | void> {
  if (signal.aborted) return;

  const sch = manager.getSchematron();

  if (!sch.rawText) return;

  const xmlSource = await manager.documentText;

  let result: SchematronResult;
  try {
    result = await compileSchematron(sch.rawText, sch.embedded ?? false);
    if (result.compiled) result = await runWorker({ xmlSource, compiled: result.compiled }, signal);
  } catch (err) {
    // The worker could not be loaded or crashed. The next validation tries again.
    result = { error: String(err) };
  }

  if (signal.aborted) return;

  if (result.error) {
    if (!result.quiet) {
      const file = sch.uri?.split(/[?#]/)[0].split("/").pop();
      // The space keeps VS Code from making links of [text](command:...), as the schema may come from anyone.
      const failure = `Schematron validation with ${file} failed: ${result.error}`.replace(/\]\(/g, "] (");
      console.error(failure);
      // One message is enough until the reason changes, as the document is checked at each typing pause.
      if (manager.schematronFailure !== failure) window.showInformationMessage(failure);
      manager.schematronFailure = failure;
    }
    return;
  }
  manager.schematronFailure = undefined;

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
