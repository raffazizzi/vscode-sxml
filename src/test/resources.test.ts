import * as assert from "assert";
import { Uri } from "vscode";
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

  test("relative path without a base → undefined", () => {
    assert.strictEqual(normalizeSchemaUrl("tei.rng"), undefined);
  });

  test("file: URL with extra slashes → a network share on Windows, a normal path elsewhere", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    try {
      for (const [value, expected] of [["win32", "file://server/share/tei.rng"], ["linux", "file:///server/share/tei.rng"], ["darwin", "file:///server/share/tei.rng"]]) {
        Object.defineProperty(process, "platform", { ...platform, value });
        for (const href of ["file:////server/share/tei.rng", "file://///server/share/tei.rng", "file:\\\\\\\\server\\share\\tei.rng"]) {
          const result = normalizeSchemaUrl(href, base);
          assert.strictEqual(result, expected, `${value}: ${href}`);
          assert.doesNotThrow(() => Uri.parse(result!));
        }
      }
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  test("network share whose server can't be a URL host → kept as written, so that the failure is reported", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    try {
      Object.defineProperty(process, "platform", { ...platform, value: "win32" });
      // How Windows writes a WebDAV share, such as SharePoint's. Without a URL, the document counts as having no schema.
      const href = "file:////server@SSL/DavWWWRoot/tei.rng";
      assert.strictEqual(normalizeSchemaUrl(href, base), href);
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  test("Windows drive path → file URI, not a URL with a one-letter scheme", () => {
    const result = normalizeSchemaUrl("C:\\schemas\\tei.rng", base);
    // Backslashes only split into segments on Windows, so check the prefix only.
    assert.ok(result?.startsWith("file:///c%3A"), String(result));
  });
});
