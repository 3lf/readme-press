# Equations and code from a source file

Both features are optional. The Markdown stays readable on GitHub. Add these keys to the book configuration.

```js
{
  projectRoot: '.',
  math: true,
  examples: { root: 'examples' },
}
```

## Equations

Use GitHub syntax for prose, display equations, or a math fence.

```markdown
The area is $A = \pi r^2$.
The first value is $`x_1`$.

$$
x = \frac{a}{b}
$$
```

````markdown
```math
\begin{pmatrix}
  1 & 2 \\
  3 & 4
\end{pmatrix}
```
````

Put single dollar signs next to the formula, without inner spaces.
Use `\$` for an ambiguous literal dollar sign.
Normal code fences and code spans keep their dollar signs.
Put equations in the body. Headings and bookmarks use plain text.

Press uses KaTeX with local fonts. It isolates formulas from adjacent Persian or Arabic text.
GitHub and KaTeX support different commands. Press rejects unsafe TeX commands and reports the source file and line.
Press checks display widths after layout. If a display exceeds its column, split it across lines.
Each edition uses its own column width. Press does not shrink the font to hide overflow.

## Named examples

Use the repository root for `projectRoot`. Press resolves `examples.root` relative to the configuration file.
Paths in markers are relative to that folder. They must stay inside it, including through symbolic links.

Put this code in `examples/area.py`.

```python
# region area
def area(width, height):
    return width * height
# endregion
```

Use a standalone source marker before the code block in Markdown.

````markdown
<!-- src: area.py#area -->
```python
def area(width, height):
    return width * height
```
````

The example stays visible on GitHub. Press reads the local file and never runs the example.
Use `# region name` with `# endregion`, or use corresponding `//` or HTML comments.
Use a unique region name. Omit `#area` to select the whole file.

| Marker | Check |
|---|---|
| `<!-- src: area.py#area exact -->` | Default. Compare all lines after removal of common indentation and blank boundary lines. |
| `<!-- src: area.py#area excerpt -->` | Compare consecutive lines in order. Put `...` on its own line for a gap. |
| `<!-- src: area.py#area educational -->` | Check that the target exists. Label the example as a teaching example. |

Press adds a link to the file and line range at the source commit.
Set `examples.ref` to a full commit ID or a version tag such as `v1.2.3` to override the commit.
Set this option if the build has no Git commit.
Use a checkout that matches the selected revision. Press does not fetch the remote repository to verify the revision.
The fingerprint includes local example files. If an example file changes after the build, rebuild before QA.

## Recorded output

Save the real output in `examples/results.json`. Give each run a unique ID.
Use letters A to Z, letters a to z, digits, periods, underscores or hyphens.

```json
{
  "rectangle": ["width = 2", "height = 3", "area = 6"],
  "square": { "text": ["width = 2", "area = 4"] }
}
```

Add `recordings` under `examples`. Use one path or an array of paths.
Each path must stay inside `examples.root`. Press reads the UTF-8 JSON files without execution.

```js
{
  examples: {
    root: 'examples',
    recordings: 'results.json',
  },
}
```

Put the run ID immediately before a text fence.

````markdown
<!-- out: rectangle -->
```text
width = 2
...
area = 6
```
````

An excerpt can start or stop at any row. Keep adjacent rows together.
Use `...` on a separate line for a gap. Press ignores blank rows and trailing spaces.
It checks indentation, punctuation, values and order. It reports a mismatch at the exact Markdown line.
The CLI reports the file, line and run ID without the output values.
Keep API error details private. They can contain the actual and expected output.

For a table with only selected rows, set `examples.selectedRows` to the list of applicable run IDs.
Press then permits gaps without `...` only for those runs. The order and values must still match.

QA checks the original bytes of all recording files. Rebuild after a change.
With a source map, each output block includes its `recording` ID and the pages that show the block.

## Notes for code lines

Keep the code easy to copy. Add notes below the block with `examples.notes`.
Use the file and region from the source marker as the key.
For each note, give the complete code line, a short title and an explanation.

```js
{
  examples: {
    root: 'examples',
    notes: {
      'area.py#area': [
        ['return width * height', 'Area', 'Multiply the two side lengths.'],
      ],
    },
  },
}
```

Each line must occur once in the selected source and once in the displayed code.
Press ignores spaces at the start and end of that line.
It rejects unused notes, repeated excerpts with the same note key and duplicate notes for one line.

Press numbers lines from the start of the displayed code. It uses Persian labels for Persian books and English labels otherwise.
The note text stays outside the code. The source map lists the line numbers in `noteLines`.
In an EPUB, lines can wrap. There a small number marks each noted line, and its note starts with the same number.
The numbers come from the style sheet, so a copy of the code does not contain them.
The line number stays in the note for a screen reader and for a reader without CSS.
