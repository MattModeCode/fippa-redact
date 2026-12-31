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

Open `My course (redacted)` to review the copies. Running the command again updates them. Pass multiple files or folders together and use `-o` to choose an output directory.

```sh
fippa-redact "My course" --names classlist.csv -o "For review"
fippa-redact show "For review"
```

`show` requires an interactive terminal for both input and output. It refuses redirected input or output. Your user folder keeps where each value stands and a keyed hash of it, never the value itself. The command reads the hidden values from the originals when you ask to see them.

### Format

| `--format` | A Word document becomes |
| --- | --- |
| `markdown` (default) | `report.docx.md`, with its headings, lists and tables |
| `text` | `report.docx.txt`, words only |
| `same` | `report.docx`, a Word, PowerPoint or Excel file again. A PDF stays a PDF |

PDF and RTF files give their text without headings. Files that are text already, such as `.csv`, `.txt` and `.py`, keep their type. Bold and italic are left out, because a name that is half bold would escape the rules.

With `--format same`, the file is built anew and keeps its text, styles, tables, headers, footers and slide notes. Pictures, charts, diagrams, comments, tracked changes, links, macros, authors and linked files are left out, because they can hold details nobody checked. Each copy is read again before it is kept. OpenDocument, RTF and web pages, and anything that does not pass that check, become Markdown instead, and the command says so.

A PDF is drawn again on empty pages with the same letters, sizes, colours, lines and tables. Nothing is copied out of the original file, so there is no text under a black box, no earlier version and no author to find. The rest of a line with a label is laid out again, because the exact gap would tell how long the hidden name was. A picture becomes a pale box, and curved drawings, such as a signature or the line of a graph, are left out. Links, bookmarks, comments and what was typed into form fields are not in the copy. The letters are compared with what they claim to be, which only works for the Latin alphabet, so a PDF with ordinary text in another one, such as Chinese, becomes Markdown. Three things can still hint at the length of a name: where a paragraph breaks its lines, how wide a table made itself for its longest cell, and what else a page moved to make room.

### Consistency

A detail that one file gives away is hidden in all of them: a birth date caught beside "Date of birth:" also goes where it stands alone, and in other ways of writing it. The same value gets the same label everywhere, and keeps it when you add files and run the command again. Delete the folder with the copies to start the labels over.

> [!NOTE]
> The hash keeps labels stable. Someone who can read your user folder could test guesses against it, but could also read the originals.

### Review

Some first names are also words, and a last name may belong to someone else. When the tool cannot tell, it leaves the word and lists it for you.

```sh
fippa-redact review "For review"
```

Like `show`, it only prints to your own terminal. Add a name to the class list to hide it next time, or a word to the `--keep` file.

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

`fippa-redact --help` lists everything that `--hide` and `--leave` take. Names and work addresses of staff stay, because FIPPA does not count them as personal information: people with a role such as Instructor in the class list, and anyone the document calls Prof., Dr., Instructor or TA. The details of tier 2 and 3 are found in tables, forms ("Gender: F") and a few fixed phrases. **A sentence that describes someone's health or religion is not found.**

## Supported formats

PDF, Word, PowerPoint, Excel, OpenDocument, RTF, web pages, CSV, Markdown, plain text, notebooks and source code.

**Anything it cannot check is not copied**, and it tells you which kinds of files those were: pictures, scans, videos, zip files, old `.doc` files, and documents with a password. The copies are Markdown or plain text, so pictures inside a document, its author, comments that were deleted and other hidden data are left behind too.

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

See the [module exports](lib/index.js) for lower-level functions including `redact`, `buildPeople` and `loadNames`.

[Avenue Sync](https://github.com/MattModeCode/avenue-sync) uses it to keep classmates' details away from assistants that read McMaster's Avenue to Learn.

## Licence

[MIT](LICENSE). See [NOTICE.md](NOTICE.md) for the word lists and the PDF reader.
