# Test data for the code-health scripts

- `src/`: two small source files.
- `lizard.csv`, `lizard.xml`, `lizard.warn`, `lizard.txt`: real output of lizard 1.25.0 on `src/` (`lizard --csv src`,
  `lizard --xml src`, `lizard -w -C 2 src`, `lizard src`), captured in a `python:3.12-slim` container.
- `fake-sast.mjs`, `fake-lizard.mjs`: stand-ins for Opengrep and `lizard --csv` in the unit tests, so that the tests
  need no analyzer on the machine.
- `depcruise.json`: real output of dependency-cruiser 18.7.2 (`depcruise --output-type json skills hooks`, Node 22)
  on a scratch tree with one deliberate break for each rule of the kit's `.dependency-cruiser.cjs`; the module list
  is cut to two entries.
- `import-linter-broken.txt`, `import-linter-kept.txt`: real reports of import-linter 2.17 (`lint-imports`; the kept
  one with `--no-logo`) on a scratch package `app` with a layers contract and a forbidden contract, broken and kept.
- `fake-depcruise.mjs`, `fake-lint-imports.mjs`: stand-ins that print the captured output above, for the unit tests.
