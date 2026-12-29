import { parentPort, workerData } from 'worker_threads';
import Schematron from "node-xsl-schematron";
import SaxonJS from "saxon-js";

/** Either compile a schema, or check a document with a compiled one. */
export type SchematronJob =
  | { schematronSource: string; embedded: boolean }
  | { xmlSource: string; compiled: string };

export interface SchematronResult {
  compiled?: string;
  errors?: Array<{ location: string; text: string }>;
  error?: string;
  errorName?: string;
}

// All that is needed of a report (SVRL).
const ERRORS = `//(*:failed-assert | *:successful-report) ! map {
  'location': normalize-space(@location),
  'text': normalize-space(*:text)
}`;

function parse(xml: string) {
  const document = SaxonJS.getPlatform().parseXmlFromString(xml);
  document._saxonBaseUri = document._saxonDocUri = "NoStylesheetBaseURI";
  return document;
}

// SaxonJS only compiles stylesheets while running them, or with its command line tool. This does what the tool does,
// with functions that are not documented: check it when updating saxon-js.
function transform(stylesheet: any, source: unknown, options: object) {
  (function setParents(node: any) {
    node.C?.forEach((child: any) => {
      child.parentNode = node;
      setParents(child);
    });
  })(stylesheet);
  const checked = SaxonJS.checkOptions({
    stylesheetInternal: stylesheet,
    stylesheetParams: {},
    templateParams: {},
    tunnelParams: {},
    functionParams: {},
    ...options
  });
  SaxonJS.internalTransform(stylesheet, source, checked);
  return checked.principalResult;
}

async function compile(schematronSource: string, embedded: boolean): Promise<string> {
  const sch = new Schematron();
  await (embedded ? sch.setRNG(schematronSource) : sch.setSchematron(schematronSource));
  const stylesheetParams = new SaxonJS.XdmMap();
  stylesheetParams.inSituPut(SaxonJS.XS.QName.fromParts("", "", "staticParameters"), [new SaxonJS.XdmMap()]);
  const result = transform(SaxonJS.getPlatform().resource("compiler"), parse(sch.svrl), {
    destination: "application",
    initialMode: "compile-complete",
    stylesheetParams,
    templateParams: { "Q{}options": { noXPath: false } }
  });
  const compiled = Array.isArray(result) ? result[0] : result;
  return JSON.stringify(SaxonJS.XPath.sefToJSON(compiled.firstChild, false));
}

async function run(job: SchematronJob): Promise<SchematronResult> {
  try {
    if ("schematronSource" in job) return { compiled: await compile(job.schematronSource, job.embedded) };
    const report = transform(JSON.parse(job.compiled), parse(job.xmlSource), { destination: "document" });
    return { errors: SaxonJS.XPath.evaluate(ERRORS, report, { resultForm: "array" }) };
  } catch (_error) {
    const error = _error as Error
    return { error: error.message, errorName: error.name };
  }
}

if (parentPort) {
  // Desktop: worker_threads
  run(workerData).then((result) => parentPort!.postMessage(result));
} else {
  // Browser: worker_threads is an empty module there, and this runs as a Web Worker.
  self.onmessage = async (e: MessageEvent<SchematronJob>) => self.postMessage(await run(e.data));
}
