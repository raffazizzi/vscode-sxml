import * as assert from "assert";
import { join } from "path";
import { convertRNGToPattern, Grammar } from "salve-annos";
import { Uri, workspace } from "vscode";
import { ERR_VALID } from "../constants";
import { XMLDocumentManager } from "../core/XMLDocumentManager";
import { locateSchErrInXML } from "../services/validateSchematron";
import { validateDocument } from "../services/validate";

suite("Entity error locations", () => {
  let grammar: Grammar;
  let addressBook: Grammar;

  async function load(fixture: string): Promise<Grammar> {
    const schema = Uri.file(join(__dirname, "../../src/test/fixtures", fixture));
    return (await convertRNGToPattern(new URL(schema.toString()))).pattern;
  }

  suiteSetup(async () => {
    grammar = await load("entities.rng");
    addressBook = await load("test.rng");
  });

  async function validate(text: string, schema: boolean, other?: Grammar) {
    const document = await workspace.openTextDocument({ language: "xml", content: text });
    const manager = new XMLDocumentManager();
    await manager.updateDocument(document);
    manager.getGrammar = () => other ?? (schema ? grammar : undefined);
    const result = await validateDocument(manager, new AbortController().signal);
    assert.ok(result);
    return { result, document };
  }

  test("a wrong root element is invalid, not badly formed", async () => {
    const { result } = await validate("<wrong/>", true, addressBook);
    assert.strictEqual(result.errorType, ERR_VALID);
    assert.strictEqual(result.errorCount, result.diagnostics.length);
  });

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
      '<!DOCTYPE root SYSTEM "root.dtd"><root>&missing;</root>',
      '<!DOCTYPE root [<!-- <!ENTITY foo "bar"> -->]><root>&foo;</root>',
      '<!DOCTYPE root [<!ENTITY % foo "bar">]><root>&foo;</root>',
    ]) {
      test(`${label}: points to & in ${JSON.stringify(text)}`, async () => {
        const { result, document } = await validate(text, schema);
        const diagnostic = result.diagnostics.find(d => /entity/.test(d.message));
        assert.ok(diagnostic);
        // VS Code normalizes line endings, so look the "&" up in its copy.
        const start = document.positionAt(document.getText().indexOf("&"));
        assert.deepStrictEqual(diagnostic.range.start, start);
        assert.strictEqual(diagnostic.range.end.character, start.character + 1);
      });
    }

    for (const text of [
      '<root value="&quot;">&amp;&lt;&gt;&apos;&#65;&#x1F600;</root>',
      "<root><!-- & bad; --><![CDATA[& bad;]]><?test & bad;?></root>",
      '<!DOCTYPE root [<!ENTITY foo "bar">]><root>&foo;</root>',
      "<!DOCTYPE root [<!ENTITY foo 'bar'>]><root>&foo;</root>",
      '<!DOCTYPE root [\n<!-- it\'s -->\n<!ENTITY foo "a]>b">\n]>\n<root>&foo;</root>',
      '<!DOCTYPE root [<!ENTITY foo "one"><!ENTITY foo "two">]><root>&foo;</root>',
      "<!DOCTYPE root><root/>",
      '<!DOCTYPE root SYSTEM "root.dtd"><root/>',
      '<!DOCTYPE root PUBLIC "-//X//DTD root//EN" "root.dtd" [<!ENTITY foo "bar">]><root>&foo;</root>',
      '<!DOCTYPE root [<!ELEMENT root ANY><!ATTLIST root a CDATA #IMPLIED><!ENTITY % p "x"><!ENTITY foo "bar">]><root>&foo;</root>',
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

  // VS Code columns count UTF-16 code units; an astral character counts twice.
  test("a well-formedness error after emoji covers the close tag", async () => {
    const text = "<root>😀😀</x></root>";
    const { result, document } = await validate(text, false);
    const start = document.positionAt(text.indexOf("</x>"));
    assert.deepStrictEqual(result.diagnostics[0].range.start, start);
    assert.strictEqual(result.diagnostics[0].range.end.character, start.character + "</x>".length);
  });

  test("an unclosed tag named entity is not taken for an entity error", async () => {
    const text = "<entity>text";
    const { result, document } = await validate(text, false);
    const { start, end } = result.diagnostics[0].range;
    assert.deepStrictEqual([start, end], [document.positionAt(0), document.positionAt(text.length)]);
  });

  test("a schema error after emoji covers the tag", async () => {
    const text = "<addressBook><!--😀😀--><bogus/></addressBook>";
    const { result, document } = await validate(text, false, addressBook);
    const start = document.positionAt(text.indexOf("<bogus/>"));
    assert.deepStrictEqual(result.diagnostics[0].range.start, start);
    assert.strictEqual(result.diagnostics[0].range.end.character, start.character + "<bogus/>".length);
  });
});

suite("Schematron error locations", () => {
  // VS Code columns count UTF-16 code units; an astral character counts twice.
  const xml = '<root><!--😀😀--><item n="x"/></root>';

  // The text that the location covers.
  function locate(source: string, xpath: string) {
    const location = locateSchErrInXML(source, xpath);
    return location && source.slice(...location);
  }

  test("an element after emoji covers its name", () => {
    const start = xml.indexOf("<item") + 1;
    assert.deepStrictEqual(locateSchErrInXML(xml, "/Q{}root[1]/Q{}item[1]"), [start, start + "item".length]);
  });

  test("an attribute after emoji covers the attribute", () => {
    const start = xml.indexOf('n="x"');
    assert.deepStrictEqual(locateSchErrInXML(xml, "/Q{}root[1]/Q{}item[1]/@Q{}n"), [start, start + 'n="x"'.length]);
  });

  test("the document node covers the root element's name", () => {
    assert.deepStrictEqual(locateSchErrInXML("<!-- <a> -->\n<root><item/></root>", "/"), [14, 18]);
  });

  test("a name before a line break covers only the name", () => {
    for (const eol of ["\n", "\r\n"]) {
      assert.strictEqual(locate(`<root><item${eol} n="x"/></root>`, "/Q{}root[1]/Q{}item[1]"), "item");
    }
  });

  test("the index counts siblings with the same name", () => {
    const start = '<root><item/><other/><item n="x"/></root>'.lastIndexOf("item");
    assert.deepStrictEqual(locateSchErrInXML('<root><item/><other/><item n="x"/></root>', "/Q{}root[1]/Q{}item[2]"), [start, start + 4]);
  });

  for (const [label, attr, source, ns] of [
    ["with entities", 'n="a&amp;b"', '<root><item n="a&amp;b"/></root>', ""],
    ["with spaces around =", "n = 'x'", "<root><item n = 'x'/></root>", ""],
    ["with a prefix", 'p:n="x"', '<root xmlns:p="urn:p"><item p:n="x"/></root>', "urn:p"],
    ["spanning lines", 'n="a\nb"', '<root><item n="a\nb"/></root>', ""],
  ]) {
    test(`an attribute ${label} covers the attribute`, () => {
      assert.strictEqual(locate(source, `/Q{}root[1]/Q{}item[1]/@Q{${ns}}n`), attr);
    });
  }

  test("an attribute missing on the matched element is not found", () => {
    assert.strictEqual(locate('<root><item n="x"/><item/></root>', "/Q{}root[1]/Q{}item[2]/@Q{}n"), undefined);
  });
});
