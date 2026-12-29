import { normalizeSchemaUrl } from "../utils/resources";
import { RELAXNG_NS, SCHEMATRON_NS } from "../constants";
import { workspace } from "vscode";

import type { StoredSchematron, XmlModelPI } from "../types";
import type { TextDocument } from "vscode";

// Matches comments and CDATA sections too, so that a PI inside them is skipped.
const XML_MODEL_PI = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?xml-model\s[\s\S]*?\?>/g;

// Read one pseudo-attribute out of a single PI. Values may be quoted either way
function pseudoAtt(pi: string, name: string): string | undefined {
  const match = pi.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`));
  return match ? (match[2] ?? match[3]) : undefined;
}

// Parses every <?xml-model?> PI in the document into its pseudo-attributes
export function parseXmlModelPIs(fileText: string): XmlModelPI[] {
  return (fileText.match(XML_MODEL_PI) ?? []).filter((m) => m.startsWith("<?")).map((pi) => ({
    href: pseudoAtt(pi, "href"),
    schematypens: pseudoAtt(pi, "schematypens"),
    type: pseudoAtt(pi, "type"),
  }));
}

function findAssociation(fileText: string, schematypens: string): XmlModelPI | undefined {
  const pis = parseXmlModelPIs(fileText).filter((pi) => pi.schematypens === schematypens);
  return pis.find((pi) => pi.href) ?? pis[0];
}

/** What is missing from the document's <?xml-model?>s, as a message for the user. */
export function findLinkProblem(fileText: string): string | undefined {
  const relaxng = findAssociation(fileText, RELAXNG_NS);
  if (relaxng && !relaxng.href) return "The RELAX NG <?xml-model?> needs an href with the schema's location.";
  // DTDs and RELAX NG's compact syntax are told apart by their type instead (application/xml-dtd).
  const untyped = parseXmlModelPIs(fileText).some((pi) => pi.href && !pi.schematypens && /^$|xml$/.test(pi.type ?? ""));
  if (untyped) return "The <?xml-model?> needs a schematypens to say which kind of schema it links to.";
  return undefined;
}

export function locateSchema(document: TextDocument): string | undefined {
  const fileText = document.getText();
  const extKey = document.fileName.split(".").pop()!;
  const defaultSchemas = workspace.getConfiguration("sxml").get("defaultSchemas") as { [key: string]: string };

  let schemaURL = defaultSchemas?.[extKey];

  const association = findAssociation(fileText, RELAXNG_NS);

  if (association?.href) schemaURL = association.href;

  if (!schemaURL) return undefined;

  const schema = schemaURL && normalizeSchemaUrl(schemaURL, document.uri.toString());

  return schema;
}

export function locateSchematron(document: TextDocument, rngURI?: string): StoredSchematron | undefined {
  const schematronURL = findAssociation(document.getText(), SCHEMATRON_NS)?.href;
  const uri = schematronURL && normalizeSchemaUrl(schematronURL, document.uri.toString());
  if (!uri) return undefined;

  // Schematron is embedded when it is associated with the same file as the RELAX NG schema.
  return { uri, embedded: uri === rngURI };
}
