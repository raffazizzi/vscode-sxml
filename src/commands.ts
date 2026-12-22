import { XMLname } from "./constants";
import { commands, Range, Selection, window } from "vscode";
import { Formatter, FormatterError } from "tei-xml-fmt";
import { parseElements, findEnclosing, splitTags } from "./services/elements";
import type { Position, TextDocument, TextEditor } from "vscode";

export const suggestAttValue = commands.registerTextEditorCommand(
  "sxml.suggestAttValue",
  (textEditor) => {
    const selection = textEditor?.selection;
    if (selection) {
      const nextCursor = selection.active.translate(0, -1);
      textEditor.selections = [new Selection(nextCursor, nextCursor)];
      commands.executeCommand("editor.action.triggerSuggest");
    }
  },
);

export const translateCursor = commands.registerTextEditorCommand(
  "sxml.translateCursor",
  (textEditor, edit, lineDelta: number, characterDelta: number) => {
    const selection = textEditor?.selection;
    if (selection) {
      const nextCursor = selection.active.translate(lineDelta, characterDelta);
      textEditor.selections = [new Selection(nextCursor, nextCursor)];
    }
  },
);

type ElementTagProvider = (
  document: TextDocument,
  position: Position,
) => Promise<string[]>;

let elementTagProvider: ElementTagProvider | undefined;

export function setElementTagProvider(provider: ElementTagProvider) {
  elementTagProvider = provider;
}

async function askForElementTag(
  textEditor: TextEditor,
): Promise<string | undefined> {
  const OTHER = "Other...";
  let names: string[] = [];
  try {
    names =
      (await elementTagProvider?.(
        textEditor.document,
        textEditor.selection.start,
      )) ?? [];
  } catch {
    names = [];
  }

  if (names.length > 0) {
    const picked = await window.showQuickPick([...names, OTHER], {
      placeHolder: "Wrap selection with element: choose an element",
    });
    if (!picked) return undefined;
    if (picked !== OTHER) return picked;
  }

  return window.showInputBox({
    value: "",
    placeHolder: "Wrap selection with element: write element",
    validateInput: (text) => {
      if (text.match(XMLname)) {
        return null;
      }
      return "Must be an XML Name";
    },
  });
}

export const wrapWithEl = commands.registerTextEditorCommand(
  "sxml.wrapWithEl",
  async (textEditor) => {
    const selection = textEditor?.selection;
    if (!selection) return;
    const t = await askForElementTag(textEditor);
    if (t) {
      // t may carry an xmlns declaration, which belongs in the start tag only.
      const name = t.split(" ")[0];
      const wrapped = `<${t}>${textEditor.document.getText(selection)}</${name}>`;
      await textEditor.edit((editBuilder) => {
        editBuilder.replace(selection, wrapped);
      });
      if (selection.isEmpty) {
        // Nothing to wrap: put the cursor between the new tags.
        const inside = selection.start.translate(0, `<${t}>`.length);
        textEditor.selection = new Selection(inside, inside);
      }
    }
  },
);

export const deleteTag = commands.registerTextEditorCommand(
  "sxml.deleteTag",
  (editor, edit) => {
    const doc = editor.document;
    const el = findEnclosing(
      parseElements(doc.getText()),
      doc.offsetAt(editor.selection.active),
    );
    if (!el) return;

    // End tag first, then start tag. A self closing element has only one tag.
    if (!el.selfClosing) {
      edit.delete(
        new Range(doc.positionAt(el.closeStart), doc.positionAt(el.closeEnd)),
      );
    }
    edit.delete(
      new Range(doc.positionAt(el.openStart), doc.positionAt(el.openEnd)),
    );
  },
);

export const splitElement = commands.registerTextEditorCommand(
  "sxml.splitElement",
  (editor) => {
    const doc = editor.document;
    const pos = editor.selection.active;
    const tags = splitTags(doc.getText(), doc.offsetAt(pos));
    if (tags) editor.edit((b) => b.insert(pos, tags));
  },
);
