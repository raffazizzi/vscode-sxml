import { Uri, workspace } from "vscode";

/**
 * Resolves a schema (or XInclude) reference to an absolute URL, against baseUri.
 * Returns undefined if the reference is relative and there is nothing to resolve it against.
 */
export function normalizeSchemaUrl(schemaURL: string, baseUri?: string): string | undefined {
  // A Windows drive path (C:\x.rng) would otherwise parse as a URL with the scheme "c:".
  if (/^[a-z]:[\\/]/i.test(schemaURL)) return Uri.file(schemaURL).toString();
  // Uri.parse refuses file:////x. On Windows x is the server of a network share, elsewhere a path from the root.
  const href = schemaURL.replace(/\\/g, "/");
  const fixed = href.replace(/^file:\/{4,}/i, process.platform === "win32" ? "file://" : "file:///");
  // Some servers can't be in a URL (server@SSL). Those links are kept as written: loading them fails, which is reported.
  for (const url of [fixed, href]) {
    try {
      return new URL(url, baseUri).toString();
    } catch {
      // Try the next one.
    }
  }
  return undefined;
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
