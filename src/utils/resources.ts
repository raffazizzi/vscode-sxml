import { Uri, window, workspace } from "vscode";

/**
 * Resolves a schema (or XInclude) reference to an absolute URL, against baseUri or the active editor.
 * Returns undefined if the reference is relative and there is nothing to resolve it against.
 */
export function normalizeSchemaUrl(schemaURL: string, baseUri?: string): string | undefined {
  // A Windows drive path (C:\x.rng) would otherwise parse as a URL with the scheme "c:".
  if (/^[a-z]:[\\/]/i.test(schemaURL)) return Uri.file(schemaURL).toString();
  try {
    const base = baseUri ?? window.activeTextEditor?.document.uri.toString();
    return new URL(schemaURL.replace(/\\/g, "/"), base).toString();
  } catch {
    return undefined;
  }
}

export function isRemote(uri: string): boolean {
  return /^https?:/.test(uri);
}

/** Reads a text file from the web, or through VS Code (which includes unsaved edits). */
export async function readText(uri: string): Promise<string> {
  if (isRemote(uri)) {
    const response = await fetch(uri);
    if (!response.ok) throw new Error(`Failed to fetch ${uri}: ${response.statusText}`);
    return response.text();
  }
  return (await workspace.openTextDocument(Uri.parse(uri))).getText();
}
