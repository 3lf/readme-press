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
