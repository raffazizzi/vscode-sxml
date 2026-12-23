import * as assert from "assert";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Uri, WorkspaceEdit, Range, workspace } from "vscode";
import { RELAXNG_NS, SCHEMATRON_NS } from "../constants";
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
