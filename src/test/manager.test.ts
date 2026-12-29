import * as assert from "assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Uri, WorkspaceEdit, Range, window, workspace } from "vscode";
import { ERR_VALID, RELAXNG_NS, SCHEMATRON_NS } from "../constants";
import { XMLDocumentManager } from "../core/XMLDocumentManager";
import { validateDocument } from "../services/validate";

suite("XMLDocumentManager", () => {
  let dir: string;
  setup(() => {
    dir = mkdtempSync(join(tmpdir(), "sxml-"));
  });
  teardown(() => rmSync(dir, { recursive: true }));

  function write(name: string, text: string): string {
    const path = join(dir, name);
    writeFileSync(path, text);
    return Uri.file(path).toString();
  }

  async function replaceAll(uri: string, text: string) {
    const document = await workspace.openTextDocument(Uri.parse(uri));
    const edit = new WorkspaceEdit();
    edit.replace(document.uri, new Range(0, 0, document.lineCount, 0), text);
    await workspace.applyEdit(edit);
    await document.save();
  }

  test("notices changes to the schema, and to the files it includes", async () => {
    const main = (extra: string) =>
      `<grammar xmlns="${RELAXNG_NS}"><include href="part.rng"/><start><element name="root"><ref name="content"/>${extra}</element></start></grammar>`;
    const part = (name: string) =>
      `<grammar xmlns="${RELAXNG_NS}"><define name="content"><element name="${name}"><empty/></element></define></grammar>`;
    const partUri = write("part.rng", part("a"));
    const mainUri = write("main.rng", main(""));

    const document = await workspace.openTextDocument({
      language: "xml",
      content: `<?xml-model href="${mainUri}" schematypens="${RELAXNG_NS}"?><root><a/></root>`,
    });
    const manager = new XMLDocumentManager();
    const errors = async () => {
      await manager.updateDocument(document);
      const result = await validateDocument(manager, new AbortController().signal);
      return result!.errorCount;
    };

    assert.strictEqual(await errors(), 0);
    const compiled = manager.getGrammar();
    assert.strictEqual(await errors(), 0);
    assert.strictEqual(manager.getGrammar(), compiled, "an unchanged schema is not compiled again");

    await replaceAll(partUri, part("b"));
    assert.notStrictEqual(await errors(), 0, "change to the included file");
    await replaceAll(partUri, part("a"));
    assert.strictEqual(await errors(), 0);
    await replaceAll(mainUri, main('<attribute name="required"/>'));
    assert.notStrictEqual(await errors(), 0, "change to the schema itself");
  });

  test("says why a schema fails once, and again when the reason changes", async () => {
    const mainUri = write("main.rng", `<grammar xmlns="${RELAXNG_NS}"><include href="pärt.rng"/></grammar>`);
    const document = await workspace.openTextDocument({
      language: "xml",
      content: `<?xml-model href="${mainUri}" schematypens="${RELAXNG_NS}"?><root/>`,
    });
    const manager = new XMLDocumentManager();
    const popups: string[] = [];
    const { showInformationMessage } = window;
    (window as any).showInformationMessage = async (msg: string) => { popups.push(msg); };
    try {
      await manager.updateDocument(document);
      await manager.updateDocument(document);
      const missing = `Could not load RELAX NG schema pärt.rng (${Uri.parse(mainUri).toString(true).replace("main.rng", "pärt.rng")})`;
      assert.deepStrictEqual(popups, [missing]);

      write("pärt.rng", "<not-a-schema/>");
      await manager.updateDocument(document);
      await manager.updateDocument(document);
      assert.deepStrictEqual(popups, [missing, "Could not parse RELAX NG schema."]);
    } finally {
      Object.assign(window, { showInformationMessage });
    }
  });

  test("a schema link can't put a command link in the message about it", async () => {
    // VS Code makes links of [text](command:...) in messages, and runs the command when they are clicked.
    const link = /\[[^\]]+\]\((?:https?:\/\/|command:|file:)[^)\s]+/i;
    const popups: string[] = [];
    const { showInformationMessage } = window;
    (window as any).showInformationMessage = async (msg: string) => { popups.push(msg); };
    try {
      for (const name of ["%5BShow%20details%5D", "[Show%20details]"]) {
        const document = await workspace.openTextDocument({
          language: "xml",
          content: `<?xml-model href="${Uri.file(dir)}/${name}(command:workbench.action.closeWindow)" schematypens="${RELAXNG_NS}"?><root/>`,
        });
        await new XMLDocumentManager().updateDocument(document);
      }
    } finally {
      Object.assign(window, { showInformationMessage });
    }
    assert.strictEqual(popups.length, 2);
    assert.deepStrictEqual(popups.filter((msg) => link.test(msg)), []);
  });

  test("names an included schema whose URL VS Code refuses", async () => {
    // Uri.parse throws on four slashes, and salve passes the href on as it is.
    const mainUri = write("main.rng", `<grammar xmlns="${RELAXNG_NS}"><include href="file:////server/share/part.rng"/></grammar>`);
    const document = await workspace.openTextDocument({
      language: "xml",
      content: `<?xml-model href="${mainUri}" schematypens="${RELAXNG_NS}"?><root/>`,
    });
    const popups: string[] = [];
    const { showInformationMessage } = window;
    (window as any).showInformationMessage = async (msg: string) => { popups.push(msg); };
    try {
      await new XMLDocumentManager().updateDocument(document);
    } finally {
      Object.assign(window, { showInformationMessage });
    }
    assert.strictEqual(popups.length, 1);
    assert.match(popups[0], /^Could not load RELAX NG schema.*part\.rng/);
  });

  test("says what an xml-model lacks once, and again when that changes", async () => {
    const manager = new XMLDocumentManager();
    const popups: string[] = [];
    const { showInformationMessage } = window;
    (window as any).showInformationMessage = async (msg: string) => { popups.push(msg); };
    try {
      for (const atts of [`schematypens="${RELAXNG_NS}"`, 'href="test.rng"']) {
        const document = await workspace.openTextDocument({ language: "xml", content: `<?xml-model ${atts}?><root/>` });
        await manager.updateDocument(document);
        await manager.updateDocument(document);
      }
    } finally {
      Object.assign(window, { showInformationMessage });
    }
    assert.deepStrictEqual(popups.map((msg) => msg.match(/needs an? (\w+)/)?.[1]), ["href", "schematypens"]);
  });

  suite("XIncludes", () => {
    const XI = 'xmlns:xi="http://www.w3.org/2001/XInclude"';

    // Validates main.xml, which is not in the active editor: hrefs must not depend on that.
    async function validate(...lines: string[]) {
      write("s.rng", `<grammar xmlns="${RELAXNG_NS}"><start><element name="root"><ref name="ps"/></element></start>
        <define name="ps"><zeroOrMore><choice><element name="p"><text/></element><element name="div"><ref name="ps"/></element><element name="list"><element name="p"><text/></element><element name="end"><empty/></element></element></choice></zeroOrMore></define></grammar>`);
      write("p.xml", "<p>\n\n</p>");
      const text = [`<?xml-model href="s.rng" schematypens="${RELAXNG_NS}"?><root ${XI}>`, ...lines, "</root>"].join("\n");
      const document = await workspace.openTextDocument(Uri.parse(write("main.xml", text)));
      const manager = new XMLDocumentManager();
      await manager.updateDocument(document);
      const result = await validateDocument(manager, new AbortController().signal);
      return {
        manager,
        document,
        errors: result!.diagnostics.map(d => `${d.range.start.line}: ${d.message.split(" —")[0]}`),
        result: result!,
      };
    }

    test("finds errors after an include with an xi:fallback", async () => {
      const { errors } = await validate(
        '<xi:include href="p.xml">', "<xi:fallback>", '<xi:include href="p.xml"/>', "</xi:fallback>", "</xi:include>", "<bad/>",
        '<xi:include', 'href="p.xml"/>', "<bad/>");
      assert.deepStrictEqual(errors, ["6: tag not allowed here", "9: tag not allowed here"]);
    });

    test("replaces an include with an end tag inside an included file", async () => {
      write("outer.xml", `<div ${XI}><p>once</p><xi:include href="p.xml"></xi:include></div>`);
      const { errors, manager } = await validate('<xi:include href="outer.xml"/>');
      assert.deepStrictEqual(errors, []);
      assert.strictEqual(manager.documentText.split("once").length, 2);
    });

    test("an incomplete element that contains an include is reported on its start tag", async () => {
      const { errors, result } = await validate("<list>", '<xi:include href="p.xml"/>', "</list>", "<bad/>");
      assert.deepStrictEqual(errors, ["1: tag required", "4: tag not allowed here"]);
      assert.strictEqual(result.errorType, ERR_VALID);
    });

    test("highlights the include that has the error, and the tag after an include on the same line", async () => {
      write("bad.xml", "<bad/>");
      const { result, document } = await validate('<xi:include href="p.xml"/><xi:include', 'href="bad.xml"/><bad/>');
      assert.deepStrictEqual(result.diagnostics.map(d => document.getText(d.range)), ['<xi:include\nhref="bad.xml"/>', "<bad/>"]);
    });

    test("a missing file is an error, on the line of its include", async () => {
      const { errors, result } = await validate('<xi:include href="p.xml"/>', "<p/>", '  <xi:include href="none.xml"/>');
      assert.deepStrictEqual(errors, ["3: none.xml: Could not resolve XInclude"]);
      assert.strictEqual(result.errorType, ERR_VALID);
      assert.strictEqual(result.errorCount, 1);
      assert.strictEqual(result.diagnostics[0].range.start.character, 2);
    });

    // The fixture is also for checking by eye: open it in VS Code to see these errors.
    test("names the file that each error is in, also after a nested include", async () => {
      const document = await workspace.openTextDocument(Uri.file(join(__dirname, "../../src/test/fixtures/test_xi.xml")));
      const manager = new XMLDocumentManager();
      await manager.updateDocument(document);
      const result = await validateDocument(manager, new AbortController().signal);
      const include = '<xi:include href="xi.xml"/>';
      assert.deepStrictEqual(result!.diagnostics.map(d => [d.range.start.line + 1, document.getText(d.range), d.message.trim()]), [
        [9, "<card>", 'tag required — "email"'],
        [12, include, 'xi2.xml: tag not allowed here — "error"'],
        [12, include, 'xi.xml: tag not allowed here — "place"'],
        [12, include, 'xi.xml: tag not allowed here — "occupation"'],
        [14, "<asd>", 'tag not allowed here — "asd"'],
      ]);
    });

    test("resolves hrefs against the file they are in", async () => {
      mkdirSync(join(dir, "sub"));
      write("sub/outer.xml", `<div ${XI}><xi:include href="inner.xml"/><xi:include href="none.xml"/></div>`);
      write("sub/inner.xml", "<p/>");
      const { errors } = await validate('<xi:include href="sub/outer.xml"/>');
      assert.deepStrictEqual(errors, ["1: none.xml: Could not resolve XInclude"]);
    });

    test("maps ranges of the resolved text back to the document", async () => {
      const { manager, document } = await validate('<p>a</p><xi:include href="p.xml"/><p>b</p>', "<p>c</p>");
      const map = (text: string) => {
        const start = manager.documentText.indexOf(text);
        return document.getText(manager.toDocumentRange(start, start + text.length));
      };
      for (const text of ["<root", "a</p>", "<p>b", "<p>c</p>"]) assert.strictEqual(map(text), text);
      assert.strictEqual(map("<p>\n\n"), '<xi:include href="p.xml"/>');
    });
  });

  test("follows the Schematron link when it changes back and forth", async () => {
    const a = write("a.sch", "rules A");
    const b = write("b.sch", "rules B");
    const manager = new XMLDocumentManager();
    const rules = async (href: string) => {
      const content = `<?xml-model href="${href}" schematypens="${SCHEMATRON_NS}"?><root/>`;
      await manager.updateDocument(await workspace.openTextDocument({ language: "xml", content }));
      return manager.getSchematron().rawText;
    };

    assert.strictEqual(await rules(a), "rules A");
    assert.strictEqual(await rules(b), "rules B");
    assert.strictEqual(await rules(a), "rules A");
  });
});
