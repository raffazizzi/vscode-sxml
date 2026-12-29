import { findLinkProblem, locateSchema, locateSchematron } from "../services/locate";
import { resolveXIncludes } from "../services/xinclude";
import { convertRNGToPattern, DefaultNameResolver } from "salve-annos";
import { SaxesParser } from "@salve-iterum/saxes";
import { isRemote, readText } from "../utils/resources";
import { Range, Uri, window } from "vscode";

import type { SourceSegment, StoredGrammar, StoredSchematron } from "../types";
import type { Grammar } from "salve-annos";
import type { TextDocument } from "vscode";

function loadFailure(url: string): string {
  let path = new URL(url).pathname;
  let shown = url;
  try {
    const uri = Uri.parse(url);
    path = uri.path;
    shown = uri.toString(true); // Doesn't encode, so that it is easier to read.
  } catch {
    // VS Code refuses some URLs, such as file:////x. They are shown as they are.
  }
  // The file name comes first because VS Code cuts long messages to one line.
  // Brackets are encoded because VS Code makes links of [text](command:...), and the URL may come from anyone.
  return `Could not load RELAX NG schema ${path.split("/").pop()} (${shown})`.replace(/[[\]]/g, encodeURIComponent);
}

export class XMLDocumentManager {
  private document?: TextDocument;
  private storedGrammar: StoredGrammar = {};
  private storedSchematron: StoredSchematron = {};
  private segments: SourceSegment[] = [];
  private linkProblem?: string;
  public documentText: string = "";
  /** The last message about Schematron rules that could not be used, until they work again. */
  public schematronFailure?: string;
  public parser?: SaxesParser;
  public nameResolver?: DefaultNameResolver;

  private async setFullDocumentText() {
    // resolve XIncludes (NB the function checks settings to decide whether to actually resolve or not).
    if (this.document) {
      const segments: SourceSegment[] = [];
      this.documentText = await resolveXIncludes(this.document.getText(), this.document.uri.toString(), 0, segments);
      this.segments = segments;
    }
  }

  /** Where an offset in the document ends up in documentText, which has XIncludes resolved. */
  public toResolvedOffset(offset: number): number {
    let shift = 0;
    for (const { from, to } of this.segments) {
      if (from <= offset) shift = to - from;
    }
    return offset + shift;
  }

  /** Where a range of documentText is in the document. Anything from an XInclude is placed on its element. */
  public toDocumentRange(start: number, end: number): Range | undefined {
    if (!this.document) return;
    let segment: SourceSegment = { from: 0, to: 0, length: Infinity };
    let next: SourceSegment | undefined;
    for (const s of this.segments) {
      if (s.to > start) {
        next = s;
        break;
      }
      segment = s;
    }
    const shift = segment.from - segment.to;
    // The include's element is what was left out between two segments.
    const [from, to] = next && start >= segment.to + segment.length
      ? [segment.from + segment.length, next.from]
      : [start + shift, end + shift];
    return new Range(this.document.positionAt(from), this.document.positionAt(to));
  }

  // One message is enough until the problem changes, as the document is checked at each typing pause.
  private reportLinkProblem(): void {
    const problem = this.document && findLinkProblem(this.document.getText());
    if (problem && problem !== this.linkProblem) window.showInformationMessage(problem);
    this.linkProblem = problem;
  }

  private async loadGrammar(): Promise<void> {
    const uri = this.document && locateSchema(this.document);
    if (!uri) {
      this.storedGrammar = {};
      return;
    }

    const stored = this.storedGrammar;
    if (stored.uri === uri && stored.grammar && !(await this.hasChanged(stored.sources))) return;

    console.log(`Schema changed or new. Compiling grammar for ${uri}`);
    // Every file the schema is made of, so that changes to included ones are noticed too.
    const sources = new Map<string, string>();
    let unreadable: string | undefined;
    try {
      const { pattern, schemaText } = await convertRNGToPattern(new URL(uri), {
        // salve's own loader can't read from VS Code's file systems.
        resourceLoader: {
          load: async (url: URL) => {
            const text = await readText(url.toString()).catch((err) => {
              unreadable = url.toString();
              throw err;
            });
            sources.set(url.toString(), text);
            return { url, getText: async () => text };
          }
        }
      } as any);
      this.storedGrammar = { uri, grammar: pattern, rawText: schemaText, sources };
    } catch (err) {
      console.log(err);
      const failure = unreadable ? loadFailure(unreadable) : "Could not parse RELAX NG schema.";
      // It is tried again at each validation, but one message is enough until the reason changes.
      if (this.storedGrammar.uri !== uri || this.storedGrammar.failure !== failure) {
        window.showInformationMessage(failure);
      }
      this.storedGrammar = { uri, failure };
    }
  }

  // Schemas from the web are not checked: the validate command and reopening the document reload them.
  private async hasChanged(sources: Map<string, string> = new Map()): Promise<boolean> {
    const checks = Array.from(sources, async ([uri, text]) => {
      if (isRemote(uri)) return false;
      return (await readText(uri).catch(() => undefined)) !== text;
    });
    return (await Promise.all(checks)).includes(true);
  }

  private async loadSchematron(): Promise<void> {
    const found = this.document && locateSchematron(this.document, this.storedGrammar.uri);
    if (!found?.uri) {
      this.storedSchematron = {};
      return;
    }
    const { uri, embedded } = found;
    if (embedded) {
      this.storedSchematron = { uri, embedded, rawText: this.storedGrammar.rawText };
      return;
    }

    const stored = this.storedSchematron;
    const same = stored.uri === uri && !stored.embedded;
    if (same && stored.rawText && isRemote(uri)) return;

    let rawText: string | undefined;
    try {
      rawText = await readText(uri);
    } catch (err) {
      console.log(err);
      if (!same || stored.rawText) {
        window.showInformationMessage("Could not fetch schematron from URL.");
      }
    }
    this.storedSchematron = { uri, embedded, rawText };
  }

  // The getters return what the last updateDocument() loaded.
  public getGrammar(): Grammar | undefined {
    return this.storedGrammar.grammar;
  }

  /** The document has a schema, but it could not be loaded. */
  public get schemaFailed(): boolean {
    return Boolean(this.storedGrammar.uri) && !this.storedGrammar.grammar;
  }

  public getSchematron(): StoredSchematron {
    return this.storedSchematron;
  }

  public async updateDocument(document: TextDocument): Promise<void> {
    this.document = document;

    this.parser = new SaxesParser({ xmlns: true, position: true });
    this.nameResolver = new DefaultNameResolver();
    
    this.reportLinkProblem();
    await this.setFullDocumentText();
    await this.loadGrammar();
    await this.loadSchematron();
  }

}
