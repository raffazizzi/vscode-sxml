import { CompletionRequest } from "../constants";
import { CompletionItem, Range, SnippetString } from "vscode";

import type { XMLDocumentManager } from "../core/XMLDocumentManager";
import type { NSDef } from "../types";
import type { EnterStartTagEvent } from "salve-annos";
import type { SaxesTag, SaxesAttributeNS, SaxesAttributePlain } from "@salve-iterum/saxes";
import type {
  TextDocument,
  Position,
  CancellationToken,
  CompletionContext,
  CompletionItemProvider,
} from "vscode";

export function truncate(str: string, n: number){
  return (str.length > n) ? str.substring(0, n-1) + "…" : str;
}

/** Inserts the text with the cursor between its two parts. */
function around(before: string, after: string): SnippetString {
  // appendText escapes what is special in snippets, such as a "$" in a namespace.
  return new SnippetString().appendText(before).appendTabstop(0).appendText(after);
}

/**
 * Scans the full XML document text and returns every xml:id value found.
 * Supports both double-quoted and single-quoted attribute values.
 * Used to provide IDREF completion suggestions (TEI convention: resp="#someId").
 */
function collectXmlIds(documentText: string): string[] {
  const ids: string[] = [];
  const idPattern = /xml:id\s*=\s*(?:"([^"]+)"|'([^']+)')/g;
  let match: RegExpExecArray | null;
  while ((match = idPattern.exec(documentText)) !== null) {
    const id = match[1] ?? match[2];
    if (id && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}

// An unfinished attribute value with a "#" that starts a pointer: the value may be a list of them.
const ID_REF = /=\s*(?:"(?:[^"<]*\s)?#[^"<]*|'(?:[^'<]*\s)?#[^'<]*)$/;

/** Whether the text ends inside a start tag, past the "<" and not in an attribute value. */
function endsInStartTag(text: string): boolean {
  // "<" can't appear in attribute values, but ">" can.
  return /^<[^!?/"'>](?:[^"'>]|"[^"]*"|'[^']*')*$/.test(text.slice(text.lastIndexOf("<")));
}

export class SalveCompletionProvider implements CompletionItemProvider {
  private getManagerForDocument: (
    document: TextDocument,
  ) => Promise<XMLDocumentManager>;

  constructor(
    getManagerForDocument: (
      document: TextDocument,
    ) => Promise<XMLDocumentManager>,
  ) {
    this.getManagerForDocument = getManagerForDocument;
  }

  public provideCompletionItems(
    document: TextDocument,
    position: Position,
    token: CancellationToken,
    context: CompletionContext,
  ): Promise<CompletionItem[]> {
    const line = document.lineAt(position.line).text;
    const lineUntil = line.substring(0, position.character);
    const offset = document.offsetAt(position);
    const textUntil = document.getText().substring(0, offset);

    let request = CompletionRequest.TAG;

    if (context.triggerCharacter === " ") {
      if (endsInStartTag(textUntil)) {
        request = CompletionRequest.ATT;
      } else {
        // abort
        return Promise.resolve([]);
      }
    } else if (context.triggerCharacter === `"`) {
      if (lineUntil.match(/="$/)) {
        request = CompletionRequest.VAL;
      } else {
        // abort
        return Promise.resolve([]);
      }
    } else if (context.triggerCharacter === "#") {
      // User typed # inside an attribute value — suggest xml:id references
      if (ID_REF.test(lineUntil)) {
        return Promise.resolve(this.getIdRefCompletions(document, position));
      } else {
        return Promise.resolve([]);
      }
    } else if (context.triggerKind === 0) {
      // Manually invoked (Ctrl+Space)
      // Check if cursor is inside an attribute value with an xml:id reference
      if (ID_REF.test(lineUntil)) {
        return Promise.resolve(this.getIdRefCompletions(document, position));
      } else if (lineUntil.match(/="\s*$/)) {
        request = CompletionRequest.VAL;
      } else if (endsInStartTag(textUntil)) {
        request = CompletionRequest.ATT;
      } else {
        // abort
        return Promise.resolve([]);
      }
    }

    return this.getCompletions(document, offset, request);
  }

  /**
   * Elements the schema allows at the given position, as the contents of a start tag:
   * the name, plus an xmlns declaration if its namespace needs one.
   * Used by the wrap command. Simulates typing "<" at that position.
   */
  public async getElementTagsAt(
    document: TextDocument,
    position: Position,
  ): Promise<string[]> {
    const offset = document.offsetAt(position);
    const items = await this.getCompletions(
      document,
      offset,
      CompletionRequest.TAG,
      true,
    );
    // The snippet is `name xmlns="...">...`, with special characters escaped.
    const tags = items.map((i) => (i.insertText as SnippetString).value.split(">")[0]!.replace(/\\([$}\\])/g, "$1"));
    return Array.from(new Set(tags));
  }

  /**
   * Returns completion items for IDREF attributes (TEI convention: #id).
   * Scans the whole document for xml:id values and returns them prefixed with #.
   */
  private getIdRefCompletions(document: TextDocument, position: Position): CompletionItem[] {
    const ids = collectXmlIds(document.getText());
    // Replace the reference typed so far. By default the "#" would be kept, as it isn't part of a word.
    const lineUntil = document.lineAt(position.line).text.substring(0, position.character);
    const typed = lineUntil.match(/#[^\s"'<]*$/)?.[0] ?? "";
    const range = new Range(position.translate(0, -typed.length), position);
    return ids.map((id) => {
      const ci = new CompletionItem(`#${id}`, 24);
      ci.insertText = `#${id}`;
      ci.range = range;
      ci.detail = "xml:id reference";
      ci.documentation = `Reference to element with xml:id="${id}"`;
      // filterText ensures VS Code matches against the full #id string
      ci.filterText = `#${id}`;
      return ci;
    });
  }

  private async getCompletions(
    document: TextDocument,
    offset: number,
    request: string,
    simulateTag = false,
  ): Promise<CompletionItem[]> {
    const documentManager = await this.getManagerForDocument(document);
    const grammar = documentManager.getGrammar();
    const { parser, nameResolver } = documentManager;
    let documentText = documentManager.documentText;
    offset = documentManager.toResolvedOffset(offset);
    if (simulateTag) {
      // Simulate typing "<" at this offset, so the TAG logic runs as if the user had typed it.
      documentText =
        documentText.slice(0, offset) + "<" + documentText.slice(offset);
      offset++;
    }

    if (!grammar || !nameResolver || !parser) return [];

    const walker = grammar.newWalker(nameResolver);

    function fireEvent(name: string, args: any[]): void {
      walker.fireEvent(name, args);
    }

    const items: CompletionItem[] = [];
    const elementStack: SaxesTag[] = [];

    // node is the parent element, or undefined at the root.
    const showElementSuggestion = (node?: SaxesTag) => {
      // possible() repeats an element when several places in the content model allow it. That is
      // normal in mixed content: text may be empty, so both this repetition and the next apply.
      const tags = new Map<string, ReturnType<EnterStartTagEvent["namePattern"]["toJSON"]>>();
      for (const entry of walker.possible()) {
        if (entry.name !== "enterStartTag") continue;
        const tag = entry.namePattern.toJSON();
        const key = `{${tag.ns}}${tag.name}`;
        if (!tags.has(key)) tags.set(key, tag);
      }
      // Namespace prefixes usable at the cursor; inner declarations win.
      const inScope: Record<string, string> = Object.assign(
        {},
        ...elementStack.map((e) => e.ns),
        node?.ns,
      );
      tags.forEach((tag) => {
        const uri = tag.ns ?? "";
        let prefix = "";
        let xmlns = "";
        let diffNs = "";
        if (node && uri === node.uri) {
          // Same namespace as the parent: write it the same way.
          if (node.prefix) prefix = `${node.prefix}:`;
        } else {
          diffNs = node && uri ? ` ${uri}` : "";
          if ((inScope[""] ?? "") !== uri) {
            const declared = Object.keys(inScope).find(
              (p) => p && inScope[p] === uri,
            );
            if (declared) prefix = `${declared}:`;
            else xmlns = ` xmlns="${uri}"`;
          }
        }
        const ci = new CompletionItem(`${prefix}${tag.name}${diffNs}`, 24);
        ci.insertText = around(`${prefix}${tag.name}${xmlns}>`, `</${prefix}${tag.name}>`);
        ci.detail = truncate(tag.documentation, 20);
        ci.documentation = tag.documentation;
        items.push(ci);
      });
    };

    const showAttSuggestion = (
      existing: SaxesAttributeNS[],
    ) => {
      const possibilities = walker.possible().entries();
      for (const entry of possibilities) {
        if (entry[0].name === "attributeName") {
          const att = entry[0].namePattern.toJSON();
          if (
            !existing.some((e) => e.local === att.name && e.uri === (att.ns ?? ""))
          ) {
            let prefix = "";
            let newNs = "";
            let xmlns = "";
            if (att.ns) {
              const ns = nsDefinitions.filter((ns) => ns.value === att.ns)[0];
              if (ns) {
                if (ns.generated) {
                  xmlns = `xmlns:${ns.prefix}="${att.ns}" `;
                  prefix = `${ns.prefix}:`;
                  newNs = ` ${att.ns}`;
                } else {
                  prefix = `${ns.prefix}:`;
                }
              } else if (att.ns === "http://www.w3.org/XML/1998/namespace") {
                prefix = `xml:`;
              } else {
                nsDefinitions.push({
                  prefix: `ns${nsCount}`,
                  value: att.ns,
                  generated: true,
                });
                xmlns = `xmlns:ns${nsCount}="${att.ns}" `;
                prefix = `ns${nsCount}:`;
                newNs = ` ${att.ns}`;
                nsCount++;
              }
            }
            const ci = new CompletionItem(
              `$(mention)${prefix}${att.name}${newNs}`,
              24,
            );
            ci.filterText = `${prefix}${att.name}`;
            ci.insertText = around(`${xmlns}${prefix}${att.name}="`, '"');
            ci.detail = truncate(att.documentation, 20);
            ci.documentation = att.documentation;
            ci.command = {
              command: "editor.action.triggerSuggest",
              title: "Suggest Attribute Value",
            };
            items.push(ci);
          }
        }
      }
    };

    const showValSuggestion = () => {
      const possibilities = walker.possible().entries();
      for (const entry of possibilities) {
        if (entry[0].name === "attributeValue") {
          const attValue = entry[0];
          // Exclude RNG-derived regex patterns
          if (attValue.value instanceof RegExp) {
            continue;
          }
          const ci = new CompletionItem(attValue.value.toString(), 24);
          ci.documentation = attValue.documentation;
          items.push(ci);
        }
      }
    };

    // Set attribute stacks to facilitate attribute value suggestions.
    let attPos = 0;
    const attStack: (SaxesAttributeNS | SaxesAttributePlain)[] = [];
    let tagFound = false;

    // Keep track of namespaces
    // TODO: this should probably be done just once, not at every suggestion.
    const nsDefinitions: NSDef[] = [];
    let nsCount = 1;

    try {
      /*
       * NB: handlers are listed in processing order
       */

      parser.on("opentagstart", () => {
        // Reset attribute stacks
        attPos = 0;
        attStack.length = 0;
        if (request !== CompletionRequest.TAG) {
          tagFound = false;
          // If there is no > between the cursor offset and the parser's
          // then we have entered the element
          if (!documentText.substring(parser.position, offset).includes(">")) {
            tagFound = true;
          }
        }
      });

      parser.on("attribute", (att: SaxesAttributeNS | SaxesAttributePlain) => {
        if (request !== CompletionRequest.TAG && tagFound) {
          // Keep track of attributes before current offset
          // so that opentag can fire the right one after
          // enterStartTag has all the data it needs
          switch (request) {
            case CompletionRequest.ATT:
              attPos = offset;
              attStack.push(att);
              break;
            case CompletionRequest.VAL:
              if (offset >= parser.position - 1) {
                attPos = offset;
                attStack.push(att);
              }
              break;
            default:
            // no-op
          }
        }
      });

      parser.on("opentag", (node: SaxesTag) => {
        // store namespaces
        const names = Object.keys(node.attributes);
        names.sort();
        for (const name of names) {
          const attr = node.attributes[name] as SaxesAttributeNS;
          if (name === "xmlns") {
            // xmlns="..."
            nsDefinitions.push({
              prefix: "",
              value: attr.value,
              generated: false,
            });
          } else if (attr.prefix === "xmlns") {
            // xmlns:...=...
            nsDefinitions.push({
              prefix: attr.local,
              value: attr.value,
              generated: false,
            });
          }
        }

        fireEvent("enterStartTag", [node.uri, node.local]);
        let left = false;
        if (
          offset === attPos ||
          offset === parser.position - 2 ||
          offset === parser.position - 1 ||
          offset === parser.position + 1
        ) {
          switch (request) {
            case CompletionRequest.ATT:
              showAttSuggestion(Object.values(node.attributes) as SaxesAttributeNS[]);
              break;
            case CompletionRequest.VAL:
              // fire last attribute before cursor
              // (that is the one for which the value is being suggested)
              if (offset === attPos) {
                // we need to rely on the stack
                const att = attStack[attStack.length - 1];
                // Always the case, as the parser resolves namespaces.
                if (att && "uri" in att) {
                  fireEvent("attributeName", [att.uri, att.local]);
                }
                showValSuggestion();
              } else if (offset === parser.position - 2) {
                // there were no previous attributes, so we can't rely on the stack.
                // -2 makes up for equal sign and first quote already consumed
                const atts = Object.entries(node.attributes);
                const att = atts[atts.length - 1];
                if (att) {
                  fireEvent("attributeName", [att[1].uri, att[1].local]);
                }
                showValSuggestion();
              }
              break;
            case CompletionRequest.TAG:
              if (offset === parser.position + 1) {
                fireEvent("leaveStartTag", []);
                left = true;
                showElementSuggestion(node);
              }
              break;
            default:
            // no-op;
          }
        }
        if (!left) {
          fireEvent("leaveStartTag", []);
        }
        elementStack.push(node);
      });

      parser.on("closetag", () => {
        const tagInfo = elementStack.pop();
        if (tagInfo === undefined) {
          throw new Error("stack underflow");
        }
        fireEvent("endTag", [tagInfo.uri, tagInfo.local]);
        if (offset - 1 === parser.position) {
          if (request === CompletionRequest.TAG) {
            showElementSuggestion(elementStack.slice(-1)[0]);
          }
        }
      });

      parser.on("text", (text: String) => {
        if (request === CompletionRequest.TAG) {
          if (offset === parser.position) {
            showElementSuggestion(elementStack.slice(-1)[0]);
          }
        }
      });

      parser.write(documentText).close();
    } catch (err) {
      // NO-OP
      // Ignore sax errors because we expect the file to not be well formed at this stage.
    }

    return items;
  }
}

export default SalveCompletionProvider;
