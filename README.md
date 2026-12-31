<div align="center">
  <h1>FIPPA Redact</h1>
  <p>An offline command-line tool for redacting personal information from files and folders.</p>
  <p>
    <a href="https://github.com/MattModeCode/fippa-redact/actions/workflows/test.yml"><img alt="Build and test status" src="https://github.com/MattModeCode/fippa-redact/actions/workflows/test.yml/badge.svg?branch=main"></a>
    <a href="https://github.com/MattModeCode/fippa-redact/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/MattModeCode/fippa-redact"></a>
    <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-blue"></a>
  </p>
  <p>
    <a href="#install">Install</a> ·
    <a href="#usage">Usage</a> ·
    <a href="#supported-formats">Formats</a> ·
    <a href="#limits">Limits</a> ·
    <a href="#nodejs-api">Node.js</a>
  </p>
</div>

```diff
- Priya Patel (400 123 456) wrote to rohan@example.com
+ [Person 1] ([Student number 1]) wrote to [Email 1]
```

FIPPA Redact writes Markdown copies to a separate folder and leaves the originals untouched. The tool uses no AI or network service. Local rules and word lists assign consistent labels across documents so you can follow the same person through a conversation.

> [!IMPORTANT]
> Review the copies before sharing them. Names and identifying context can slip through. Give assistants access only to the redacted folder.

## Install

With [Node.js](https://nodejs.org) 22.14 or later, install the CLI globally.

```bash
npm install -g https://github.com/MattModeCode/fippa-redact/releases/latest/download/fippa-redact.tgz
```

<details>
<summary>Standalone downloads for macOS, Linux and Windows</summary>

Without Node.js, on a Mac with an Apple chip (use `mac-x64` for an Intel Mac, `linux-x64` or `linux-arm64` for Linux):

```bash
curl -fsSL https://github.com/MattModeCode/fippa-redact/releases/latest/download/fippa-redact-mac-arm64.tar.gz | tar -xz
```

That puts one program, `fippa-redact`, in the current folder. On Windows, download `fippa-redact-win-x64.zip` from the [latest release](https://github.com/MattModeCode/fippa-redact/releases/latest) and unpack it.

On macOS and Linux, use `./fippa-redact` from the extracted directory. On Windows, run `.\fippa-redact.exe` in PowerShell.

</details>

## Usage

```sh
fippa-redact "My course"
```

Open `Redacted` beside the first input and review both the copies and their names. If that name is taken by another run, the tool tries `Redacted 2`, `Redacted 3` and so on. Pass multiple files or folders together and use `-o` to choose a destination. Use `./show` or `./review` for an input with the same name as a command.

```sh
fippa-redact "My course" --names classlist.csv -o "For review"
fippa-redact show "For review"
```

Only `show` prints original paths and hidden values. Both `show` and `review` require interactive terminal input and output. They check the extracted text of each original before using stored positions. Rerun redaction if a source changes or moves.

Use `--strict` in scripts. A refused file or an omitted part then gives a nonzero exit status. Checked copies can still be published. A failed write, a changed input during processing or a worker running out of time or memory aborts publication.

### Reruns and private records

Use a local filesystem and keep other work out of the destination. A rerun replaces the complete set, including removing copies whose originals were removed. It refuses edited, linked or unrelated files, a replaced folder and a second writer to the same destination. Use a fresh folder with `-o` if the old one contains work you want to keep. Older versions' records cannot verify ownership. Leave old copies separate and regenerate from the originals.

New folders and files request owner-only permissions on Unix. A private temporary folder beside the destination holds candidates during validation. There is a brief interval between directory renames when the destination may be absent. After an interruption, repeat the command with the same destination and state directory to recover. Keep the temporary folders and records in place until recovery finishes.

Run records contain original paths, positions, fingerprints, the output inventory and keyed hashes for stable labels. The tool encrypts and authenticates records with a local key stored alongside them. Anyone who can read the entire state folder can decrypt the paths. Never share that folder or place it inside the output. Earlier versions may have stored paths in plain text.

By default, state lives in `~/Library/Application Support/fippa-redact` on macOS, `%APPDATA%\fippa-redact` on Windows and `$XDG_STATE_HOME/fippa-redact` or `~/.local/state/fippa-redact` on Linux. Set `FIPPA_REDACT_DATA` to use a dedicated private directory. Records persist until removed. To forget all runs, finish any recovery first, then remove the tool's dedicated state folder. This also disables lookup and reuse of old output folders. It leaves originals and copies in place.

### Format

| `--format` | A Word document becomes |
| --- | --- |
| `markdown` (default) | `report.docx.md`, with its headings, lists and tables |
| `text` | `report.docx.txt`, words only |
| `same` | `report.docx`, a Word, PowerPoint or Excel file again. A PDF stays a PDF |

PDF and RTF files give their text without headings. Files that are text already, such as `.csv`, `.txt` and `.py`, keep their type. Bold and italic are left out, because a name that is half bold would escape the rules.

JSON and JSON Lines are checked after decoding strings. A hidden number becomes a string label, which may change the schema. For version 4 notebooks, the reader joins each cell's source fragments and discards metadata, outputs, attachments, execution counts and original cell IDs. Review source code as text. Do not execute it or trust a notebook just because it was redacted.

With `--format same`, the tool rebuilds supported Office files and tries to keep text, styles, tables, headers, footers and slide notes. Spreadsheets keep checked cached results and lose formulas. Missing formula results cause refusal. Pictures, charts, diagrams, comments, tracked changes, links, macros, authors and linked files are left out, because they can hold details nobody checked. Each copy is read again before it is kept. OpenDocument, RTF and web pages, and anything that does not pass that check, become Markdown instead, and the command says so.

For a PDF, the tool redraws text on empty pages and adjusts spacing around labels. It rejects pages where it detects text covered by a later fill or image. It can omit drawings, pictures, attachments and annotations. It keeps only simple lines and boxes on pages with few paths. If the letters cannot be verified for a PDF rebuild, the tool tries Markdown. Page layout can still reveal clues such as approximate text length. Inspect the result before sharing.

### Consistency

Some details found in context can also be hidden elsewhere in the batch. For example, a birth date beside a field label can be recognized in a different format in another document. The tool reuses labels for recognized matches on reruns and avoids labels already present in the source. Similar names may refer to different people, and different spellings may get different labels.

### Review

Some first names are also words, and a last name may belong to someone else. When the tool cannot tell, it leaves the word and lists it for you.

```sh
fippa-redact review "For review"
```

Review shows a document number and nearby text with the detected values masked. Uncertain words and context may still identify people. Add a name to the class list to hide it next time, or a word to the `--keep` file.

### Class lists

Supply a CSV or Excel file with headings such as `Last Name, First Name, Email`, or a text file with one name per line. In a test with about 1,300 names, the rules found roughly nine in ten without a list and all but one with a list. A list also catches first names used alone. Everyday words such as Will, Mark and Grace can still pass through. To preserve a word that gets flagged incorrectly, put it in a file and pass that file with `--keep`.

## What it hides

Based on the definition of personal information in Ontario's *Freedom of Information and Protection of Privacy Act* (FIPPA):

| Category | Examples |
| --- | --- |
| People | full names in any order, then their first or last name alone; names in file and folder names |
| Numbers | student and employee numbers, SIN, health card, passport, licence, bank and credit card numbers |
| Contact details | email addresses, phone numbers, home addresses, social media profiles, usernames |
| Other | birth dates, passwords and access codes |
| Tables | whole columns with a heading such as name, email, student ID, gender, religion, medical notes or accommodations, and rows of people even when nobody listed them |

Grades, dates and the text itself stay, unless you ask otherwise. So do the names of places, methods and historical people.

### Choose how much

FIPPA has one definition of personal information and no levels. These tiers are this tool's own, to make choosing easier:

| Tier | Hides |
| --- | --- |
| 1 | names, student numbers, usernames, contact details, ID numbers, passwords |
| 2 (default) | tier 1, and birth dates, age, gender, religion, ethnicity, marital status, health and accommodations, finances, criminal record |
| 3 | tier 2, and grades and groups |

```bash
fippa-redact "My course" --tier 3 --leave groups
fippa-redact "My course" --hide staff
```

`fippa-redact --help` lists the categories. Repeat `--hide` or `--leave` to combine lists. Supply each other option once. Staff names and work addresses can stay when a roster or a title identifies staff. Conflicting student evidence takes priority. The details of tier 2 and 3 are found in tables, forms ("Gender: F") and a few fixed phrases. **A sentence that describes someone's health or religion is not found.**

## Supported formats

PDF, Word, PowerPoint, Excel, OpenDocument, RTF, web pages, CSV, Markdown, plain text, notebooks and source code.

The tool reports refused files by reason without printing paths or extensions. It skips unsupported types, damaged documents, password-protected files and scans without enough text. Partial copies can omit unreadable pages, embedded content and attached files. It strips common Markdown image references and embedded media. Use an offline viewer with external content disabled, since rendering behavior varies.

## Limits

- No set of rules finds everything. Look through the copies before you share something sensitive.
- A first name with no last name near it can stay: more than half of them without a class list, and with one those that are everyday words. So can details that identify someone without naming them, such as "the only exchange student in the lab".
- An assistant that can open any folder on your computer can still open the originals. Give it access to the redacted folder only.
- The copies are not anonymous. A label still stands for one person, and what is left can point to them. Ontario's privacy commissioner calls this pseudonymization, and such data generally remains personal information.
- This is a tool, not legal advice, and is not endorsed by any university or by the Province of Ontario.

## Node.js API

Install the package locally in your project.

```sh
npm install https://github.com/MattModeCode/fippa-redact/releases/latest/download/fippa-redact.tgz
```

In a CommonJS script, pass the input paths and output directory to `redactFiles`.

```js
const { redactFiles } = require('fippa-redact');

redactFiles({ inputs: ['My course'], output: 'For review' }).catch(() => {
  console.error('Redaction failed.');
  process.exitCode = 1;
});
```

The API returns sensitive paths and can return original values. Keep its results and errors out of logs. See the [module exports](lib/index.js) for lower-level functions including `redact`, `buildPeople` and `loadNames`.

[Avenue Sync](https://github.com/MattModeCode/avenue-sync) uses it to keep classmates' details away from assistants that read McMaster's Avenue to Learn.

## Licence

[MIT](LICENSE). See [NOTICE.md](NOTICE.md) for the word lists and the PDF reader.
