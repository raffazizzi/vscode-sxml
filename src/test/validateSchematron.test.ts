import * as assert from "assert";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Range, Uri, window } from "vscode";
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

  // The state is what the manager remembers between validations of a document.
  async function check(rawText: string, documentText = "<r><a/></r>", signal = new AbortController().signal, embedded = false, state = {}) {
    const getSchematron = () => ({ uri: "file:///dir/rules.sch", rawText, embedded });
    const manager = Object.assign(state, { documentText, getSchematron, toDocumentRange: () => new Range(0, 0, 0, 0) });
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

  test("a mistake in a rule is shown once, until it changes", async () => {
    const original = window.showInformationMessage;
    const popups: string[] = [];
    (window as any).showInformationMessage = async (message: string) => { popups.push(message); };
    const start = "Schematron validation with rules.sch failed: ";
    // What is shown for each schema in turn, for the same document.
    async function shown(rawText: string, state: object, documentText?: string, embedded = false) {
      popups.length = 0;
      await check(rawText, documentText, undefined, embedded, state);
      return popups.map((p) => p.replace(start, ""));
    }
    try {
      const state = {};
      const syntax = "Static error in XPath {not(@n =)}: Unexpected token ) at start of expression";
      assert.deepStrictEqual(await shown(schema("@n ="), state), [syntax]);
      assert.deepStrictEqual(await shown(schema("@n ="), state), [], "not repeated");
      assert.deepStrictEqual(await shown(schema("xs:integer('z')"), state), ['Supplied value "z" is not a valid xs:integer']);
      assert.deepStrictEqual(await shown(schema("@n"), state), [], "works");
      assert.deepStrictEqual(await shown(schema("@n ="), state), [syntax], "broken again");
      assert.deepStrictEqual(await shown("<schema>\n<a></b>\n</schema>", state), ["Unexpected close tag at line 2 column 7"]);
      const [link] = await shown(schema("error((), '[x](command:y)')"), state);
      assert.ok(link.includes("[x] (command:y)"), link);

      assert.deepStrictEqual(await shown(schema("@n"), {}, "<r>&undeclared;</r>"), [], "a problem in the document");
      const rng = '<element name="r" xmlns="http://relaxng.org/ns/structure/1.0"><text/></element>';
      assert.deepStrictEqual(await shown(rng, {}, "<r/>", true), [], "a RELAX NG schema without rules");
    } finally {
      (window as any).showInformationMessage = original;
    }
  });
});
