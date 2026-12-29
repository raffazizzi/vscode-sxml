import * as assert from "assert";
import { parseXPath, matchPath } from "../utils/xpath";

suite("parseXPath", () => {
  test("single step with namespace", () => {
    const steps = parseXPath("/Q{http://www.tei-c.org/ns/1.0}TEI[1]");
    assert.strictEqual(steps.length, 1);
    assert.strictEqual(steps[0].name.namespace, "http://www.tei-c.org/ns/1.0");
    assert.strictEqual(steps[0].name.local, "TEI");
    assert.strictEqual(steps[0].index, 1);
  });
  test("attribute step uses @", () => {
    const steps = parseXPath("/Q{}root[1]/@Q{}id");
    assert.strictEqual(steps[1].isAttribute, true);
    assert.strictEqual(steps[1].name.local, "id");
    assert.strictEqual(steps[1].index, undefined);
  });
  test("nested steps", () => {
    const steps = parseXPath("/Q{http://www.tei-c.org/ns/1.0}TEI[1]/Q{http://www.tei-c.org/ns/1.0}text[1]");
    assert.strictEqual(steps.length, 2);
    assert.strictEqual(steps[1].name.local, "text");
  });
  test("anything else throws, saying where", () => {
    for (const [xpath, position] of [["Q{}root", 0], ["/root", 0], ["/Q{http://example.com", 0], ["/Q{}root[1", 8], ["/Q{}root[1]/other", 11]]) {
      assert.throws(() => parseXPath(String(xpath)), new RegExp(`Unexpected XPath at position ${position}:`), String(xpath));
    }
  });
  test("text, comments and processing instructions → the element around them", () => {
    const element = parseXPath("/Q{}root[1]/Q{}p[2]");
    for (const node of ["text()[1]", "comment()[3]", 'processing-instruction("a/b")[1]']) {
      assert.deepStrictEqual(parseXPath(`/Q{}root[1]/Q{}p[2]/${node}`), element, node);
    }
    assert.deepStrictEqual(parseXPath("/comment()[1]"), [], "outside the root element");
  });
  // SaxonJS reports a Schematron rule with context="/" as the bare string "/".
  test("document node '/' returns no steps", () => {
    assert.deepStrictEqual(parseXPath("/"), []);
  });
  test("step without an explicit index defaults to 1", () => {
    const steps = parseXPath("/Q{}root");
    assert.strictEqual(steps.length, 1);
    assert.strictEqual(steps[0].index, 1);
  });
});

suite("matchPath", () => {
  test("matching path returns true", () => {
    const path = [{ ns: "http://www.tei-c.org/ns/1.0", local: "TEI", index: 1 }];
    const steps = parseXPath("/Q{http://www.tei-c.org/ns/1.0}TEI[1]");
    assert.ok(matchPath(path, steps));
  });
  test("wrong local name → false", () => {
    const path = [{ ns: "http://www.tei-c.org/ns/1.0", local: "body", index: 1 }];
    const steps = parseXPath("/Q{http://www.tei-c.org/ns/1.0}TEI[1]");
    assert.ok(!matchPath(path, steps));
  });
  test("wrong index → false", () => {
    const path = [{ ns: "http://www.tei-c.org/ns/1.0", local: "TEI", index: 2 }];
    const steps = parseXPath("/Q{http://www.tei-c.org/ns/1.0}TEI[1]");
    assert.ok(!matchPath(path, steps));
  });
  test("different lengths → false", () => {
    const path = [
      { ns: "", local: "root", index: 1 },
      { ns: "", local: "child", index: 1 }
    ];
    const steps = parseXPath("/Q{}root[1]");
    assert.ok(!matchPath(path, steps));
  });
});
