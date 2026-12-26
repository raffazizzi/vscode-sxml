import * as assert from "assert";
import * as path from "path";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { CancellationTokenSource, CompletionTriggerKind, Uri, workspace } from "vscode";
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
      <define name="a"><element name="a"><optional><attribute name="n" ns=""/></optional><optional><attribute name="rend" ns=""/></optional></element></define>
      <define name="b"><element name="b"><zeroOrMore><choice><text/><element name="c"><empty/></element></choice></zeroOrMore></element></define>
    </grammar>`;
  let dir: string;
  suiteSetup(() => {
    dir = mkdtempSync(path.join(tmpdir(), "sxml-"));
    writeFileSync(path.join(dir, "choice.rng"), rng);
  });
  suiteTeardown(() => rmSync(dir, { recursive: true }));

  // "|" marks the cursor, just after the trigger character.
  async function suggestAt(marked: string) {
    const pi = `<?xml-model href="${Uri.file(path.join(dir, "choice.rng"))}" schematypens="http://relaxng.org/ns/structure/1.0"?>\n`;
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
    return items.map((i) => String(i.insertText)).sort();
  }

  test("suggests every root element the schema allows, with its namespace", async () => {
    assert.deepStrictEqual(await suggestAt("<|"), [
      'a xmlns="urn:main"></a>',
      'b xmlns="urn:main"></b>',
    ]);
  });

  test("suggests an element once in mixed content", async () => {
    assert.deepStrictEqual(await suggestAt('<b xmlns="urn:main"><|</b>'), ["c></c>"]);
  });

  test("suggests nothing after the root element", async () => {
    assert.deepStrictEqual(await suggestAt('<a xmlns="urn:main"/>\n<|'), []);
  });

  test("suggests attributes in a start tag, but not in an attribute value", async () => {
    assert.deepStrictEqual(await suggestAt('<a xmlns="urn:main" |></a>'), ['n=""', 'rend=""']);
    assert.deepStrictEqual(await suggestAt('<a xmlns="urn:main" n="x > y" |></a>'), ['rend=""']);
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
