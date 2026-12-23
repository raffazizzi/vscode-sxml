import * as assert from "assert";
import { Position, workspace } from "vscode";
import type { SelectionRange } from "vscode";
import ElementSelectionRangeProvider from "../services/elementSelection";
import {
  parseElements,
  findEnclosing,
  findParent,
  splitTags,
} from "../services/elements";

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

  const names = (text: string) => parseElements(text).map((e) => e.name);

  test("tolerates entities declared in the DOCTYPE", () => {
    const text = '<!DOCTYPE a [<!ENTITY foo "f">]><a>&foo;<b>x</b></a>';
    assert.deepStrictEqual(names(text), ["b", "a"]);
    const b = parseElements(text)[0]!;
    assert.strictEqual(text.slice(b.openStart, b.closeEnd), "<b>x</b>");
  });

  test("keeps elements that closed before an error", () => {
    assert.deepStrictEqual(names("<a><b>x</b><c></a>"), ["b"]);
    assert.deepStrictEqual(names("<a><b>x</b ><c"), ["b"]);
  });

  test("does not pair an element with another's end tag", () => {
    assert.deepStrictEqual(names("<a><b>x</bc></a>"), []);
  });

  test("does not pair tags across a stray '&'", () => {
    // saxes reads "& r</b><b>x;" as one entity reference.
    assert.deepStrictEqual(names("<a><b>q & r</b><b>x; y</b></a>"), []);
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

suite("splitTags", () => {
  // "|" marks the cursor.
  const split = (marked: string) =>
    splitTags(marked.replace("|", ""), marked.indexOf("|"));

  test("splits an element in its content", () => {
    assert.strictEqual(split("<a><b>x|y</b></a>"), "</b><b>");
    assert.strictEqual(split("<a><b>|xy</b></a>"), "</b><b>");
    assert.strictEqual(split("<a><b>x&amp;|y</b></a>"), "</b><b>");
  });

  test("repeats namespace declarations but not other attributes", () => {
    assert.strictEqual(
      split('<a><m:b xml:id="i" xmlns:m="urn:m?a&amp;b" n="1">x|y</m:b></a>'),
      '</m:b><m:b xmlns:m="urn:m?a&amp;b">',
    );
  });

  test("still splits when there is an error later on", () => {
    assert.strictEqual(split("<a><b>x|y</b><c></a>"), "</b><b>");
  });

  test("refuses where splitting would break the document", () => {
    for (const marked of [
      "<a>x|y</a>", // root
      "<a>x<b/>|y</a>",
      "<a><b>x</b|></a>", // tag
      "<a><b><!-- x|y --></b></a>",
      "<a><b><![CDATA[x|y]]></b></a>",
      "<a><b><?p x|y?></b></a>",
      "<a><b>&am|p;</b></a>",
      "<a><b>&|amp;</b></a>",
    ]) {
      assert.strictEqual(split(marked), undefined, marked);
    }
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

suite("ElementSelectionRangeProvider", () => {
  async function rangesAt(text: string, offset: number) {
    const doc = await workspace.openTextDocument({
      language: "xml",
      content: text,
    });
    const provider = new ElementSelectionRangeProvider();
    const out: string[] = [];
    let range: SelectionRange | undefined = provider.provideSelectionRanges(
      doc,
      [new Position(0, offset)],
    )[0];
    for (; range; range = range.parent) out.push(doc.getText(range.range));
    return out;
  }

  test("expands from the innermost element outward", async () => {
    assert.deepStrictEqual(await rangesAt("<a><b>x</b></a>", 6), [
      "<b>x</b>",
      "<a><b>x</b></a>",
    ]);
  });

  test("works between adjacent siblings", async () => {
    const text = "<a><b>x</b><c>y</c></a>";
    assert.deepStrictEqual(await rangesAt(text, text.indexOf("<c>")), [
      "<c>y</c>",
      text,
    ]);
  });
});
