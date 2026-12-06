import * as assert from "assert";
import { join } from "path";
import { convertRNGToPattern, DefaultNameResolver, Grammar } from "salve-annos";
import { SaxesParser } from "saxes";
import { Uri, workspace } from "vscode";
import { XMLDocumentManager } from "../core/XMLDocumentManager";
import { validateDocument } from "../services/validate";
import { resolveXIncludes } from "../services/xinclude";

suite("Entity error locations", () => {
  let grammar: Grammar;

  suiteSetup(async () => {
    const schema = Uri.file(join(__dirname, "../../src/test/fixtures/entities.rng"));
    grammar = (await convertRNGToPattern(new URL(schema.toString()))).pattern;
  });

  async function validate(text: string, schema: boolean) {
    const document = await workspace.openTextDocument({ language: "xml", content: text });
    const manager = new XMLDocumentManager();
    manager.uri = document.uri;
    manager.documentText = await resolveXIncludes(text);
    manager.parser = new SaxesParser({ xmlns: true, position: true });
    manager.nameResolver = new DefaultNameResolver();
    manager.getGrammar = async () => schema ? grammar : undefined;
    const result = await validateDocument(manager, new AbortController().signal);
    assert.ok(result);
    return { result, document };
  }

  for (const schema of [false, true]) {
    const label = schema ? "with schema" : "without schema";
    for (const text of [
      "<root>\n&<tag>Hello</tag>\nmore text;\n</root>",
      "<root>\n&<tag>Hello</tag>\nmore text\n</root>",
      '<root value="bad & value"/>',
      "<root>&unfinished",
      "<root>&;</root>",
      "<root>&#xZZ;</root>",
      "<root>&missing;</root>",
      "<root>😀&bad;</root>",
      "<root>\r\ntext &bad;</root>",
      "<root>\rtext &bad;</root>",
    ]) {
      test(`${label}: points to & in ${JSON.stringify(text)}`, async () => {
        const { result, document } = await validate(text, schema);
        const diagnostic = result.diagnostics.find(d => /entity/.test(d.message));
        assert.ok(diagnostic);
        const start = document.positionAt(text.indexOf("&"));
        assert.deepStrictEqual(diagnostic.range.start, start);
        assert.strictEqual(diagnostic.range.end.character, start.character + 1);
      });
    }

    for (const text of [
      '<root value="&quot;">&amp;&lt;&gt;&apos;&#65;&#x1F600;</root>',
      "<root><!-- & bad; --><![CDATA[& bad;]]><?test & bad;?></root>",
    ]) {
      test(`${label}: accepts ${JSON.stringify(text)}`, async () => {
        const { result } = await validate(text, schema);
        assert.strictEqual(result.errorCount, 0);
      });
    }

    test(`${label}: maps an error after an include`, async () => {
      const href = Uri.file(join(__dirname, "../../src/test/fixtures/entity-valid.xml")).toString();
      const text = `<root xmlns:xi="http://www.w3.org/2001/XInclude">\n  <xi:include href="${href}"/>\n  &<tag/>\n</root>`;
      const { result, document } = await validate(text, schema);
      const diagnostic = result.diagnostics.find(d => /entity/.test(d.message));
      assert.ok(diagnostic);
      assert.deepStrictEqual(diagnostic.range.start, document.positionAt(text.indexOf("&")));
    });

    test(`${label}: maps an error inside an include to its tag`, async () => {
      const href = Uri.file(join(__dirname, "../../src/test/fixtures/entity-invalid.xml")).toString();
      const text = `<root xmlns:xi="http://www.w3.org/2001/XInclude">\n  <xi:include href="${href}"/>\n</root>`;
      const { result } = await validate(text, schema);
      const diagnostic = result.diagnostics.find(d => /entity-invalid.xml/.test(d.message));
      assert.ok(diagnostic);
      assert.strictEqual(diagnostic.range.start.line, 1);
      assert.strictEqual(diagnostic.range.start.character, 2);
      assert.strictEqual(diagnostic.range.end.character, text.split("\n")[1].length);
    });
  }

  test("Saxes retains the position across input chunks and resets it", () => {
    const parser = new SaxesParser({ xmlns: true });
    parser.write("<root>😀&");
    assert.throws(() => parser.write("bad;"), (error: any) => {
      assert.deepStrictEqual(error.entityStart, { line: 0, column: 8 });
      return true;
    });
    const reusable = new SaxesParser({ xmlns: true });
    reusable.write("<root>&amp;</root>").close();
    assert.throws(() => reusable.write("<root>&bad;"), (error: any) => {
      assert.deepStrictEqual(error.entityStart, { line: 0, column: 6 });
      return true;
    });
  });

  test("unrelated parsing errors have no entity location", () => {
    const parser = new SaxesParser({ xmlns: true });
    assert.throws(() => parser.write("<root>&amp;</wrong>"), (error: any) => {
      assert.strictEqual(error.entityStart, undefined);
      return true;
    });
  });
});
