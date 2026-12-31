## Upgrading from 1.x

**Regenerate copies from your originals in a fresh folder before sharing them.** Existing copies and run records remain on disk and may contain personal details. Version 2 cannot use a 1.x record to verify an output folder or look up labels.

The CLI defaults to Markdown for converted documents and writes to `Redacted` or a numbered sibling. If your script depends on specific paths or plain text, set `-o` and `--format text` explicitly. Text-based files keep their extensions. The Node.js API defaults to plain text.

## Choosing what to hide

- Choose a privacy tier with `--tier 1`, `2` (default) or `3`. Tier 3 includes grades and groups. Use `--hide` and `--leave` for individual categories. Include staff with `--hide staff`.
- The rules check filenames, multiline table cells, private form answers and credentials. They recognize more name spellings, encoded characters and contact details.
- Labels carry across files and reruns. Use `review` to inspect uncertain words in masked excerpts. Use `show` in a private terminal to see the original values.

## Document handling

- JSON and JSON Lines copies preserve valid syntax around escaped line breaks and hidden numeric values. A hidden number becomes a string label.
- Jupyter notebook copies join source fragments before checking them and omit outputs, attachments and metadata.
- `--format same` rebuilds Word, PowerPoint, Excel and PDF files when the tool can verify the result. Excel copies use cached values without formulas. The tool refuses detected PDF text overlays and reports omitted attachments.

## Reruns and automation

- The tool checks the existing copies before replacing them, blocks competing writers and stages a complete set privately. Repeat an interrupted command to recover.
- Run records are encrypted and authenticated. Keep the state folder private because it contains the local key. Earlier records can contain paths in plain text.
- `--strict` gives scripts a nonzero exit status for refused files and partial copies. The tool still writes the copies it can check.

Read the [guide](https://github.com/MattModeCode/fippa-redact/blob/v2.0.0/README.md) for examples, privacy limits and record locations.
