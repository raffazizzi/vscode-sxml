import * as vscode from "vscode";

// Node's "assert" is not available in the browser; this is all the tests need.
function ok(value: unknown, message: string): asserts value {
  if (!value) {
    throw new Error(message);
  }
}

// The test-web script mounts src/test/fixtures as the workspace folder.
function fixture(name: string): vscode.Uri {
  const folder = vscode.workspace.workspaceFolders?.[0];
  ok(folder, "Expected src/test/fixtures to be open as the workspace folder.");
  return vscode.Uri.joinPath(folder.uri, name);
}

async function waitForDiagnostics(
  uri: vscode.Uri,
  done: (diagnostics: vscode.Diagnostic[]) => boolean,
  timeoutMs = 45000
): Promise<vscode.Diagnostic[]> {
  const deadline = Date.now() + timeoutMs;
  let diagnostics = vscode.languages.getDiagnostics(uri);
  while (!done(diagnostics) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    diagnostics = vscode.languages.getDiagnostics(uri);
  }
  return diagnostics;
}

async function openAndValidate(name: string): Promise<vscode.Uri> {
  const uri = fixture(name);
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand("sxml.validate");
  return uri;
}

suite("Scholarly XML web extension", () => {
  test("activates in the web extension host", async () => {
    await openAndValidate("test.xml");
    const extension = vscode.extensions.getExtension("raffazizzi.sxml");
    ok(extension, "Extension raffazizzi.sxml not found.");
    ok(extension.isActive, "Extension is not active.");
  });

  test("validates against a RelaxNG schema loaded through workspace.fs", async () => {
    // rng_invalid.xml refers to test.rng by a relative path and has an element the schema does not allow.
    const uri = await openAndValidate("rng_invalid.xml");
    const diagnostics = await waitForDiagnostics(uri, (d) => d.length > 0);
    ok(diagnostics.length > 0, "Expected RelaxNG errors for rng_invalid.xml.");
    ok(
      diagnostics.some((d) => d.message.includes("phone")),
      diagnostics.map((d) => d.message).join("\n")
    );
  });

  test("runs Schematron in a Web Worker and reports its errors", async () => {
    const uri = await openAndValidate("schtest.xml");
    // Same count as the desktop worker for this fixture.
    const diagnostics = await waitForDiagnostics(uri, (d) => d.length === 7);
    ok(diagnostics.length === 7, `Expected 7 Schematron errors, got ${diagnostics.length}:\n` + diagnostics.map((d) => d.message).join("\n"));
  });
});
