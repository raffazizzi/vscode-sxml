import { runSchematronJob } from "./schematronCore";
import type { SchematronJob } from "./schematronCore";

// Dedicated web worker: receives one job, posts one result.
const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<SchematronJob>) => void) | null;
  postMessage: (message: unknown) => void;
};

// Always post something back: an unhandled rejection here would not reach the parent's
// onerror, and the validation would never settle.
ctx.onmessage = async (e) => {
  try {
    ctx.postMessage(await runSchematronJob(e.data));
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    ctx.postMessage({ error: error.message, errorName: error.name });
  }
};
