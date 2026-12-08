import * as assert from "assert";
import { parseElements, findEnclosing, findParent } from "../services/elements";

suite("parseElements", () => {
  test("reports offsets for a nested element", () => {
    const text = "<a><b>x</b></a>";
    const b = parseElements(text).find((e) => e.name === "b")!;
    assert.strictEqual(text.slice(b.openStart, b.openEnd), "<b>");
    assert.strictEqual(text.slice(b.closeStart, b.closeEnd), "</b>");
  });

  test("handles '>' inside an attribute value", () => {
    const text = '<a href="1>2">t</a>';
    const a = parseElements(text)[0]!;
    assert.strictEqual(text.slice(a.openStart, a.openEnd), '<a href="1>2">');
  });

  test("reports a self closing element", () => {
    const text = "<a><br/></a>";
    const br = parseElements(text).find((e) => e.name === "br")!;
    assert.strictEqual(br.selfClosing, true);
    assert.strictEqual(text.slice(br.openStart, br.closeEnd), "<br/>");
  });

  test("offsets stay correct after an emoji", () => {
    const text = "<a>😀<b>x</b></a>";
    const b = parseElements(text).find((e) => e.name === "b")!;
    assert.strictEqual(text.slice(b.openStart, b.openEnd), "<b>");
    assert.strictEqual(text.slice(b.closeStart, b.closeEnd), "</b>");
  });

  test("returns nothing for malformed XML", () => {
    assert.deepStrictEqual(parseElements("<a></b>"), []);
  });
});

suite("findEnclosing", () => {
  const text = '<test att="val">some text</test>';
  const elements = parseElements(text);

  test("cursor in text finds the element", () => {
    assert.strictEqual(
      findEnclosing(elements, text.indexOf("text"))?.name,
      "test",
    );
  });

  test("cursor in an attribute value finds the element", () => {
    assert.strictEqual(
      findEnclosing(elements, text.indexOf("al"))?.name,
      "test",
    );
  });

  test("cursor outside every element finds nothing", () => {
    assert.strictEqual(findEnclosing(elements, text.length), undefined);
  });
});

suite("findParent", () => {
  const text = "<a><b>x</b></a>";
  const elements = parseElements(text);
  const b = text.indexOf("<b>");
  const bEnd = text.indexOf("</b>") + "</b>".length;

  test("a cursor in text finds the innermost element", () => {
    const x = text.indexOf("x");
    assert.strictEqual(findParent(elements, x, x)?.name, "b");
  });

  test("a selection of an element finds its parent", () => {
    assert.strictEqual(findParent(elements, b, bEnd)?.name, "a");
  });

  test("the root has no parent", () => {
    assert.strictEqual(findParent(elements, 0, text.length), undefined);
  });

  test("a selection of the content finds the element itself", () => {
    const x = text.indexOf("x");
    assert.strictEqual(findParent(elements, x, x + 1)?.name, "b");
  });

  test("a self closing element is found", () => {
    const t = "<a><br/></a>";
    const els = parseElements(t);
    const at = t.indexOf("<br/>") + 1;
    assert.strictEqual(findParent(els, at, at)?.name, "br");
  });
});
