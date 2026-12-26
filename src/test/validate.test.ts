import * as assert from "assert";
import { join } from "path";
import { convertRNGToPattern, DefaultNameResolver, Grammar } from "salve-annos";
import { SaxesParser } from "@salve-iterum/saxes";
import { Uri, workspace } from "vscode";
import { ERR_VALID } from "../constants";
import { XMLDocumentManager } from "../core/XMLDocumentManager";
import { locateSchErrInXML } from "../services/validateSchematron";
import { validateDocument } from "../services/validate";
import { resolveXIncludes } from "../services/xinclude";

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
    manager.uri = document.uri;
    manager.documentText = await resolveXIncludes(text);
    manager.parser = new SaxesParser({ xmlns: true, position: true });
    manager.nameResolver = new DefaultNameResolver();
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

  test("an element after emoji covers its name", async () => {
    const loc = await locateSchErrInXML(xml, "/Q{}root[1]/Q{}item[1]");
    const start = xml.indexOf("<item") + 1;
    assert.deepStrictEqual(loc, [0, start, 0, start + "item".length]);
  });

  test("an attribute after emoji covers the attribute", async () => {
    const loc = await locateSchErrInXML(xml, "/Q{}root[1]/Q{}item[1]/@Q{}n");
    assert.deepStrictEqual(loc, [0, xml.indexOf('n="x"'), 0, xml.indexOf('n="x"') + 'n="x"'.length]);
  });

  async function locateAttr(source: string, attr: string, xpath = "/Q{}root[1]/Q{}item[1]/@Q{}n") {
    const start = source.indexOf(attr);
    assert.deepStrictEqual(await locateSchErrInXML(source, xpath), [0, start, 0, start + attr.length]);
  }

  test("an attribute value with entities covers the attribute", () =>
    locateAttr('<root><item n="a&amp;b"/></root>', 'n="a&amp;b"'));

  test("an attribute with spaces around = covers the attribute", () =>
    locateAttr("<root><item n = 'x'/></root>", "n = 'x'"));

  test("a prefixed attribute covers the attribute", () =>
    locateAttr('<root xmlns:p="urn:p"><item p:n="x"/></root>', 'p:n="x"',
               "/Q{}root[1]/Q{}item[1]/@Q{urn:p}n"));

  test("an attribute spanning lines starts on its first line", async () => {
    const source = '<root><item n="a\nb"/></root>';
    assert.deepStrictEqual(await locateSchErrInXML(source, "/Q{}root[1]/Q{}item[1]/@Q{}n"),
                           [0, source.indexOf("n="), 1, 2]);
  });

  test("an attribute missing on the matched element is not found", async () => {
    const source = '<root><item n="x"/><item/></root>';
    assert.strictEqual(await locateSchErrInXML(source, "/Q{}root[1]/Q{}item[2]/@Q{}n"), null);
  });
});
