# Check an exercise and build a bilingual index

A valid link can point to the wrong solution. Tell README Press which question, hint and answer belong together.
Keep normal Markdown links in the book so readers can follow them on GitHub.

## Use an explicit list

Save this example as `study.json`.

```json
{
  "files": ["lesson.md", "solutions.md"],
  "language": "en",
  "exercises": [
    {"question": "lesson.md#quiz", "hint": "lesson.md#hint", "answer": "solutions.md#result"}
  ],
  "terms": [
    {
      "term": "Temperature",
      "aliases": ["دما"],
      "definition": "A value that changes the distribution of token probabilities.",
      "explanation": "lesson.md#temperature",
      "example": "lesson.md#example"
    }
  ]
}
```

A question must link to its answer. The answer must link back to that question.
If you give a hint ID, the question must also link to it.
Use separate sections for the question, hint and answer. Two aliases for the same heading count as one section.
Links can use either alias. Use each section in only one exercise.
The tool checks each heading up to the next heading at the same or a higher level.
You can put a permanent anchor such as `<a id="quiz"></a>` on its own line before a heading.

All configured references need a fragment in a listed file.
Use paths from `projectRoot`, which defaults to the config folder.
A relative root starts at the config folder.
Links in the source files stay relative to their own files.

Run these commands. Select a new name for the Markdown output.

```bash
npx readme-press study --config study.json
npx readme-press study --config study.json --markdown > index-preview.md
```

The first command writes a JSON report to standard output.
The second writes Markdown tables with ordinary links for use in the project root.
Use `"language": "fa"` for Persian labels. You can keep aliases in either language.
A broken relationship gives a nonzero exit code and suppresses the Markdown.
Never redirect the command to a source file. The shell truncates that file before the command starts.

## Use existing Markdown links

Use `"harvest": true` to discover pairs in the listed files. You can omit the explicit lists.
Use a distinct prefix for each exercise in a file, as in this example.

```markdown
<a id="first-try"></a>

## Question

What changes? [Read the answer](#first-answer).

<a id="first-answer"></a>

## Answer

The probability changes. [Return to the question](#first-try).
```

The check also recognizes `first-hint` in that file.
Use a heading fragment or a standalone anchor at the start of a line.
Other conventions and cross-file exercises need an explicit pair.

To import a glossary, use the first two cells of each Markdown row.
The first cell contains the term and optional aliases separated by `<br>`.
The second contains a short definition and **both** direct links.
Use the labels `Explanation` and `Example`, or `توضیح` and `مثال`.

```markdown
| Term | Meaning |
|---|---|
| Temperature<br>دما | A control for probabilities. [Explanation](lesson.md#temperature) · [Example](lesson.md#example) |
```

The author selects these destinations. The check does not infer the meaning of a term.

## Include page numbers

Set `manifest` to a local build manifest, for example `dist/manifest.json`.
List the same source files in build order. Use the same root as the source map.
The tool verifies the source, map and PDF hashes before it reads the primary edition.
The index uses the first page with a visible heading box. Older maps without boxes use the first listed page.
For a mapped heading, the index shows its printed label if available. Otherwise it shows the physical PDF page.
A destination without a mapped heading keeps its GitHub link.

The API is `await runStudy({ configFile: 'study.json' })`.
Inspect `ok`, `diagnostics`, `exercises`, `terms` and `markdown` before you use the result.
