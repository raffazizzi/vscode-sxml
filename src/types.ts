import Schematron from 'node-xsl-schematron';
import type { Grammar } from "salve-annos";
import type { Diagnostic } from 'vscode';

export interface StoredGrammar {
  uri?: string;
  grammar?: Grammar;
  rawText?: string;
  sources?: Map<string, string>; // text of each file it was compiled from, by URI
  failure?: string; // the message shown when it could not be loaded or parsed
}

export interface StoredSchematron {
  uri?: string;
  schematron?: typeof Schematron | null;
  rawText?: string
  embedded?: boolean
}

export interface GrammarStore {
  [key: string]: StoredGrammar;
}

// A single <?xml-model?> processing instruction, with its pseudo-attributes parsed out.
export type XmlModelPI = {
  href?: string;
  schematypens?: string;
  type?: string;
};

// XPath notation returned by node-xsl-schematron is in Clark notation.
export type ClarkName = { namespace: string; local: string };

export type XPathStep = {
  name: ClarkName;
  index?: number;
  isAttribute?: boolean;
};

export type NodePath = { ns: string; local: string; index: number };

export type TagInfo = {
  uri: string;
  local: string;
  hasContext: boolean;
  name?: string;
  line?: number;
  column?: number;
};

export interface XIncludeLocation {
  uri: string;
  line: number;
  column: number;
  endLine: number; // the last line of the element, which may contain an xi:fallback
}

// A stretch of the document that is copied as is when XIncludes are resolved:
// where it starts in the document, and in the resolved text.
export type SourceSegment = { from: number; to: number; length: number };

export type ValidationResult = {
  errorType: string,
  errorCount: number,
  diagnostics: Diagnostic[]
}

export type NSDef = {
  prefix: string;
  value: string;
  generated: boolean;
};