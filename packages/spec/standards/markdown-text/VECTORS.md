# Test vectors for Markdown Text for MUDs

`markdown-test-vectors.json` holds inputs and the result a client must reach for each. A client author feeds each input to their parser and compares what comes out with `lines` and `messages`.

The vectors describe meaning, not appearance. They say a line is a level 2 heading with the text `Hello`. They do not say how large to draw it, what bullet to print, or how to pad a table.

## The file

```json
{
  "version": 1,
  "osc": 67,
  "vectors": [ … ]
}
```

`osc` is the number in the escape sequences the inputs use.

## A vector

```json
{
  "id": "emphasis-bold",
  "group": "emphasis",
  "rule": "Two stars on each side make bold",
  "stock": "same",
  "input": ["\u001b]67;1\u001b\\**Bob** waves\n\u001b]67;0\u001b\\"],
  "messages": [{}],
  "lines": [
    {"kind": "paragraph", "text": "Bob waves", "message": 0,
     "spans": [{"start": 0, "length": 3, "bold": true}]}
  ]
}
```

| Field | Meaning |
|---|---|
| `id` | A unique name. |
| `group` | The part of the standard the vector tests. |
| `rule` | The rule, in one sentence. |
| `stock` | `same` if a stock GitHub-flavored Markdown parser with line breaks turned on gives the same structure. `differs` if the standard departs from it. `n/a` if the vector is about sequences, color, marks, task changes, table hints or sections. |
| `input` | What the server sends, played in order. A string is bytes as UTF-8. `{"telnet": "GA"}` is a telnet go-ahead and `{"telnet": "EOR"}` an end-of-record. |
| `messages` | One object for each on sequence, in order, including one whose message holds no lines. A message runs to the next off or on sequence. The object holds the message's `mark` and `id` as they stand after the whole input. `mark` is left out for no mark, `none` or a value the standard does not define. It also holds the message's table hints as its on sequence sent them: `grid` (`none`, `rows`, `cols` or `all`), `stripes` (`none` or `rows`) and `rowheaders` (the number 1). A hint is left out when it was not sent or its value is not one the standard defines; unlike a mark, `none` is kept, because it asks for something. |
| `lines` | One object for each line the client shows, in order. |

Fence lines, table delimiter rows, and `<details>` and `</details>` lines are not shown, so they have no entry in `lines`.

## A line

| Field | On | Meaning |
|---|---|---|
| `kind` | every line | `plain` (not Markdown), `blank`, `paragraph`, `heading`, `item`, `continuation`, `code`, `tableHeader`, `tableRow`, `rule` or `summary`. |
| `text` | every line but table lines | The line's own text with markers removed. It holds nothing a client adds: no bullet, no quote bar, no padding. |
| `message` | every line but `plain` | Index into `messages`. |
| `spans` | any line with styled text | Styled ranges of `text`. |
| `level` | `heading` | 1 to 6. |
| `quote` | lines in a block quote | Depth, from 1. |
| `list` | `item`, `continuation` | Depth, from 1. |
| `marker` | `item` | `bullet` or `ordered`. |
| `number` | ordered `item` | The item's number, as a JSON integer. |
| `task` | task `item` | `open` or `done`, as it stands after the whole input: a change sequence may tick or clear it. |
| `language` | `code` | The fence's info string, when it has one. |
| `section` | lines in a collapsible section | Depth, from 1. A `summary` carries the depth of the section it opens. A section with no summary line still has a `summary` entry, with empty text. |
| `open` | `summary` | `true` when the section starts open. |
| `align` | `tableHeader` | One of `left`, `center`, `right`, `none` for each column. |
| `cells` | `tableHeader`, `tableRow` | One `{"text": …, "spans": […]}` for each cell, with `spans` left out when the cell has none. A table line has `cells` in place of `text`. |

A field that would hold its default (depth 0, no task, not open) is left out. A `blank` line carries only `quote` and `section`, never `list`. A `code` line's text carries no `code` span; that span marks code spans inside other text.

## A span

`start` and `length` count UTF-16 code units in the text the span belongs to. Spans are in order and do not overlap. A stretch of text with two attributes is one span carrying both.

| Field | Meaning |
|---|---|
| `bold`, `italic`, `strike`, `code` | Set by Markdown. `true` when present. |
| `link` | `{"destination": …, "title": …}`, for a Markdown link or an OSC 8 hyperlink. `title` is left out when the link has none. The destination is as parsed; whether the client acts on its scheme is the OSC 8 standard's business. |
| `fg`, `bg` | A color set by an SGR sequence, written as the SGR parameters that set it: `"31"`, `"38;5;208"`, `"38;2;255;136;0"`. |
| `underline`, `reverse`, `blink` | Set by SGR. `true` when present. |

## Checking the file

```
python3 check_vectors.py
python3 check_vectors.py --require-coverage
```

The first checks the file's shape. The second also checks that every id listed below is present and that the file holds no others. Both print `OK: <n> vectors` on success.

## Required ids

- `switch-on-off`
- `plain-outside-markdown`
- `switch-bel-terminator`
- `switch-on-midline`
- `switch-off-midline`
- `switch-on-while-on`
- `switch-on-while-on-ends-fence`
- `switch-unknown-parameter`
- `switch-unknown-first-field`
- `switch-prompt-ga`
- `switch-prompt-eor`
- `switch-off-while-off`
- `off-inside-fence`
- `off-inside-table`
- `off-inside-section`
- `off-inside-list`
- `switch-unterminated-sequence`
- `table-header-pending-at-prompt`
- `table-ends-at-prompt`
- `switch-header-pending-at-off`
- `switch-on-midline-while-on`
- `switch-sgr-before-on`
- `switch-long-sequence`
- `lines-two-paragraphs`
- `lines-blank`
- `lines-leading-spaces-dropped`
- `lines-four-spaces-not-code`
- `lines-trailing-spaces-dropped`
- `lines-tab-indent`
- `lines-tab-after-marker`
- `review-crlf`
- `review-spaces-only-line`
- `heading-level-2`
- `heading-levels`
- `heading-seven-hashes`
- `heading-no-space`
- `heading-closing-hashes`
- `heading-empty`
- `heading-only-closing-hashes`
- `heading-after-paragraph`
- `heading-inline-markup`
- `heading-in-quote`
- `heading-text-then-dashes`
- `heading-text-then-equals`
- `emphasis-italic-star`
- `emphasis-italic-underscore`
- `emphasis-bold`
- `emphasis-bold-underscore`
- `emphasis-bold-italic`
- `emphasis-strike`
- `emphasis-single-tilde`
- `emphasis-nested`
- `emphasis-intraword-star`
- `emphasis-strike-bold`
- `emphasis-three-styles`
- `emphasis-italic-inside-bold`
- `emphasis-underscores-around-star`
- `emphasis-bold-code-span`
- `emphasis-unclosed`
- `emphasis-not-across-lines`
- `emphasis-escaped-star`
- `review-intraword-underscore`
- `review-spaced-stars`
- `code-span`
- `code-span-double-backtick`
- `code-span-strips-one-space`
- `code-span-keeps-markup`
- `code-span-unclosed`
- `code-fence-backticks`
- `code-fence-tildes`
- `code-fence-longer-close`
- `code-fence-shorter-does-not-close`
- `code-fence-language`
- `code-fence-markdown-inside`
- `code-fence-blank-line`
- `code-fence-unclosed`
- `code-fence-indented`
- `code-fence-close-with-spaces`
- `code-fence-close-with-text`
- `code-fence-backtick-in-info`
- `code-fence-in-quote`
- `code-fence-after-list`
- `list-bullet-markers`
- `list-ordered-dot`
- `list-ordered-paren`
- `list-numbers-as-sent`
- `list-nested`
- `list-nested-three`
- `list-ordered-in-bullet`
- `list-continuation`
- `list-task`
- `list-item-inline-markup`
- `list-indented-first-item`
- `list-blank-line-between`
- `list-after-paragraph`
- `list-ordered-after-paragraph`
- `list-ends-at-unindented-line`
- `list-marker-alone`
- `list-marker-no-space`
- `list-heading-in-item`
- `review-emote-star`
- `list-child-under-task`
- `list-task-ordered`
- `list-partial-indent`
- `list-continuation-closes-nested`
- `list-heading-ends-list`
- `list-marker-in-item`
- `list-ends-at-quote`
- `list-task-uppercase`
- `list-task-no-text`
- `quote-one-level`
- `quote-no-space`
- `quote-two-levels`
- `quote-list`
- `quote-nested-list`
- `quote-blank`
- `quote-after-paragraph`
- `quote-ends-at-unmarked-line`
- `rule-dashes`
- `rule-stars`
- `rule-underscores`
- `rule-spaced`
- `rule-long`
- `rule-two-dashes`
- `rule-mixed-characters`
- `rule-equals`
- `rule-in-quote`
- `table-two-columns`
- `table-alignment`
- `table-no-trailing-pipe`
- `table-header-only`
- `table-inline-markup`
- `table-escaped-pipe`
- `table-short-row`
- `table-long-row`
- `table-no-delimiter`
- `table-delimiter-count-mismatch`
- `table-row-row-delimiter`
- `table-ends-at-blank`
- `table-ends-at-other-line`
- `table-no-leading-pipe`
- `table-in-quote`
- `table-empty-header`
- `table-empty-header-color`
- `hints-all-three`
- `hints-grid-values`
- `hints-stripes-values`
- `hints-unknown-value-ignored`
- `hints-last-valid-wins`
- `hints-new-message-resets`
- `hints-not-on-a-mark-change`
- `hints-kept-on-a-mark-change`
- `review-midline-pipe`
- `link-inline`
- `link-title`
- `link-single-quoted-title`
- `link-angle-destination`
- `link-percent-encoded`
- `link-text-markup`
- `link-autolink-brackets`
- `link-mailto-brackets`
- `link-bare-url`
- `link-bare-url-parens`
- `link-bare-url-trailing-run`
- `link-parenthesized-title`
- `link-config-encoded`
- `link-local-note`
- `link-no-scheme`
- `link-unclosed`
- `link-escaped-bracket`
- `link-reference-style`
- `link-reference-definition`
- `link-image`
- `link-www-not-linked`
- `link-email-brackets-not-linked`
- `link-other-scheme-brackets`
- `literal-html-tag`
- `literal-mxp-tag`
- `literal-entity`
- `literal-trailing-backslash`
- `literal-backslash-letter`
- `literal-escaped-punctuation`
- `literal-angle-comparison`
- `section-collapsed`
- `section-open`
- `section-summary-markup`
- `section-no-summary`
- `section-summary-after-blank`
- `section-nested`
- `section-content-kinds`
- `section-indented-lines`
- `section-details-with-text`
- `section-close-without-open`
- `section-summary-elsewhere`
- `section-in-quote`
- `color-around-marker`
- `color-between-stars`
- `color-before-block-marker`
- `color-bold-keeps-color`
- `color-truecolor`
- `color-underline`
- `color-underline-over-bold-italic`
- `color-underline-red-bold`
- `color-in-code-span`
- `color-in-fence`
- `color-osc8-link`
- `color-osc8-carries-across-lines`
- `color-osc8-covers-markdown-link`
- `sgr-carries-across-lines`
- `sgr-carries-past-off`
- `mark-named-values`
- `mark-hex`
- `mark-unknown-value`
- `mark-none`
- `mark-parameter-order`
- `mark-duplicate-parameter`
- `mark-update`
- `mark-update-while-on`
- `mark-update-unknown-id`
- `mark-update-unknown-value`
- `mark-update-missing-mark`
- `mark-update-missing-id`
- `mark-invalid-id`
- `mark-update-to-none`
- `mark-id-reused`
- `task-check`
- `task-uncheck`
- `task-count-nested-and-quoted`
- `task-not-counted`
- `task-change-unknown-number`
- `task-check-and-uncheck-same`
- `task-change-with-mark`
- `task-change-without-mark`
- `task-number-invalid`
- `task-change-open-message`
- `task-check-and-uncheck-different`
- `task-change-keeps-link`
