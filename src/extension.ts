import {
  suggestAttValue,
  translateCursor,
  wrapWithEl,
  deleteTag,
  splitElement,
  setElementTagProvider,
} from "./commands";
import {
  ERR_SCHEMA,
  ERR_VALID,
  ERR_WELLFORM,
  NO_ERR,
  SUPPORTED_SCHEMES,
} from "./constants";
import { XMLDocumentManager } from "./core/XMLDocumentManager";
import { initSchematronWorker, validateWithSchematron } from "./services/validateSchematron";
import { validateDocument } from "./services/validate";
import { commands, languages, window, workspace } from "vscode";
import ElementSelectionRangeProvider from "./services/expandSelection";

import type {
  DiagnosticCollection,
  DocumentSelector,
  ExtensionContext,
  TextDocument,
  TextDocumentChangeEvent,
  TextEditor,
} from "vscode";
import SalveCompletionProvider from "./services/suggest";
import TEIXMLFormatterProvider from "./services/format";
import AutoRenameProvider from "./services/autorename";

// Use Maps to hold a manager and a validator for each open XML document
const documentManagers = new Map<string, XMLDocumentManager>();
const validationControllers = new Map<string, AbortController>();

let diagnosticCollection: DiagnosticCollection;

async function getManager(document: TextDocument): Promise<XMLDocumentManager> {
  const uri = document.uri.toString();

  if (!documentManagers.has(uri)) {
    const newManager = new XMLDocumentManager();
    documentManagers.set(uri, newManager);
  }

  const dm = documentManagers.get(uri)!;
  await dm.updateDocument(document);
  return dm;
}

function makeStatusMsg(msg: string, icon: string, sch = false, tail?: string) {
  const _tail = tail ? `. ${tail}` : "";
  const fullMsg = `${msg}${_tail}`;
  return sch
    ? `$(gear~spin) ${fullMsg}; checking Schematron`
    : `$(${icon}) ${fullMsg}`;
}

async function validate(document: TextDocument) {
  const uri = document.uri.toString();
  // The user may switch to another document before this is done: don't replace its status.
  const setStatus = (msg: string) => {
    if (window.activeTextEditor?.document.uri.toString() === uri) {
      window.setStatusBarMessage(msg);
    }
  };
  setStatus("$(gear~spin) XML validation in progress...");

  // If a validation is already running for this document, cancel it.
  if (validationControllers.has(uri)) {
    validationControllers.get(uri)?.abort();
    setStatus("");
  }
  const controller = new AbortController();
  validationControllers.set(uri, controller);

  try {
    // get document manager
    const manager = await getManager(document);

    // perform validation
    const validationResult = await validateDocument(manager, controller.signal);
    const hasSch = workspace.getConfiguration("sxml").get("schematronSupport")
      ? Boolean(manager.getSchematron().uri)
      : false;

    // If the signal was not aborted, update the UI.
    if (!controller.signal.aborted) {
      let msg = "";
      let tail;
      let icon = "error";
      if (validationResult) {
        // Update status
        switch (validationResult.errorType) {
          case ERR_VALID:
            msg = `XML is not valid`;
            tail = `Found ${validationResult.errorCount} errors`;
            break;
          case ERR_WELLFORM:
            msg = "XML is not well formed";
            break;
          case ERR_SCHEMA:
            msg = "RELAX NG schema could not be loaded";
            break;
          default:
            icon = "check";
            if (manager.getGrammar()) {
              msg = "XML is valid";
            } else {
              msg = "XML is well formed";
              if (!hasSch) tail = "No RELAX NG schema";
            }
        }
        setStatus(
          makeStatusMsg(msg, icon, hasSch, tail),
        );
        diagnosticCollection.set(document.uri, validationResult.diagnostics);
      }

      // Perform schematron validation only after reporting on RNG validation, because it's slower.
      if (hasSch) {
        const schValidationResult = await validateWithSchematron(
          manager,
          controller.signal,
        );
        if (schValidationResult && schValidationResult.errorCount > 0) {
          // join schema and schematron diagnostics.
          const diagnostics = (
            (validationResult && validationResult.diagnostics) ||
            []
          ).concat(
            (schValidationResult && schValidationResult.diagnostics) || [],
          );

          // report
          diagnosticCollection.set(document.uri, diagnostics);

          const totalErrors =
            schValidationResult.errorCount +
            ((validationResult && validationResult.errorCount) || 0);

          // update status
          const newMsg = makeStatusMsg(
            "XML is not valid after Schematron validation.",
            "error",
            false,
          );

          setStatus(`${newMsg} Found ${totalErrors} errors.`);
        } else if (validationResult && !controller.signal.aborted) {
          // No result means that Schematron failed, so don't imply that it passed.
          if (!schValidationResult && validationResult.errorType !== ERR_WELLFORM) {
            if (icon === "check") icon = "warning";
            tail = `${tail ? `${tail}. ` : ""}Schematron could not run`;
          } else if (validationResult.errorType === NO_ERR) {
            msg = "XML is valid"; // Also when there is only a Schematron schema.
          }
          setStatus(makeStatusMsg(msg, icon, false, tail));
        }
      }
    }
  } catch (error) {
    // Handle cancellation errors if the service throws them
    if ((error as Error).name === "AbortError") {
      console.log(`Validation for ${uri} was aborted.`);
    }
  } finally {
    // Once done (or aborted), remove the controller from the map, but only if
    // it is still the one previously active. An aborted run finishes after its successor has already
    // registered, and must not evict the newer controller.
    if (validationControllers.get(uri) === controller) {
      validationControllers.delete(uri);
    }
  }
}

export const validateCommand = commands.registerTextEditorCommand(
  "sxml.validate",
  async () => {
    const { activeTextEditor } = window; // Get current editor
    const supportedLangs: string[] = workspace
      .getConfiguration("sxml")
      .get("languagesToCheck") ?? ["xml"];

    if (
      activeTextEditor &&
      supportedLangs.includes(activeTextEditor.document.languageId)
    ) {
      // Start afresh, so that schemas from the web are loaded again too.
      documentManagers.delete(activeTextEditor.document.uri.toString());
      validate(activeTextEditor.document);
    }
  },
);

// ACTIVATE
export function activate(context: ExtensionContext) {
  console.log(`Extension "Scholarly XML" is now active.`);
  initSchematronWorker(context.extensionUri);

  // Track last keystroke time
  let lastKeystroke = Date.now();
  let checkTimer: NodeJS.Timeout | undefined = undefined;
  const typeDelay = 500;

  // Get supported languages from settings:
  const supportedLangs: string[] = workspace
    .getConfiguration("sxml")
    .get("languagesToCheck") ?? ["xml"];

  // For the conditions of the keyboard shortcuts in package.json.
  commands.executeCommand("setContext", "sxml.languages", supportedLangs);

  // Set up formatter
  let formatter = new TEIXMLFormatterProvider();
  let selector: DocumentSelector = SUPPORTED_SCHEMES.flatMap((scheme) =>
    supportedLangs.map((language) => ({ scheme, language })),
  );
  const formatRegister = languages.registerDocumentFormattingEditProvider(
    selector,
    formatter,
  );
  const rename = languages.registerLinkedEditingRangeProvider(
    selector,
    new AutoRenameProvider(),
  );

  const selectionProvider = new ElementSelectionRangeProvider();
  const selectionRegister = languages.registerSelectionRangeProvider(
    selector,
    selectionProvider,
  );

  // DIAGNOSTICS
  diagnosticCollection = languages.createDiagnosticCollection("xml-validation");
  context.subscriptions.push(diagnosticCollection);

  // COMPLETIONS PROVIDER
  const completionProvider = new SalveCompletionProvider(getManager);
  setElementTagProvider((document, position) =>
    completionProvider.getElementTagsAt(document, position),
  );
  languages.registerCompletionItemProvider(
    supportedLangs,
    completionProvider,
    "<",
    " ",
    '"',
    "#",
  );

  // EVENTS
  workspace.onDidChangeTextDocument((event: TextDocumentChangeEvent) => {
    if (
      supportedLangs.includes(event.document.languageId) &&
      SUPPORTED_SCHEMES.includes(event.document.uri.scheme)
    ) {
      lastKeystroke = Date.now();

      // Clear existing timer
      if (checkTimer) {
        clearTimeout(checkTimer);
      }

      // Set up check for typing pause
      checkTimer = setTimeout(() => {
        const timeSinceLastKeystroke = Date.now() - lastKeystroke;
        if (timeSinceLastKeystroke >= typeDelay && !event.document.isClosed) {
          validate(event.document);
        }
      }, typeDelay);
    }
  });

  // Clear errors after closing file. Its status is cleared when the active editor changes.
  workspace.onDidCloseTextDocument((document) => {
    selectionProvider.clear(document);
    const uri = document.uri.toString();
    // Schemas read as documents are closed too: only the ones we validate have a manager.
    if (documentManagers.delete(uri)) {
      validationControllers.get(uri)?.abort();
      diagnosticCollection.delete(document.uri);
    }
  });

  // Clear status after changing file or trigger validation if new file is XML.
  window.onDidChangeActiveTextEditor(async (editor: TextEditor | undefined) => {
    window.setStatusBarMessage("");
    if (
      editor &&
      editor.document &&
      supportedLangs.includes(editor.document.languageId) &&
      SUPPORTED_SCHEMES.includes(editor.document.uri.scheme)
    ) {
      validate(editor.document);
    }
  });

  context.subscriptions.push(
    formatRegister,
    rename,
    selectionRegister,
    validateCommand,
    suggestAttValue,
    translateCursor,
    wrapWithEl,
    deleteTag,
    splitElement,
  );
  // Kick off on activation.
  commands.executeCommand("sxml.validate");

  return context;
}

// this method is called when your extension is deactivated
export function deactivate() {}
