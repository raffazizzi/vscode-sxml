import * as assert from "assert";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Range, Uri } from "vscode";
import * as workerThreads from "worker_threads";

import type { XMLDocumentManager } from "../core/XMLDocumentManager";
import { initSchematronWorker, validateWithSchematron } from "../services/validateSchematron";

const schema = (test: string, extra = "") => `<schema xmlns="http://purl.oclc.org/dsdl/schematron" queryBinding="xslt2">
  <ns prefix="f" uri="urn:f"/>${extra}
  <pattern><rule context="a"><assert test="${test}">fails ${test}</assert></rule></pattern>
</schema>`;

suite("Schematron compiled schemas", function () {
  this.timeout(20000);

  // What each worker was started for.
  let jobs: string[] = [];

  suiteSetup(() => {
    // The tests are not bundled, so this stands in for webpack's require. The workers are the real ones in dist.
    (globalThis as any).__non_webpack_require__ = () => ({
      Worker: class extends workerThreads.Worker {
        constructor(file: string, options: workerThreads.WorkerOptions) {
          super(file, options);
          jobs.push("compiled" in options.workerData ? "check" : "compile");
        }
      }
    });
    initSchematronWorker(Uri.file(join(__dirname, "../..")));
  });
  suiteTeardown(() => delete (globalThis as any).__non_webpack_require__);
  setup(() => { jobs = []; });

  async function check(rawText: string, documentText = "<r><a/></r>", signal = new AbortController().signal) {
    const manager = { documentText, getSchematron: () => ({ rawText }), toDocumentRange: () => new Range(0, 0, 0, 0) };
    const result = await validateWithSchematron(manager as unknown as XMLDocumentManager, signal);
    return result?.diagnostics.map((d) => d.message);
  }

  test("a schema is compiled once, and again when it changes", async () => {
    assert.deepStrictEqual(await check(schema("@one")), ["fails @one"]);
    assert.deepStrictEqual(await check(schema("@one"), '<r><a one=""/></r>'), []);
    assert.deepStrictEqual(jobs, ["compile", "check", "check"]);
    assert.deepStrictEqual(await check(schema("@two"), '<r><a one=""/></r>'), ["fails @two"]);
    assert.deepStrictEqual(jobs, ["compile", "check", "check", "compile", "check"]);
  });

  test("documents checked at the same time share the compiling", async () => {
    assert.deepStrictEqual(await Promise.all([check(schema("@shared")), check(schema("@shared"))]), [["fails @shared"], ["fails @shared"]]);
    assert.deepStrictEqual(jobs, ["compile", "check", "check"]);
  });

  test("compiling goes on when the validation is aborted", async () => {
    const controller = new AbortController();
    const aborted = check(schema("@aborted"), undefined, controller.signal);
    controller.abort();
    assert.deepStrictEqual(await check(schema("@aborted")), ["fails @aborted"]);
    assert.strictEqual(await aborted, undefined);
    assert.deepStrictEqual(jobs, ["compile", "check"]);
  });

  test("the compiled schema is kept when a rule fails while running", async () => {
    const failing = schema("xs:integer(@n) = 1");
    assert.strictEqual(await check(failing, '<r><a n="x"/></r>'), undefined);
    assert.deepStrictEqual(await check(failing, '<r><a n="1"/></r>'), []);
    assert.deepStrictEqual(jobs, ["compile", "check", "check"]);
  });

  test("changes to an included XSLT file are noticed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sxml-"));
    try {
      const file = join(dir, "f.xsl");
      const write = (value: string) => writeFileSync(file, `<xsl:stylesheet version="2.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:f="urn:f">
        <xsl:function name="f:t"><xsl:sequence select="${value}"/></xsl:function></xsl:stylesheet>`);
      const including = schema("f:t()", `<xsl:include xmlns:xsl="http://www.w3.org/1999/XSL/Transform" href="${Uri.file(file)}"/>`);
      write("false()");
      assert.deepStrictEqual(await check(including), ["fails f:t()"]);
      write("true()");
      assert.deepStrictEqual(await check(including), []);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
