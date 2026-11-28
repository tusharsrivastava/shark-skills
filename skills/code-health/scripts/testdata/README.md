# Test data for the code-health scripts

- `src/`: two small source files.
- `lizard.csv`, `lizard.xml`, `lizard.warn`, `lizard.txt`: real output of lizard 1.25.0 on `src/` (`lizard --csv src`,
  `lizard --xml src`, `lizard -w -C 2 src`, `lizard src`), captured in a `python:3.12-slim` container.
- `fake-sast.mjs`, `fake-lizard.mjs`: stand-ins for Opengrep and `lizard --csv` in the unit tests, so that the tests
  need no analyzer on the machine.
- `depcruise.json`: real output of dependency-cruiser 18.7.2 (`depcruise --output-type json skills hooks`, Node 22)
  on a scratch tree with one deliberate break for each rule of the kit's `.dependency-cruiser.cjs`; the module list
  is cut to two entries.
