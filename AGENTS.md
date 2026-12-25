# Working on this project

- Never put a real person's details in code, tests, issues or commit messages. Everyone in the tests is invented.
- Command output and errors must never contain anything that was hidden, not even part of a file name. `show` is the one exception, and only in a person's terminal.
- When something cannot be checked, refuse it. Never pass it on half-checked.
- The rules in `lib/redact.js` are pure and also run inside Avenue Sync. A new rule needs a test for what it hides and one for ordinary text it leaves alone.
- `npm test` runs everything in about a second. After changing a word list, run `npm run build:names` and commit `data/names.bin`.
- Release: raise `version` in `package.json`, merge, then push the tag `vX.Y.Z`.
