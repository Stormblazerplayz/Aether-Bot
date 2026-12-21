# Corrections memory

Aether keeps a list of its own mistakes, and the rule to follow next time. Every answer gets the rules in its prompt, so a mistake that was fixed is less likely to come back.

## What a correction holds

| Field | What it is | Limit |
|---|---|---|
| `view` | Where it happened: the exact screen or part | 200 characters |
| `problem` | What was wrong | 400 characters |
| `rule` | What to do from now on | 300 characters |
| `note` | What was changed to fix it | 400 characters |
| `log` | History lines for the correction; the newest 30 are kept | 30 lines |

A correction is `open` (logged, no fix yet), `fixed` (a fix is written down), or `verified` (fixed, and checked with a picture of the result).

Only the person can mark a correction verified, by attaching a picture in the Corrections window. The server refuses a picture on a correction that is not fixed yet. A verified correction without a picture counts as fixed. Reopening a correction keeps its picture.

When the list holds 2,000 corrections (`kMaxItems`), adding one is refused and nothing is saved.

## What an answer gets

`rules_for_prompt` in `src/corrections.cpp` builds the rules, and `src/turn.cpp` adds them at the start of each turn.

- Order: open first, then fixed, then verified. The newest comes first inside each group.
- Limits: at most 40 rules (`kPromptRules`) and 6,000 bytes of rules (`kPromptChars`) per answer.
- When the list is empty, nothing is added.

## Where it is saved

In the data folder:

- `corrections.json`: the list.
- `corrections/`: one picture per verified correction. PNG, JPEG, GIF or WEBP, up to 5 MB each. A picture always gets a new file name, so an older one is never overwritten.
- `corrections-damaged-<time>.json` or `corrections-repaired-<time>.json`: a copy of the file's text, kept before a damaged or repaired file is changed.

## Routes

| Method and path | What it does |
|---|---|
| GET `/api/corrections` | The list and its counts |
| POST `/api/corrections/add` | Log a correction |
| POST `/api/corrections/fix` | Mark a correction fixed |
| POST `/api/corrections/reopen` | Open it again |
| POST `/api/corrections/verify` | Mark it verified, with a picture |
| GET `/api/corrections/picture/<name>` | Read a saved picture |

## Tool

The `corrections` tool has the actions `list`, `add` and `fix`. It is not a risky tool, so it does not wait for the one-time switch-on that risky tools need. It cannot verify a correction.

## Window

The Corrections button in the header (`#btn-rules`) shows the number of open corrections. The window refreshes every 10 seconds. If a read fails, it shows the error and a Try again button.

## Tests

| Suite | Checks | Result |
|---|---|---|
| `tests/cpp/test_corrections.cpp` | 164 | 0 failed |
| `tests/cpp/test_corrections_store.cpp` | 52 | 0 failed |
| `tests/corrections_check.js` (real page, Playwright) | 36 | `CORRECTIONS PAGE OK` |

Run the two C++ suites with strict warnings:

```
g++ -std=c++17 -Wall -Wextra -Werror -pedantic -Isrc tests/cpp/test_corrections.cpp src/corrections.cpp src/json.cpp src/util.cpp -o test_corrections && ./test_corrections
g++ -std=c++17 -Wall -Wextra -Werror -pedantic -Isrc tests/cpp/test_corrections_store.cpp src/corrections_store.cpp src/corrections.cpp src/json.cpp src/util.cpp -o test_corrections_store && ./test_corrections_store
```

The page check needs Playwright for Node. It starts Chrome from `CHROME_PATH`, or from `/usr/bin/google-chrome` when that file exists:

```
NODE_PATH=<folder that holds playwright> node tests/corrections_check.js
```

CMake builds the two C++ suites as `aether_corrections_tests` and `aether_corrections_store_tests`.
