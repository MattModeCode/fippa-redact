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
    <a href="#what-it-hides">Privacy tiers</a> ·
    <a href="#supported-formats">Formats</a> ·
    <a href="#review-the-copies">Review</a> ·
    <a href="#limits">Limits</a> ·
    <a href="#nodejs-api">Node.js</a>
  </p>
</div>

FIPPA Redact checks document text, filenames and folder names for personal information. It writes copies to a separate folder and leaves the originals alone. Redaction runs on your computer using local rules and word lists. It requires no internet connection or AI service.

```diff
- Please email unit17@example.invalid about student 400 123 456.
+ Please email [Email 1] about student [Student number 1].
```

The same detail can appear in a spreadsheet, a report and a filename. FIPPA Redact uses consistent labels across the batch so you can follow a conversation without seeing the original values.

> [!IMPORTANT]
> **Review the contents and names of the copies before sharing them.** A name can slip through, and the surrounding details can still identify someone. Give an assistant access only to the copies you approve.

## Install

With [Node.js](https://nodejs.org) 22.14 or later, install the command globally.

```sh
npm install -g https://github.com/MattModeCode/fippa-redact/releases/latest/download/fippa-redact.tgz
fippa-redact --version
```

<details>
<summary>Standalone downloads for macOS, Linux and Windows</summary>

Choose your system, extract the archive and open a terminal in the extracted folder. These programs include the runtime.

| System | Download |
| --- | --- |
| macOS | [Apple silicon](https://github.com/MattModeCode/fippa-redact/releases/latest/download/fippa-redact-mac-arm64.tar.gz) · [Intel](https://github.com/MattModeCode/fippa-redact/releases/latest/download/fippa-redact-mac-x64.tar.gz) |
| Linux | [x64](https://github.com/MattModeCode/fippa-redact/releases/latest/download/fippa-redact-linux-x64.tar.gz) · [ARM64](https://github.com/MattModeCode/fippa-redact/releases/latest/download/fippa-redact-linux-arm64.tar.gz) |
| Windows | [x64](https://github.com/MattModeCode/fippa-redact/releases/latest/download/fippa-redact-win-x64.zip) |

Use `./fippa-redact` on macOS and Linux or `.\fippa-redact.exe` in PowerShell wherever the examples say `fippa-redact`.

</details>

## Usage

```sh
fippa-redact "My course"
```

The command checks the folder and its subfolders. Open `Redacted` beside `My course` to inspect the copies. If another set of files uses that destination, the command tries `Redacted 2`, `Redacted 3` and so on.

You can check several files and folders together. Use `-o` to pick a destination and `--names` to supply a class list.

```sh
fippa-redact "Lab reports" grades.csv --names roster.csv -o "For review"
```

The summary counts distinct labels by category, including matches in filenames. It also reports uncertain words, conversions, partial copies and files it cannot check. It groups refusals by reason to keep private paths out of the terminal.

### Review the copies

```sh
fippa-redact review "For review"
fippa-redact show "For review"
```

| Command | What you see |
| --- | --- |
| `review` | Words that might be names and remain in the copies. Each entry shows a document number and a short excerpt with detected personal details masked. |
| `show` | Original paths and the values behind the labels. Use this on a private screen. |

Both commands require an interactive terminal and refuse redirected input or output. They read the originals and check that the extracted text matches the run record before using saved positions. If a source moves or changes, run redaction again. To process a folder literally named `show` or `review`, use `./show` or `./review`.

### Help the tool recognize names

- `--names roster.csv` accepts CSV or Excel with headings such as `First Name`, `Last Name`, `Email` and `Role`. A text file with one full name per line also works. A list helps the tool recognize first names that appear alone.
- `--keep words.txt` takes a UTF-8 file with one word per line. Use it for ordinary words that the tool mistakes for names. Check the copies for people who share those names.

Keep both lists outside the folder you plan to share. Each file can be up to 16 MiB.

## What it hides

The default is **tier 2**. These settings belong to the tool. Ontario’s *Freedom of Information and Protection of Privacy Act* (FIPPA) defines personal information without assigning tiers.

| Tier | Categories |
| --- | --- |
| 1 | Names, student numbers, usernames, email addresses, phone numbers, home addresses, ID numbers, passwords, access codes and social profiles |
| 2 (default) | All of tier 1 plus birth dates, age, gender, religion, ethnicity, marital status, health, accommodations, finances and criminal records |
| 3 | All of tier 2 plus grades and groups |

To hide grades while keeping group assignments, use tier 3 with an exception.

```sh
fippa-redact "My course" --tier 3 --leave groups
```

A title or class list can identify someone as staff. Their name and work email can remain visible at any tier. Student evidence takes priority when the two roles conflict. To include staff and grades in a tier 2 run, use the following command.

```sh
fippa-redact "My course" --hide staff,grades
```

Run `fippa-redact --help` for the exact category names. You can repeat `--hide` and `--leave` or separate categories with commas. Choose only one action per category and supply other options once.

The rules use context. A heading such as `Medical notes` can protect a whole column, including answers that span several lines. A birth date beside a field label can help the tool recognize the same date elsewhere in the batch. **Sensitive details in free-form prose are easy to miss.** Read descriptions of health, religion and other personal circumstances yourself.

## Supported formats

The tool reads PDF, Word, PowerPoint, Excel, OpenDocument, RTF, HTML, plain text, Markdown, CSV, TSV, JSON, JSON Lines, XML, Jupyter notebooks, calendars, contact cards and source code.

### Choose an output format

```sh
fippa-redact "Lab reports" --format same -o "Rebuilt reports"
```

| `--format` | Example output | What it keeps |
| --- | --- | --- |
| `markdown` (default) | `report.docx.md` | Text with headings, lists and tables where available |
| `text` | `report.docx.txt` | Plain text |
| `same` | `report.docx` | A rebuilt Word, PowerPoint, Excel or PDF document when the tool can verify it |

Text-based files such as `.csv`, `.json`, `.ipynb` and `.py` keep their extensions in every mode. With `same`, OpenDocument, RTF and HTML become Markdown. The tool also tries Markdown when it can check the text but cannot verify a rebuilt file. The summary reports these conversions.

### What happens inside a document

- **Office.** In `same` mode the tool checks text and style attributes, then reads the rebuilt copy again. It omits comments, tracked changes, authors, macros, pictures and embedded files. Excel copies use cached cell results and omit formulas. A missing formula result can cause the tool to refuse a workbook.
- **PDF.** In `same` mode the tool draws text on empty pages and adjusts spacing around labels. It can keep simple lines and boxes. It omits pictures and complex drawings, and refuses pages where it detects an image or fill covering text. Layout can still give clues about the length of a name.
- **JSON and JSON Lines.** The tool decodes strings before checking them, including names and email addresses after escaped line breaks such as `\n` and `\u000a`. It parses the copy again. A hidden number becomes a string label, which can affect software that expects a number.
- **Jupyter.** The tool joins each version 4 notebook cell’s source fragments before checking them. Copies omit original metadata, rich outputs, attachments, execution counts and original cell IDs. Treat notebook cells and source code as text. Redaction does not make code safe to run.
- **Markdown.** The tool removes common image references and embedded media. View copies offline with external content disabled because viewers handle links and markup differently.

### Incomplete runs and scripts

The tool skips unsupported, damaged, locked or oversized files and scans without enough readable text. A partial copy can omit pages, attachments or other content. A successful command can still report refusals and partial copies.

```sh
fippa-redact "My course" --strict -o "Course copies"
```

Use `--strict` in scripts to get a nonzero exit status for any refusal or partial copy. The tool still writes the copies it can check. A write failure, a detected source change during processing or a worker timeout stops the run.

## Reruns and private records

Run the same command to refresh a set of copies. The tool reuses labels where possible and removes generated copies whose sources disappear from the input folder. **Keep your edits outside the destination.** If the tool finds an edit, a link, an unrelated file or a replacement folder, it refuses to overwrite it. Choose a fresh destination with `-o`.

Only one run can write to a destination at a time. The tool checks candidate files in a private temporary folder beside the destination, then swaps folders. The destination can briefly disappear during the swap. After an interruption, leave the temporary files in place and repeat the command with the same destination and state directory.

### Where the records live

Each encrypted run record contains original paths, text positions, fingerprints, a list of copies and keyed hashes for label reuse. The tool reads hidden text from the originals for `show`. **Keep the whole state directory private.** Anyone with access to both the records and the key alongside them can decrypt the paths.

| System | Default state directory |
| --- | --- |
| macOS | `~/Library/Application Support/fippa-redact` |
| Windows | `%APPDATA%\fippa-redact` |
| Linux | `$XDG_STATE_HOME/fippa-redact` or `~/.local/state/fippa-redact` |

Set `FIPPA_REDACT_DATA` to choose a dedicated private directory outside the output. On Unix, the tool requests owner-only permissions for the files and folders it creates.

Records persist until you remove them. To forget all runs, finish any recovery, then remove only the tool’s dedicated state directory. Originals and copies stay in place. Without the records, lookup and reuse of those output folders are unavailable.

## Limits

- Labels make it possible to link details about a person across files. Treat the copies as potentially personal information.
- A first name can also be an everyday word. Two people can share a name, and different spellings can produce different labels. An unusual detail can identify someone even if their name is absent.
- A clean summary cannot establish anonymity or legal compliance. This guide provides no legal advice. The tool has no endorsement from a university or the Province of Ontario.

## Node.js API

Install the package in your project.

```sh
npm install https://github.com/MattModeCode/fippa-redact/releases/latest/download/fippa-redact.tgz
```

The CLI defaults to Markdown and the Node.js API defaults to plain text. Set `format` explicitly to get the same output from both.

```js
const { redactFiles } = require('fippa-redact');

redactFiles({
  inputs: ['My course'],
  output: 'API copies',
  format: 'markdown'
}).then(({ copied, refused, partial }) => {
  console.log('Copies for review', copied);
  if (refused.length || partial.length) process.exitCode = 1;
}).catch(() => {
  console.error('Redaction failed.');
  process.exitCode = 1;
});
```

API results and errors can contain private paths or original values. Log counts only. See the [module exports](lib/index.js) for lower-level functions such as `redact`, `buildPeople` and `loadNames`.

[Avenue Sync](https://github.com/MattModeCode/avenue-sync) uses these rules to protect classmates’ details when assistants read McMaster’s Avenue to Learn.

## Licence

[MIT](LICENSE). See [NOTICE.md](NOTICE.md) for the word lists, PDF reader and XML parser.
