import * as assert from "assert";
import { commands } from "vscode";
import { normalizeSchemaUrl } from "../utils/resources";

suite("normalizeSchemaUrl", () => {
  const base = "file:///proj/docs/doc.xml";

  test("absolute http URL → unchanged", () => {
    assert.strictEqual(normalizeSchemaUrl("https://example.org/tei.rng", base), "https://example.org/tei.rng");
  });

  test("absolute URL without // (file:/, urn:) → not treated as relative", () => {
    assert.strictEqual(normalizeSchemaUrl("file:/home/me/tei.rng", base), "file:///home/me/tei.rng");
    assert.strictEqual(normalizeSchemaUrl("urn:x-test:tei", base), "urn:x-test:tei");
  });

  test("relative path → resolved against the base document", () => {
    assert.strictEqual(normalizeSchemaUrl("../schemas/tei.rng", base), "file:///proj/schemas/tei.rng");
  });

  test("relative path with backslashes → resolved like forward slashes", () => {
    assert.strictEqual(normalizeSchemaUrl("..\\schemas\\tei.rng", base), "file:///proj/schemas/tei.rng");
  });

  test("relative path in a virtual workspace → keeps its scheme and authority", () => {
    assert.strictEqual(
      normalizeSchemaUrl("../schemas/tei.rng", "vscode-vfs://github/owner/repo/docs/doc.xml"),
      "vscode-vfs://github/owner/repo/schemas/tei.rng"
    );
  });

  test("relative path without a base or active editor → undefined", async () => {
    await commands.executeCommand("workbench.action.closeAllEditors");
    assert.strictEqual(normalizeSchemaUrl("tei.rng"), undefined);
  });

  test("Windows drive path → file URI, not a URL with a one-letter scheme", () => {
    const result = normalizeSchemaUrl("C:\\schemas\\tei.rng", base);
    // Backslashes only split into segments on Windows, so check the prefix only.
    assert.ok(result?.startsWith("file:///c%3A"), String(result));
  });
});
