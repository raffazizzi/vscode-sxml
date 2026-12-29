import * as assert from "assert";
import { readFileSync } from "fs";
import { createServer } from "http";
import type { AddressInfo } from "net";
import * as path from "path";
import * as vscode from "vscode";
import * as sxml from "../extension";

const testFolderLocation = "../../src/test/fixtures/";
const samplesProvider = class implements vscode.TextDocumentContentProvider {
	provideTextDocumentContent(uri: vscode.Uri): string {
		switch (uri.toString()) {
			case "sxml:rnguri":
				return `<?xml version="1.0" encoding="UTF-8"?>
					<?xml-model schematypens="http://relaxng.org/ns/structure/1.0" type="application/xml" href="test.rng"?>
					<root/>`;
			case "sxml:rnguri_any":
				return `<?xml version="1.0" encoding="UTF-8"?>
					<?xml-model href="test.rng" schematypens="http://relaxng.org/ns/structure/1.0" type="application/xml"?>
					<root/>`;
			default:
				return "";
		}
  }
};
vscode.workspace.registerTextDocumentContentProvider("sxml", new samplesProvider());

let context: vscode.ExtensionContext;

suite("Scholarly XML Test Suite", async () => {
	vscode.window.showInformationMessage("Starting all tests.");

  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension('raffazizzi.sxml');
    assert.ok(ext, 'Extension not found');
    context = await ext.activate();   // <-- triggers activate(context)
    console.log(context);
  });

	test("Validate a simple XML file with simple schema", async () => {
		// open file
		const uri = vscode.Uri.file(
		  path.join(__dirname, testFolderLocation, "test.xml")
		);
		const document = await vscode.workspace.openTextDocument(uri);
		await vscode.window.showTextDocument(document);

    
		await vscode.commands.executeCommand("sxml.validate").then( async () => {
      await sleep(1000);
			const ctx = context;
			const diagnostics = ctx.subscriptions[0] as vscode.DiagnosticCollection;
			assert.equal(diagnostics.get(uri)?.length, 0);
		});
	})

	test("Validate a complex XML file with complex schema", async () => {
		const fixture = (name: string) => readFileSync(path.join(__dirname, testFolderLocation, name), "utf8");
		// The schema is loaded from the TEI site, to test that and its current version. On GitHub
		// it is served locally instead, so that the test doesn't depend on reaching the site.
		const server = process.env.CI
			? createServer((_req, res) => res.end(fixture("tei_all.rng"))).listen(0, "127.0.0.1")
			: undefined;
		try {
			let content = fixture("tei_all.xml");
			if (server) {
				await new Promise((resolve) => server.once("listening", resolve));
				const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tei_all.rng`;
				content = content.replace(/https:[^"]*\/tei_all\.rng/g, local);
				assert.ok(content.includes(local), "the schema link was not replaced");
			}
			const { document } = await show(content);
			await vscode.commands.executeCommand("sxml.validate");
			const diagnostics = context.subscriptions[0] as vscode.DiagnosticCollection;
			// expect errors
			const d = await waitForDiagnostics(diagnostics, document.uri);
			assert.ok(d.length > 0);
		} finally {
			server?.close();
		}
	}).timeout(30000);

	// Collects status bar and information messages while fn runs.
	async function recordMessages(fn: (status: string[], popups: string[]) => Promise<void>) {
		const status: string[] = [];
		const popups: string[] = [];
		const { setStatusBarMessage, showInformationMessage } = vscode.window;
		(vscode.window as any).setStatusBarMessage = (msg: string) => { status.push(msg); };
		(vscode.window as any).showInformationMessage = async (msg: string) => { popups.push(msg); };
		try {
			await fn(status, popups);
		} finally {
			Object.assign(vscode.window, { setStatusBarMessage, showInformationMessage });
		}
	}

	async function show(content: string): Promise<vscode.TextEditor> {
		const document = await vscode.workspace.openTextDocument({ language: "xml", content });
		return vscode.window.showTextDocument(document);
	}

	test("Status bar says so when Schematron could not run", () => recordMessages(async (status) => {
		await show(`<?xml-model href="file:///does-not-exist.sch" schematypens="http://purl.oclc.org/dsdl/schematron"?>\n<root/>`);
		await vscode.commands.executeCommand("sxml.validate");
		await waitFor(() => status.some(m => m.includes("could not run")));
		assert.strictEqual(status[status.length - 1], "$(warning) XML is well formed. Schematron could not run");
	})).timeout(15000);

	test("Schematron doesn't run when the document is not well-formed", () => recordMessages(async (status) => {
		const sch = vscode.Uri.file(path.join(__dirname, testFolderLocation, "schtest.sch"));
		await show(`<?xml-model href="${sch}" schematypens="http://purl.oclc.org/dsdl/schematron"?>\n<root><a></root>`);
		await vscode.commands.executeCommand("sxml.validate");
		await waitFor(() => status.some(m => m.includes("not well formed")));
		assert.strictEqual(status[status.length - 1], "$(error) XML is not well formed");
	})).timeout(15000);

	test("Status bar doesn't say valid when there is no schema, or it could not be loaded", () => recordMessages(async (status, popups) => {
		await show("<root/>");
		await vscode.commands.executeCommand("sxml.validate");
		await waitFor(() => status.some(m => m.includes("No RELAX NG schema")));
		assert.strictEqual(status[status.length - 1], "$(check) XML is well formed. No RELAX NG schema");

		status.length = 0;
		await show(`<?xml-model href="file:///does-not-exist.rng" schematypens="http://relaxng.org/ns/structure/1.0"?>\n<root/>`);
		await vscode.commands.executeCommand("sxml.validate");
		await waitFor(() => status.some(m => m.includes("could not be loaded")));
		assert.strictEqual(status[status.length - 1], "$(error) RELAX NG schema could not be loaded");
		assert.deepStrictEqual(popups, ["Could not load RELAX NG schema does-not-exist.rng (file:///does-not-exist.rng)"]);

		status.length = popups.length = 0;
		const notASchema = vscode.Uri.file(path.join(__dirname, testFolderLocation, "xi2.xml"));
		await show(`<?xml-model href="${notASchema}" schematypens="http://relaxng.org/ns/structure/1.0"?>\n<root/>`);
		await vscode.commands.executeCommand("sxml.validate");
		await waitFor(() => status.some(m => m.includes("could not be loaded")));
		assert.deepStrictEqual(popups, ["Could not parse RELAX NG schema."]);
	})).timeout(15000);

	test("Status bar keeps the active document's status when another one finishes", () => recordMessages(async (status) => {
		const sch = vscode.Uri.file(path.join(__dirname, testFolderLocation, "schtest.sch"));
		const other = await show(`<?xml-model href="${sch}" schematypens="http://purl.oclc.org/dsdl/schematron"?>\n<p xmlns="http://www.tei-c.org/ns/1.0" prev="#none"/>`);
		await vscode.commands.executeCommand("sxml.validate");
		await show("<root/>");
		await vscode.commands.executeCommand("sxml.validate");
		// Schematron errors are reported for the first document, which is no longer active.
		await waitFor(() => vscode.languages.getDiagnostics(other.document.uri).length > 0);
		await waitFor(() => status.some(m => m.includes("No RELAX NG schema")));
		assert.strictEqual(status[status.length - 1], "$(check) XML is well formed. No RELAX NG schema");
	})).timeout(20000);

	test("Schematron from the web is only downloaded once", async () => {
		let requests = 0;
		const server = createServer((_req, res) => {
			requests++;
			res.end(`<schema xmlns="http://purl.oclc.org/dsdl/schematron" queryBinding="xslt2"><pattern><rule context="/*"><assert test="@ok">not ok</assert></rule></pattern></schema>`);
		}).listen(0, "127.0.0.1");
		await new Promise((resolve) => server.once("listening", resolve));
		try {
			const { port } = server.address() as AddressInfo;
			const editor = await show(`<?xml-model href="http://127.0.0.1:${port}/a.sch" schematypens="http://purl.oclc.org/dsdl/schematron"?>\n<root/>`);
			const errors = () => vscode.languages.getDiagnostics(editor.document.uri).length;
			await vscode.commands.executeCommand("sxml.validate");
			await waitFor(() => errors() === 1);
			// Edits to untitled documents don't trigger validation, but suggestions load the same things.
			await editor.edit((edit) => edit.insert(new vscode.Position(1, 5), " "));
			await vscode.commands.executeCommand("vscode.executeCompletionItemProvider", editor.document.uri, new vscode.Position(1, 6), " ");
			assert.strictEqual(requests, 1);
		} finally {
			server.close();
		}
	}).timeout(20000);

	test("Schematron errors after an XInclude are on the right line", async () => {
		const [sch, included] = ["schtest.sch", "xi.xml"].map(f => vscode.Uri.file(path.join(__dirname, testFolderLocation, f)));
		const { document } = await show(`<?xml-model href="${sch}" schematypens="http://purl.oclc.org/dsdl/schematron"?>
<root xmlns:xi="http://www.w3.org/2001/XInclude">
<xi:include href="${included}"/>
<p xmlns="http://www.tei-c.org/ns/1.0" prev="#none"/>
</root>`);
		await vscode.commands.executeCommand("sxml.validate");
		await waitFor(() => vscode.languages.getDiagnostics(document.uri).length > 0);
		for (const { range } of vscode.languages.getDiagnostics(document.uri)) {
			assert.strictEqual(document.getText(range), 'prev="#none"');
		}
	}).timeout(20000);

	test("Schematron errors on text, comments and instructions are on the element around them", async () => {
		const sch = vscode.Uri.file(path.join(__dirname, testFolderLocation, "node-types.sch"));
		const { document } = await show(`<?xml-model href="${sch}" schematypens="http://purl.oclc.org/dsdl/schematron"?>
<root><a>x</a><b><!-- x --></b><c><?pi x?></c><d n="1"/></root>`);
		await vscode.commands.executeCommand("sxml.validate");
		await waitFor(() => vscode.languages.getDiagnostics(document.uri).length > 0);
		const errors = vscode.languages.getDiagnostics(document.uri).map(d => `${d.message}: ${document.getText(d.range)}`);
		assert.deepStrictEqual(errors.sort(), ['attribute: n="1"', "comment: b", "instruction: c", "text: a"]);
	}).timeout(20000);

	test("ODD files open as XML", async () => {
		const uri = vscode.Uri.file(path.join(__dirname, testFolderLocation, "test.odd"));
		assert.strictEqual((await vscode.workspace.openTextDocument(uri)).languageId, "xml");
	});

	test("Editing features work in a language added to the settings", async () => {
		const uri = vscode.Uri.file(path.join(__dirname, testFolderLocation, "added-language.xsl"));
		const document = await vscode.workspace.openTextDocument(uri);
		assert.strictEqual(document.languageId, "xsl");
		const inChild = document.positionAt(document.getText().indexOf("child") + 1);

		const edits = await vscode.commands.executeCommand<vscode.TextEdit[]>("vscode.executeFormatDocumentProvider", uri, { tabSize: 2, insertSpaces: true });
		assert.ok(edits?.length, "formatting");

		const linked = await vscode.commands.executeCommand<{ ranges: unknown[] }>("_executeLinkedEditingProvider", uri, inChild);
		assert.strictEqual(linked?.ranges.length, 2, "tag renaming");

		const [selection] = await vscode.commands.executeCommand<vscode.SelectionRange[]>("vscode.executeSelectionRangeProvider", uri, [inChild]);
		const selected: string[] = [];
		for (let s: vscode.SelectionRange | undefined = selection; s; s = s.parent) selected.push(document.getText(s.range));
		assert.ok(selected.includes("<child><a>x</a></child>"), "expand selection");
	});

	test("Accepting an xml:id suggestion completes the reference being typed", async () => {
		for (const before of ["", "#target "]) {
			const editor = await show(`<r><p xml:id="target"/>\n<p corresp="${before}"/></r>`);
			const end = new vscode.Position(1, `<p corresp="${before}`.length);
			editor.selection = new vscode.Selection(end, end);
			await vscode.commands.executeCommand("type", { text: "#" });
			const line = () => editor.document.lineAt(1).text;
			const typed = line();
			// Does nothing until the suggestions are shown.
			for (let i = 0; i < 40 && line() === typed; i++) {
				await sleep(100);
				await vscode.commands.executeCommand("acceptSelectedSuggestion");
			}
			assert.strictEqual(line(), `<p corresp="${before}#target"/></r>`);
		}
	}).timeout(15000);

	test("Accepting an element or attribute places the cursor inside it, and suggests the attribute's values", async () => {
		const rng = vscode.Uri.file(path.join(__dirname, testFolderLocation, "suggestions.rng"));
		// "|" marks the cursor. Each item after the first is the line after accepting a suggestion.
		for (const [before, typed, ...after] of [
			["<r>|</r>", "<", '<r><child xmlns="urn:a$1b">|</child></r>'],
			["<r|></r>", " ", '<r kind="|"></r>', '<r kind="one|"></r>'],
		]) {
			const editor = await show(`<?xml-model href="${rng}" schematypens="http://relaxng.org/ns/structure/1.0"?>\n${before.replace("|", "")}`);
			const start = new vscode.Position(1, before.indexOf("|"));
			editor.selection = new vscode.Selection(start, start);
			const line = () => editor.document.lineAt(1).text;
			const marked = () => line().slice(0, editor.selection.active.character) + "|" + line().slice(editor.selection.active.character);
			await vscode.commands.executeCommand("type", { text: typed });
			for (const expected of after) {
				const previous = line();
				// Does nothing until the suggestions are shown.
				for (let i = 0; i < 40 && line() === previous; i++) {
					await sleep(100);
					await vscode.commands.executeCommand("acceptSelectedSuggestion");
				}
				await waitFor(() => marked() === expected, 2000).catch(() => undefined);
				assert.strictEqual(marked(), expected);
			}
		}
	}).timeout(20000);

	test("Wrapping a selection offers the elements the schema allows", async () => {
		const rng = vscode.Uri.file(path.join(__dirname, testFolderLocation, "suggestions.rng"));
		const editor = await show(`<?xml-model href="${rng}" schematypens="http://relaxng.org/ns/structure/1.0"?>\n<r>x</r>`);
		editor.selection = new vscode.Selection(1, 3, 1, 4);
		const line = () => editor.document.lineAt(1).text;
		const wrapped = vscode.commands.executeCommand("sxml.wrapWithEl");
		// Does nothing until the list is shown.
		for (let i = 0; i < 40 && line() === "<r>x</r>"; i++) {
			await sleep(100);
			await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
		}
		assert.strictEqual(line(), '<r><child xmlns="urn:a$1b">x</child></r>');
		await wrapped;
	}).timeout(10000);

	test("Errors are removed when the file is closed", async () => {
		const uri = vscode.Uri.file(path.join(__dirname, testFolderLocation, "rng_invalid.xml"));
		// openTextDocument would keep the document open for a while after its editor is closed.
		await vscode.commands.executeCommand("vscode.open", uri);
		await waitFor(() => vscode.languages.getDiagnostics(uri).length > 0);
		await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
		await waitFor(() => vscode.languages.getDiagnostics(uri).length === 0);
	}).timeout(20000);
});

async function waitFor(done: () => boolean, timeoutMs = 9000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!done()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${done}`);
		await sleep(50);
	}
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms);
  });
}

// sxml.validate does not await validation, and the TEI schema is fetched over the
// network and compiled by salve, so there is no fixed delay that is both fast and
// reliable. Poll until diagnostics land, and fail with a useful message if they don't.
async function waitForDiagnostics(
  diagnostics: vscode.DiagnosticCollection,
  uri: vscode.Uri,
  timeoutMs = 25000,
): Promise<readonly vscode.Diagnostic[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const d = diagnostics.get(uri);
    if (d && d.length > 0) {
      return d;
    }
    await sleep(250);
  }
  throw new Error(
    `no diagnostics reported for ${uri.fsPath} within ${timeoutMs}ms`
  );
}