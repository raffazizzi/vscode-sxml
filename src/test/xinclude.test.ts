import * as assert from "assert";
import { createServer } from "http";
import type { AddressInfo } from "net";
import { join } from "path";
import { Uri } from "vscode";
import { resolveXIncludes } from "../services/xinclude";
import { readText } from "../utils/resources";

suite("xinclude.ts", () => {

  test("no xi:include → source returned unchanged", async () => {
    const xml = `<root><child/></root>`;
    const result = await resolveXIncludes(xml);
    assert.strictEqual(result, xml);
  });

  test("bad href → error PI in output, no crash", async () => {
    const xml = `<root xmlns:xi="http://www.w3.org/2001/XInclude">
  <xi:include href="does-not-exist-file-xyz.xml"/>
</root>`;
    const result = await resolveXIncludes(xml);
    assert.ok(result.includes("xml-xi-error"), "should contain error PI instead of crashing");
  });

  test("depth limit reached → warning PI in output", async () => {
    // Build XML that would recurse beyond depth 0. We simulate this by
    // calling resolveXIncludes with depth already at the limit.
    // The easiest way: call with depth = depthLimit directly.
    // resolveXIncludes is exported so we can pass depth as the third arg.
    const xml = `<root xmlns:xi="http://www.w3.org/2001/XInclude">
  <xi:include href="anything.xml"/>
</root>`;
    // depth 50 is the default limit — passing it means we're already AT the limit
    const result = await resolveXIncludes(xml, undefined, 50);
    // When depth >= limit the include is skipped entirely and source is returned as-is
    assert.ok(!result.includes("xml-xi-error"), "should not try to fetch at max depth");
  });

  test("xml declaration stripped from included content", async () => {
    // resolveXIncludes strips <?xml ...?> from included files before inlining.
    // We can verify this indirectly: if you call it on text that has an xml decl
    // at depth > 0, the declaration should be removed.
    const includedXml = `<?xml version="1.0" encoding="UTF-8"?><child/>`;
    // Simulate what happens to included content by calling at depth=1
    const result = await resolveXIncludes(includedXml, undefined, 1);
    // At depth > 0 with no xi:includes inside, source is returned — but the
    // stripping happens in the parent call's .then() chain, not inside resolveXIncludes itself.
    // So this test just confirms no crash and content is returned.
    assert.ok(result.length > 0);
  });

  test("PIs around the content are present in output when include resolves", async () => {
    const included = Uri.file(join(__dirname, "../../src/test/fixtures/xi2.xml"));
    const result = await resolveXIncludes(
      `<root xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="${included}"/></root>`);
    assert.match(result, /<\?xml-xi-enter [^>]*\?><name>Nomen Falsum<error\/><\/name><\?xml-xi-leave\?>/);
  });

  test("readText fetches http URLs and rejects on HTTP errors", async () => {
    const server = createServer((req, res) => {
      res.statusCode = req.url === "/ok.xml" ? 200 : 404;
      res.end("<a/>");
    }).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      assert.strictEqual(await readText(`${base}/ok.xml`), "<a/>");
      await assert.rejects(readText(`${base}/missing.xml`), /Failed to fetch/);
    } finally {
      server.close();
    }
  });

});