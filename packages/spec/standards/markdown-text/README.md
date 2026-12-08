# Markdown Text for MUDs — pinned draft

MUDdown's Markdown is the dialect this standard defines (see `SPECIFICATION.md`). These files are a copy of the standard, kept here so that the code, its tests and its reviewers work from the same words.

| File | What it is |
|------|------------|
| `markdown-text-for-muds.mediawiki` | The standard's text: version 1, draft of 1 December 2026. |
| `markdown-test-vectors.json` | The standard's 237 test vectors. |
| `VECTORS.md` | The model the vectors use, and the list of vector ids. |

The files are copies. Do not edit them here: a change to the dialect is a change to the standard, and a new draft replaces all three files together.

`VECTORS.md` mentions `check_vectors.py`, which checks the shape of the vector file. It belongs to the standard and is not copied here.

The tests in `packages/parser`, `packages/telnet` and `packages/client` read `markdown-test-vectors.json` from this directory.
