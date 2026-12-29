import * as assert from "assert";
import * as path from "path";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { CancellationTokenSource, CompletionTriggerKind, SnippetString, Uri, workspace } from "vscode";
import { XMLDocumentManager } from "../core/XMLDocumentManager";
import { SalveCompletionProvider, truncate } from "../services/suggest";

suite("getElementTagsAt", () => {
  const schema = Uri.file(
    path.join(__dirname, "../../src/test/fixtures/namespaces.rng"),
  );
  const pi = `<?xml-model href="${schema}" schematypens="http://relaxng.org/ns/structure/1.0"?>\n`;

  // "|" marks the position.
  async function tagsAt(marked: string) {
    const offset = pi.length + marked.indexOf("|");
    const doc = await workspace.openTextDocument({
      language: "xml",
      content: pi + marked.replace("|", ""),
    });
    const manager = new XMLDocumentManager();
    await manager.updateDocument(doc);
    const provider = new SalveCompletionProvider(async () => manager);
    return (
      await provider.getElementTagsAt(doc, doc.positionAt(offset))
    ).sort();
  }

  test("declares a namespace that is not in scope, for every element in it", async () => {
    assert.deepStrictEqual(await tagsAt('<root xmlns="urn:main">|x</root>'), [
      'math xmlns="urn:math"',
      'mi xmlns="urn:math"',
      "p",
      'plain xmlns=""',
    ]);
  });

  test("uses a prefix that is in scope", async () => {
    assert.deepStrictEqual(
      await tagsAt('<root xmlns="urn:main" xmlns:m="urn:math">|x</root>'),
      ["m:math", "m:mi", "p", 'plain xmlns=""'],
    );
  });

  test("ignores a prefix declared on a sibling", async () => {
    assert.deepStrictEqual(
      await tagsAt(
        '<root xmlns="urn:main"><m:mi xmlns:m="urn:math">y</m:mi>|x</root>',
      ),
      ['math xmlns="urn:math"', 'mi xmlns="urn:math"', "p", 'plain xmlns=""'],
    );
  });

  test("keeps the parent's prefix", async () => {
    assert.deepStrictEqual(
      await tagsAt('<t:root xmlns:t="urn:main">|x</t:root>'),
      ['math xmlns="urn:math"', 'mi xmlns="urn:math"', "plain", "t:p"],
    );
  });

  test("works before, between and after XIncludes", async () => {
    const included = Uri.file(
      path.join(__dirname, "../../src/test/fixtures/xi_p.xml"),
    );
    const xi = `<xi:include href="${included}"/>`;
    const expected = [
      'math xmlns="urn:math"',
      'mi xmlns="urn:math"',
      "p",
      'plain xmlns=""',
    ];
    for (const content of [
      `|x${xi}\ny${xi}\nz`,
      `x${xi}\n|y${xi}\nz`,
      `x${xi}\ny${xi}\n|z`,
    ]) {
      assert.deepStrictEqual(
        await tagsAt(
          `<root xmlns="urn:main" xmlns:xi="http://www.w3.org/2001/XInclude">${content}</root>`,
        ),
        expected,
        content,
      );
    }
  });

  test("keeps characters that are special in snippets", async () => {
    const rng = Uri.file(path.join(__dirname, "../../src/test/fixtures/suggestions.rng"));
    const content = `<?xml-model href="${rng}" schematypens="http://relaxng.org/ns/structure/1.0"?><r>x</r>`;
    const doc = await workspace.openTextDocument({ language: "xml", content });
    const manager = new XMLDocumentManager();
    await manager.updateDocument(doc);
    const provider = new SalveCompletionProvider(async () => manager);
    assert.deepStrictEqual(await provider.getElementTagsAt(doc, doc.positionAt(content.indexOf("x</r>"))), ['child xmlns="urn:a$1b"']);
  });

  test("redeclares an outer default namespace that is shadowed", async () => {
    assert.deepStrictEqual(
      await tagsAt('<root xmlns="urn:main"><math xmlns="urn:math">|x</math></root>'),
      ["math", "mi", 'p xmlns="urn:main"', 'plain xmlns=""'],
    );
  });
});

suite("provideCompletionItems", () => {
  const rng = `<grammar xmlns="http://relaxng.org/ns/structure/1.0" ns="urn:main">
      <start><choice><ref name="a"/><ref name="b"/></choice></start>
      <define name="a"><element name="a"><optional><attribute name="n" ns=""/></optional><optional><attribute name="rend" ns=""/></optional><optional><attribute name="xml:id"/></optional><optional><attribute name="xml:space"><choice><value>default</value><value>preserve</value></choice></attribute></optional></element></define>
      <define name="b"><element name="b"><zeroOrMore><choice><text/><element name="c"><empty/></element></choice></zeroOrMore></element></define>
    </grammar>`;
  let dir: string;
  suiteSetup(() => {
    dir = mkdtempSync(path.join(tmpdir(), "sxml-"));
    writeFileSync(path.join(dir, "choice.rng"), rng);
    const attribute = (name: string, ns: string) => `<optional><attribute name="${name}" ns="${ns}"/></optional>`;
    writeFileSync(path.join(dir, "attributes.rng"), `<grammar xmlns="http://relaxng.org/ns/structure/1.0" ns="urn:main">
      <start><ref name="e"/></start>
      <define name="e"><element name="e">${attribute("one", "urn:x")}${attribute("two", "urn:x")}${attribute("three", "urn:y")}<zeroOrMore><ref name="e"/></zeroOrMore></element></define>
    </grammar>`);
  });
  suiteTeardown(() => rmSync(dir, { recursive: true }));

  // "|" marks the cursor, just after the trigger character.
  async function suggestAt(marked: string, schema = "choice.rng") {
    const pi = `<?xml-model href="${Uri.file(path.join(dir, schema))}" schematypens="http://relaxng.org/ns/structure/1.0"?>\n`;
    const offset = pi.length + marked.indexOf("|");
    const document = await workspace.openTextDocument({
      language: "xml",
      content: pi + marked.replace("|", ""),
    });
    const manager = new XMLDocumentManager();
    const provider = new SalveCompletionProvider(async (doc) => {
      await manager.updateDocument(doc);
      return manager;
    });
    const items = await provider.provideCompletionItems(
      document,
      document.positionAt(offset),
      new CancellationTokenSource().token,
      {
        triggerKind: CompletionTriggerKind.TriggerCharacter,
        triggerCharacter: marked[marked.indexOf("|") - 1],
      },
    );
    return items.map((i) => i.insertText instanceof SnippetString ? i.insertText.value : i.insertText ?? i.label).sort();
  }

  test("suggests every root element the schema allows, with its namespace", async () => {
    assert.deepStrictEqual(await suggestAt("<|"), [
      'a xmlns="urn:main">$0</a>',
      'b xmlns="urn:main">$0</b>',
    ]);
  });

  test("doesn't suggest a prefixed attribute that is already there", async () => {
    assert.deepStrictEqual(await suggestAt('<a xmlns="urn:main" xml:id="i" |></a>'), ['n="$0"', 'rend="$0"', 'xml:space="$0"']);
  });

  for (const [label, marked, one, two, three] of [
    ["in scope", '<e xmlns="urn:main" xmlns:x="urn:x" xmlns:y="urn:y"><e |/></e>', "x:one", "x:two", "y:three"],
    ["on the element itself", '<e xmlns="urn:main" xmlns:x="urn:x" |/>', "x:one", "x:two", 'xmlns:ns1="urn:y" ns1:three'],
    ["not declared", '<e xmlns="urn:main" |/>', 'xmlns:ns1="urn:x" ns1:one', 'xmlns:ns1="urn:x" ns1:two', 'xmlns:ns2="urn:y" ns2:three'],
    ["declared on a sibling", '<e xmlns="urn:main"><e xmlns:x="urn:x"/><e |/></e>', 'xmlns:ns1="urn:x" ns1:one', 'xmlns:ns1="urn:x" ns1:two', 'xmlns:ns2="urn:y" ns2:three'],
    ["the default namespace", '<m:e xmlns:m="urn:main" xmlns="urn:x" |/>', 'xmlns:ns1="urn:x" ns1:one', 'xmlns:ns1="urn:x" ns1:two', 'xmlns:ns2="urn:y" ns2:three'],
    ["redeclared", '<e xmlns="urn:main" xmlns:x="urn:x"><e xmlns:x="urn:y" |/></e>', 'xmlns:ns1="urn:x" ns1:one', 'xmlns:ns1="urn:x" ns1:two', "x:three"],
    ["next to one that was added before", '<e xmlns="urn:main" xmlns:ns1="urn:x" ns1:one="" |/>', undefined, "ns1:two", 'xmlns:ns2="urn:y" ns2:three'],
  ]) {
    test(`prefixes attributes whose namespace is ${label}`, async () => {
      const expected = [one, two, three].filter((a) => a).map((a) => `${a}="$0"`).sort();
      assert.deepStrictEqual(await suggestAt(marked!, "attributes.rng"), expected);
    });
  }

  test("suggests the values of a prefixed attribute", async () => {
    for (const tag of ['<a xmlns="urn:main" xml:space="|"/>', '<a xmlns="urn:main" n="1" xml:space="|" rend="x"/>']) {
      assert.deepStrictEqual(await suggestAt(tag), ["default", "preserve"], tag);
    }
  });

  test("suggests xml:ids for each reference in a list", async () => {
    const at = (value: string) => suggestAt(`<a xmlns="urn:main" xml:id="i" rend=${value}/>`);
    for (const value of ['"#|"', '"#i #|"', '"http://example.org #|"', "'#i #|'"]) {
      assert.deepStrictEqual(await at(value), ["#i"], value);
    }
    assert.deepStrictEqual(await at('"http://example.org/doc#|"'), [], "a reference to another document");
  });

  test("suggests an element once in mixed content", async () => {
    assert.deepStrictEqual(await suggestAt('<b xmlns="urn:main"><|</b>'), ["c>$0</c>"]);
  });

  test("suggests nothing after the root element", async () => {
    assert.deepStrictEqual(await suggestAt('<a xmlns="urn:main"/>\n<|'), []);
  });

  test("suggests attributes in a start tag, but not in an attribute value", async () => {
    assert.deepStrictEqual(await suggestAt('<a xmlns="urn:main" |></a>'), ['n="$0"', 'rend="$0"', 'xml:id="$0"', 'xml:space="$0"']);
    assert.deepStrictEqual(await suggestAt('<a xmlns="urn:main" n="x > y" |></a>'), ['rend="$0"', 'xml:id="$0"', 'xml:space="$0"']);
    assert.deepStrictEqual(await suggestAt('<a xmlns="urn:main" rend="bold |"></a>'), []);
    assert.deepStrictEqual(await suggestAt(`<a xmlns="urn:main" rend='bold |'></a>`), []);
  });
});

suite("truncate", () => {
  test("shorter than limit → unchanged", () => {
    assert.strictEqual(truncate("hello", 10), "hello");
  });
  test("exactly at limit → unchanged", () => {
    assert.strictEqual(truncate("hello", 5), "hello");
  });
  test("longer than limit → ellipsis", () => {
    assert.strictEqual(truncate("hello world", 6), "hello…");
  });
  test("empty string → empty string", () => {
    assert.strictEqual(truncate("", 5), "");
  });
});
