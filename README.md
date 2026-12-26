# Scholarly XML

Scholarly XML is a VSCode extension with a RELAX NG and Schematron validator and autocomplete with features typically needed by academic encoding projects.

Unlike most XML VSCode extensions, Scholarly XML _does not require Java_. The extension builds on a fork of [Salve](https://github.com/salve-iterum/salve), a TypeScript RELAX NG implementation. This makes Scholarly XML easy to install for use with students, in workshops, and in minimal computing projects.

## Rahtz Prize for TEI Ingenuity

![Text Encoding Initiative Logo](https://github.com/raffazizzi/vscode-sxml/raw/main/images/TEI_Logo_Light.png)

In 2024, this extension was awarded the [Rahtz Prize for TEI Ingenuity](https://tei-c.org/activities/rahtz-prize-for-tei-ingenuity/).

## Features

* Checks if XML is well-formed.
* Validates XML with associated RELAX NG schema (via `<?xml-model?>`) when you open or modify a file.
* Validates XML with associated Schematron (via `<?xml-model?>`) when you open or modify a file (configurable).
* Makes schema aware suggestions for elements, attributes, and attribute values.
* When available, shows documentation from schema for elements, attributes, and attribute values.
* Suggests `xml:id` values from the same document when you type `#` in an attribute value.
* [Shortcuts](#editing-shortcuts) to wrap, split, and select elements, and to delete tags.
* Renames start and end tags together.
* Formats XML documents (alpha).
* Runs in the browser with [VS Code for the Web](#vs-code-for-the-web).
* Partial XInclude support (configurable): only `<xi:include href="URL_TO_XML">` is supported. More support is scheduled for future releases.

## Usage

### Validation

To validate, your XML file needs to be associated to a RELAX NG schema via `<?xml-model?>`. For example:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<?xml-model
  href="https://vault.tei-c.org/P5/current/xml/tei/custom/schema/relaxng/tei_all.rng"
  schematypens="http://relaxng.org/ns/structure/1.0"
  type="application/xml"?>
<TEI xmlns="http://www.tei-c.org/ns/1.0" />
```

Files without an `<?xml-model?>` use the default schema for their file extension, if there is one. Defaults are included for ODD (`.odd`) and PreTeXt (`.ptx`), and you can add your own in the [settings](#settings). If a file isn't being validated, check that VS Code's language mode for it is XML.

Validation will trigger automatically when you open an XML file and when you make changes. Or you can trigger it manually like this:

* Bring up the Command Palette (F1, or Ctrl+Shift+P on Windows and Linux, or Shift+CMD+P on OSX)
* Type or select "Scholarly XML: Validate XML with associated RELAX NG schema."

Validation continues as you type and the result is shown in the status bar at the bottom.

Changes to a local schema are picked up the next time a document is validated. If the schema is on the web, trigger validation manually to load it again.

![Demo showing validation on typing](https://github.com/raffazizzi/vscode-sxml/raw/main/images/rm-validate.gif)

#### Validation with Schematron

A Schematron file needs to be associated via `<?xml-model?>`. 

It can be embedded in RNG:

```xml
<?xml-model
  href="tei_all.rng"
  schematypens="http://purl.oclc.org/dsdl/schematron"
  type="application/xml"?>
<TEI xmlns="http://www.tei-c.org/ns/1.0" />
```

or it can be standalone:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<?xml-model 
  href="schtest.sch" 
  schematypens="http://purl.oclc.org/dsdl/schematron"
  type="application/xml"
?>
<TEI xmlns="http://www.tei-c.org/ns/1.0" />
```

### Suggestions and documentation

Schema-aware suggestions will be made as you type elements, attributes, and attribute values. You can also bring them up like all other suggestions using Ctrl+Space.

If it's available in the schema, documentation will be shown.

![Demo showing schema-aware suggestions](https://github.com/raffazizzi/vscode-sxml/raw/main/images/rm-suggestions.gif)

### Editing shortcuts

| Command | Windows / Linux | macOS |
| --- | --- | --- |
| Wrap selection with element or insert element | Ctrl+E | Cmd+E |
| Delete tag around current node | Ctrl+Alt+X | Cmd+Option+X |
| Split current element at cursor position | Ctrl+Alt+D | Ctrl+Option+D |
| Expand selection to parent element | Shift+Alt+Right | Ctrl+Shift+Cmd+Right |

Except for expanding the selection, which is a VS Code command, you can also find these in the Command Palette under "Scholarly XML". You can change any of them in VS Code's [Keyboard Shortcuts editor](https://code.visualstudio.com/docs/configure/keybindings).

With nothing selected, the wrap command adds an empty element and places the cursor between its tags. Either way, when a schema is available, it suggests the elements allowed at that point. Choose "Other..." to type a different name.

If you use one element often, you can give it its own shortcut. For example, to wrap the selection in `<supplied>`, run "Preferences: Open Keyboard Shortcuts (JSON)" from the Command Palette and add:

```json
{
  "key": "ctrl+alt+u",
  "command": "editor.action.insertSnippet",
  "when": "editorTextFocus && editorLangId == xml",
  "args": { "snippet": "<supplied>${0:$TM_SELECTED_TEXT}</supplied>" }
}
```

![Demo showing wrapping text with element](https://github.com/raffazizzi/vscode-sxml/raw/main/images/rm-wrap.gif)

### Tag renaming

When you edit the name in a start or end tag, the matching tag changes with it. To turn this off, disable VS Code's `editor.linkedEditing` setting for XML.

### Format XML document (alpha)

Scholarly XML includes an [XML formatter](https://www.npmjs.com/package/tei-xml-fmt) to pretty-print your documents. You can access it by using VS Code's [Format Document](https://code.visualstudio.com/docs/editing/codebasics#_formatting) command.

### VS Code for the Web

Scholarly XML also works in the browser, on [vscode.dev](https://vscode.dev) and [github.dev](https://github.dev). NB: Schemas linked by URL must use HTTPS, and their server must allow requests from other sites (CORS), as the TEI's does.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `sxml.languagesToCheck` | `["xml", "pretext", "odd"]` | Languages that Scholarly XML checks. See [Other file types](#other-file-types). |
| `sxml.defaultSchemas` | PreTeXt and ODD schemas | RELAX NG schemas to use, by file extension, when a file has no `<?xml-model?>`. |
| `sxml.schematronSupport` | `true` | Validate with Schematron. |
| `sxml.xincludeSupport` | `true` | Resolve XIncludes before validation and suggestions. |
| `sxml.xincludeDepth` | `50` | Maximum depth for nested XIncludes. |

### Other file types

Languages added to `sxml.languagesToCheck` are only checked once Scholarly XML has started. That happens when you open an XML file or run the validate command. Tag renaming also needs the `editor.linkedEditing` setting, which is only on by default for XML, ODD, and PreTeXt. Reload the window after changing the list.

To avoid this, have VS Code open them as XML instead. For example, for `.xsl` files, add this to your VS Code settings:

```json
"files.associations": {
  "*.xsl": "xml"
}
```

## Change log

You can read the change log [here](https://github.com/raffazizzi/vscode-sxml/blob/main/CHANGELOG.md).

## Contributions

If you are interested in contributing, please read the [AI POLICY](https://github.com/raffazizzi/vscode-sxml/blob/main/AI_POLICY.md).

Like this extension? [Star it on GitHub](https://github.com/raffazizzi/vscode-sxml/stargazers)!

Do you have an idea or suggestion? [Open a feature request](https://github.com/raffazizzi/vscode-sxml/issues).

Found something wrong? [File an issue](https://github.com/raffazizzi/vscode-sxml/issues).

## AI Usage Statement

Since version 1.0.0, we make use of generative AI to assist in the development of the extension, with human direction and review. A qualified human-in-the-loop is always required. Humans review and fully understand all code they contribute and ensure that the contribution is at a level of quality that they are comfortable attaching to their name.

For more information see the [AI POLICY](https://github.com/raffazizzi/vscode-sxml/blob/main/AI_POLICY.md).

Acknowledgment: AI capabilities derive partly from programmers whose public work became training data; our open-source code output has depended on proprietary AI infrastructure.
