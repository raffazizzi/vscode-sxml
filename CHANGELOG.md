# Change Log

All notable changes to the "sxml" extension will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Support for VS Code for the Web (vscode.dev and github.dev).
- Start and end tags are renamed together.
- Commands and shortcuts to delete the tag around the cursor and to split the current element.
- Expand Selection now selects parent elements.
- The wrap command suggests the elements the schema allows, and inserts an empty element when nothing is selected.

### Changed

- Schematron validation is much faster after the first time a schema is used: with TEI, a second or less instead of several.
- Schematron no longer runs on documents that are not well-formed.
- ODD files (`.odd`) now open as XML and are checked by default.
- The wrap shortcut is only active in the languages that Scholarly XML checks.
- Formatting now also works in languages added to `sxml.languagesToCheck`, like the new editing features.
- Updated dependencies, including security fixes and stricter validation of xs:anyURI.

### Fixed

- Documents with an external DTD or other DOCTYPE declarations are no longer reported as not well-formed.
- Entity errors are now reported at the `&` that starts the reference.
- Errors are positioned correctly after emoji and other characters outside the Basic Multilingual Plane.
- Schematron errors on attributes are now located reliably, including on prefixed attributes.
- The status bar now says when Schematron could not run.
- A message now says what is wrong when a Schematron rule has a mistake.
- The status bar no longer says that a document is valid when its schema could not be loaded, or when it has no schema.
- The message about a schema that fails now says whether it could not be loaded, and from where, or could not be parsed.
- The message about an `<?xml-model?>` without an `href` is clearer and no longer repeats while typing. There is now also one when `schematypens` is missing.
- Links to files on a Windows network share that are written with four slashes, such as `file:////server/share/tei.rng`, now work.
- Changes to local schemas are picked up without reloading the window. The validate command and reopening a document also reload schemas from the web.
- Changing the Schematron link in a document and then changing it back no longer applies the wrong rules.
- Schematron files from the web are no longer downloaded again at each validation and suggestion.
- Elements are now suggested after an XInclude.
- The elements a document can start with are now suggested when the schema allows more than one, as TEI does, and are inserted with their namespace.
- Attribute names are no longer suggested when typing a space inside an attribute value.
- `xml:id` values are now suggested for every reference in a list, such as `corresp="#a #b"`, and accepting one no longer adds a second `#`.
- Values are now suggested for attributes with a prefix, such as `xml:space`.
- Attributes with a prefix are no longer suggested when the element already has them.
- Attributes in a namespace are now always suggested with a prefix that works at that point in the document.
- An `<?xml-model?>` that is commented out is no longer used.
- Schematron errors are now on the right line in documents with XIncludes.
- Schematron errors on text, comments or processing instructions are now shown, on the element around them. Before, they hid all other Schematron errors.
- Errors after an `<xi:include>` with an `<xi:fallback>` are now on the right line, and such includes also work inside included files.
- Documents with an incomplete element around an XInclude are no longer reported as not well-formed.
- An XInclude that can't be resolved is now counted as an error, instead of leaving the document valid, and is reported on the right line.
- Relative links in XIncludes are now resolved against the file that contains them.
- Errors are removed from the Problems panel when a file is closed.
- The status bar no longer says that a document with the wrong root element is not well formed.
- The status bar no longer shows the result of another document after switching between files.
- Formatting no longer hangs when a document ends with a newline.
- Schemas with `$` or `^` in a pattern, such as OpenDocument, now load.
- Schemas with sample elements in an annotation, such as `<a:example>`, now load.
- Patterns with escaped parentheses, such as MEI colour values, are now checked correctly.
- Patterns with alternatives no longer accept values that only partly match. Some documents that passed by mistake will now show errors.

## [0.1.0]

### Added

- Initial release.

## [0.2.0]

### Fixed

- Improved validation speed by caching schema after initial load.

## [0.2.1]

### Fixed

- Filtering of attribute names in suggestions.

### Added

- Wrap text with tags using Ctrl+e.

### Changed

- Switched to npm version of [salve-annos](https://github.com/raffazizzi/salve).

## [0.2.2]

### Fixed

- Support for schema association with multiline `<?xml-model?>`.

## [0.3.0]

### Changed

- Updated to salve-annos 1.1.0 which has improved validation of xs:anyURI.

## [0.4.0]

### Added

- Support for Schematron via worker.
- Support for XInclude/@href

### Changed

- Element content errors are now reported on the opening tag instead of the closing tag.

### Fixed

- Better positioning of error ranges. 


## [0.5.0]

### Added

- Suggestions now provide IDREF and xsd:anyURI recommendations for IDs in the same document
- XML Formatter
- Unit tests

### Fixed

- Associated local RNG schemas now reload on change.
- Better feedback when RelaxNG file isn't correctly associated

## [0.5.1]

### Fixed

- Schema association now reads each `<?xml-model?>` separately, so documents with several PIs pick the right RELAX NG and Schematron files regardless of the order of the pseudo-attributes or the quotes used.
- Schematron errors reported on the document node are now anchored to the root element instead of being dropped.
- Schematron results that can't be matched back to the document no longer interrupt validation.
- A validation run that gets aborted by a newer one no longer cancels the newer run.

### Changed

- Lowered the minimum supported VS Code version to 1.86 to cover more installations.
- Updated dependencies.