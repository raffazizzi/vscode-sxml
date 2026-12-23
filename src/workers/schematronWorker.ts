import { parentPort, workerData } from 'worker_threads';
import Schematron from "node-xsl-schematron";

export interface SchematronJob {
  xmlSource: string;
  schematronSource: string;
  embedded: boolean;
}

export interface SchematronResult {
  errors?: Array<{ location: string; text: string }>;
  error?: string;
  errorName?: string;
}

async function runValidation({ xmlSource, schematronSource, embedded }: SchematronJob): Promise<SchematronResult> {
  try {
    const sch = new Schematron();
    if (embedded) {
      await sch.setRNG(schematronSource)
    } else {
      await sch.setSchematron(schematronSource)
    }
    return { errors: await sch.validate(xmlSource) };
  } catch (_error) {
    const error = _error as Error
    return { error: error.message, errorName: error.name };
  }
}

if (parentPort) {
  // Desktop: worker_threads
  runValidation(workerData).then((result) => parentPort!.postMessage(result));
} else {
  // Browser: worker_threads is an empty module there, and this runs as a Web Worker.
  self.onmessage = async (e: MessageEvent<SchematronJob>) => self.postMessage(await runValidation(e.data));
}
