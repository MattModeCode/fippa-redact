# FIPPA Redact

Hides names, student numbers and other personal details in whole folders of documents, on your own computer, before you share them with ChatGPT, Claude or any other AI assistant.

- **Nothing leaves your computer.** Fixed rules and word lists decide. There is no AI in it and it never goes online.
- **Fast.** A folder of 3,400 PDFs, slides, Word files and notes takes about 5 seconds on a recent laptop.
- **Your originals are never changed.** You get a second folder of text copies to share.
- **You can see what was hidden**, and an assistant that runs commands for you cannot ask for it by accident.

```
Priya Patel (400 123 456) wrote to rohan@example.com
[Person 1] ([Student number 1]) wrote to [Email 1]
```

The same person gets the same label in every document, so the text still makes sense.

## Install

With [Node.js](https://nodejs.org) 22.14 or newer:

```bash
npm install -g https://github.com/MattModeCode/fippa-redact/releases/latest/download/fippa-redact.tgz
```

Without Node.js, on a Mac with an Apple chip (use `mac-x64` for an Intel Mac, `linux-x64` or `linux-arm64` for Linux):

```bash
curl -fsSL https://github.com/MattModeCode/fippa-redact/releases/latest/download/fippa-redact-mac-arm64.tar.gz | tar -xz
```

That puts one program, `fippa-redact`, in the current folder. On Windows, download `fippa-redact-win-x64.zip` from the [latest release](https://github.com/MattModeCode/fippa-redact/releases/latest) and unpack it.

## Use

```bash
fippa-redact "My course"
```

This writes `My course (redacted)`. Give your assistant that folder, and not the original. You can name several files and folders at once, and choose where the copies go with `-o`. Running it again on the same files updates their copies.

To see what was hidden, in a terminal window of your own:

```bash
fippa-redact show "My course (redacted)"
```

It looks the details up in your originals. Only their positions are kept, in your user folder, never the details.

### Give it a class list if you have one

```bash
fippa-redact "My course" --names classlist.csv
```

A CSV or Excel file with headings such as `Last Name, First Name, Email`, or a text file with one name per line. In a test with about 1,300 names from many cultures, nine in ten were found in running text without a list, and all but one with it. With a list, a first name on its own is hidden too, unless it is an everyday word, such as Will, Mark or Grace. If a word is wrongly taken for a name, put it in a file and pass it with `--keep`.

## What it hides

Based on the definition of personal information in Ontario's *Freedom of Information and Protection of Privacy Act* (FIPPA):

| | |
| --- | --- |
| People | full names in any order, then their first or last name alone; names in file and folder names |
| Numbers | student and employee numbers, SIN, health card, passport, licence, bank and credit card numbers |
| Contact details | email addresses, phone numbers, home addresses, social media profiles, usernames |
| Other | birth dates, passwords and access codes |
| Tables | whole columns with a heading such as name, email, student ID, gender, religion, medical notes or accommodations, and rows of people even when nobody listed them |

Grades, dates and the text itself stay. So do the names of places, methods and historical people.

## What it reads

PDF, Word, PowerPoint, Excel, OpenDocument, RTF, web pages, CSV, Markdown, plain text, notebooks and source code.

**Anything it cannot check is not copied**, and it tells you which kinds of files those were: pictures, scans, videos, zip files, old `.doc` files, and documents with a password. The copies are plain text, so pictures inside a document, its author, comments that were deleted and other hidden data are left behind too.

## Limits

- No set of rules finds everything. Look through the copies before you share something sensitive.
- A first name with no last name near it can stay: more than half of them without a class list, and with one those that are everyday words. So can details that identify someone without naming them, such as "the only exchange student in the lab".
- An assistant that can open any folder on your computer can still open the originals. Give it access to the redacted folder only.
- This is a tool, not legal advice, and is not endorsed by any university or by the Province of Ontario.

## Use it in a program

```js
const { redactFiles, redact, buildPeople, loadNames } = require('fippa-redact');
await redactFiles({ inputs: ['My course'], output: 'to share' });
```

[Avenue Sync](https://github.com/MattModeCode/avenue-sync) uses it to keep classmates' details away from assistants that read McMaster's Avenue to Learn.

## Licence

MIT. See [NOTICE.md](NOTICE.md) for the word lists and the PDF reader.
