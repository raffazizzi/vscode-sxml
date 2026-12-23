import { CompletionRequest } from "../constants";
import { CompletionItem } from "vscode";

import type { XMLDocumentManager } from "../core/XMLDocumentManager";
import type { NSDef } from "../types";
import type { EnterStartTagEvent } from "salve-annos";
import type { Ref } from "salve-annos/lib/salve/patterns";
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
      if (textUntil.match(/<[^>]+$/)) {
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
      if (lineUntil.match(/="#$/)) {
        return Promise.resolve(this.getIdRefCompletions(document));
      } else {
        return Promise.resolve([]);
      }
    } else if (context.triggerKind === 0) {
      // Manually invoked (Ctrl+Space)
      // Check if cursor is inside an attribute value that starts with "#"
      if (lineUntil.match(/="#[^"]*$/)) {
        return Promise.resolve(this.getIdRefCompletions(document));
      } else if (lineUntil.match(/="\s*$/)) {
        request = CompletionRequest.VAL;
      } else if (textUntil.match(/<[^>]+$/)) {
        request = CompletionRequest.ATT;
      } else {
        // abort
        return Promise.resolve([]);
      }
    }

    return this.getCompletions(document, position, offset, request);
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
      position,
      offset + 1,
      CompletionRequest.TAG,
      offset,
    );
    // insertText is `name xmlns="...">...`; the root suggestion only has a label.
    const tags = items.map(
      (i) => String(i.insertText ?? i.label).split(">")[0]!,
    );
    return Array.from(new Set(tags));
  }

  /**
   * Returns completion items for IDREF attributes (TEI convention: #id).
   * Scans the whole document for xml:id values and returns them prefixed with #.
   */
  private getIdRefCompletions(document: TextDocument): CompletionItem[] {
    const ids = collectXmlIds(document.getText());
    return ids.map((id) => {
      const ci = new CompletionItem(`#${id}`, 24);
      ci.insertText = `#${id}`;
      ci.detail = "xml:id reference";
      ci.documentation = `Reference to element with xml:id="${id}"`;
      // filterText ensures VS Code matches against the full #id string
      ci.filterText = `#${id}`;
      return ci;
    });
  }

  private async getCompletions(
    document: TextDocument,
    position: Position,
    offset: number,
    request: string,
    markerAt?: number,
  ): Promise<CompletionItem[]> {
    const documentManager = await this.getManagerForDocument(document);
    const grammar = documentManager.getCachedGrammar();
    const { parser, nameResolver } = documentManager;
    let documentText = documentManager.documentText;
    if (markerAt !== undefined) {
      // Simulate typing "<" at this offset, so the TAG logic runs as if the user had typed it.
      documentText =
        documentText.slice(0, markerAt) + "<" + documentText.slice(markerAt);
    }

    if (!grammar || !nameResolver || !parser) return [];

    const walker = grammar.newWalker(nameResolver);

    function fireEvent(name: string, args: any[]): void {
      walker.fireEvent(name, args);
    }

    const items: CompletionItem[] = [];
    const elementStack: SaxesTag[] = [];
    let sawRoot: Boolean = false;

    const showElementSuggestion = (node: SaxesTag) => {
      if (!node && !sawRoot) {
        // Suggest valid start elements
        const start = <Ref>grammar.start;
        const startEl = start.element.name.toJSON().name;
        items.push(new CompletionItem(startEl, 24));
      } else {
        // TODO: Occasionally we get duplicated here from possible(). Why?
        // For now, weed out dupes.
        const possibilities = Array.from(walker.possible());
        const els: EnterStartTagEvent[] = [];
        for (const entry of possibilities) {
          if (entry.name === "enterStartTag") {
            const name = entry.namePattern.toJSON().name;
            const ns = entry.namePattern.toJSON().ns;
            const dupes = els.filter((e) => {
              return (
                e.namePattern.toJSON().name === name &&
                e.namePattern.toJSON().ns === ns
              );
            });
            if (dupes.length === 0) {
              els.push(entry);
            }
          }
        }
        // Namespace prefixes usable at the cursor; inner declarations win.
        const inScope: Record<string, string> = Object.assign(
          {},
          ...elementStack.map((e) => e.ns),
          node.ns,
        );
        els.forEach((entry) => {
          if (entry.name === "enterStartTag") {
            const tag = entry.namePattern.toJSON();
            const uri = tag.ns ?? "";
            let prefix = "";
            let xmlns = "";
            let diffNs = "";
            if (uri === node.uri) {
              // Same namespace as the parent: write it the same way.
              if (node.prefix) prefix = `${node.prefix}:`;
            } else {
              diffNs = uri && ` ${uri}`;
              if ((inScope[""] ?? "") !== uri) {
                const declared = Object.keys(inScope).find(
                  (p) => p && inScope[p] === uri,
                );
                if (declared) prefix = `${declared}:`;
                else xmlns = ` xmlns="${uri}"`;
              }
            }
            const ci = new CompletionItem(`${prefix}${tag.name}${diffNs}`, 24);
            ci.insertText = `${prefix}${tag.name}${xmlns}></${prefix}${tag.name}>`;
            ci.detail = truncate(tag.documentation, 20);
            ci.documentation = tag.documentation;
            ci.command = {
              arguments: [0, -(`${prefix}${tag.name}`.length + 3)],
              command: "sxml.translateCursor",
              title: "Place cursor between tags",
            };
            items.push(ci);
          }
        });
      }
    };

    const showAttSuggestion = (
      excluded: Record<string, SaxesAttributeNS> | Record<string, string>,
    ) => {
      const possibilities = walker.possible().entries();
      for (const entry of possibilities) {
        if (entry[0].name === "attributeName") {
          const att = entry[0].namePattern.toJSON();
          if (
            Object.keys(excluded).filter((e) => e === att.name).length === 0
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
            ci.insertText = `${xmlns}${prefix}${att.name}=""`;
            ci.detail = truncate(att.documentation, 20);
            ci.documentation = att.documentation;
            ci.command = {
              command: "sxml.suggestAttValue",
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
              showAttSuggestion(node.attributes);
              break;
            case CompletionRequest.VAL:
              // fire last attribute before cursor
              // (that is the one for which the value is being suggested)
              if (offset === attPos) {
                // we need to rely on the stack
                const att = attStack[attStack.length - 1];
                if (att) {
                  // check that att is an instance of SaxesAttributeNS to get the uri property,
                  // otherwise set uri to empty string
                  const uri =
                    "uri" in att && typeof att.uri === "string" ? att.uri : "";
                  fireEvent("attributeName", [uri, att.name]);
                }
                showValSuggestion();
              } else if (offset === parser.position - 2) {
                // there were no previous attributes, so we can't rely on the stack.
                // -2 makes up for equal sign and first quote already consumed
                const atts = Object.entries(node.attributes);
                const att = atts[atts.length - 1];
                if (att) {
                  fireEvent("attributeName", [att[1].uri, att[1].name]);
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
        if (!sawRoot) {
          sawRoot = true;
        }
        elementStack.push(node);
      });

      parser.on("closetag", () => {
        const tagInfo = elementStack.pop();
        if (tagInfo === undefined) {
          throw new Error("stack underflow");
        }
        fireEvent("endTag", [tagInfo.uri, tagInfo.local]);
        if (
          position.line === parser.line - 1 &&
          offset - 1 === parser.position
        ) {
          if (request === CompletionRequest.TAG) {
            showElementSuggestion(elementStack.slice(-1)[0]);
          }
        }
      });

      parser.on("text", (text: String) => {
        if (request === CompletionRequest.TAG) {
          if (position.line === parser.line - 1 && offset === parser.position) {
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
