// The room on the page in em, in steps of 4%. These steps follow the text size in every reader.
// Apple Books applies its text size again to a font size in cqi or vw, so those units overflow.
const rooms = Array.from({ length: 56 }, (_, i) => (48 * 0.96 ** i).toFixed(1));
const steps = rooms.slice(1).map((em, i) => (
  `@container (max-width: ${rooms[i]}em) { .equation > *, .columns > code, .table-wrap > table { --room: ${em}; } }`)).join('\n');

export const stylesheet = `

body { margin: 0 5%; line-height: 1.72; overflow-wrap: anywhere; }
body:lang(fa) { line-height: 1.95; }
h1,h2,h3,h4,h5,h6 { line-height: 1.45; break-after: avoid; }
h1 { font-size: 1.65em; border-block-start: .18em solid #279c8b; padding-block-start: .8em; }
h2 { font-size: 1.29em; margin-block-start: 1.8em; }
h3 { font-size: 1.12em; }
@media (max-width: 24em) { h1 { font-size: 1.27em; } h2 { font-size: 1.16em; } }
/* Do not leave out widows: Apple Books then uses 2, and its WebKit loses a line at some page breaks. */
p { margin: .85em 0; orphans: 2; widows: 1; }
ol,ul { padding-inline-start: 1.5em; }
/* Some readers set break-word for links. Then a long link makes a table column too wide. */
a { color: #005966; text-decoration: underline; text-underline-offset: .2em; overflow-wrap: anywhere; }
code { font-family: monospace; font-size: .89em; }
pre { margin: 1.3em 0; border-inline-start: .2em solid #279c8b; background: rgba(113,143,172,.11);
  padding: .8em; text-align: start; line-height: 1.5; white-space: pre-wrap;
  word-wrap: break-word; overflow-wrap: anywhere; tab-size: 4; }
@media (max-width: 30em) { .columns { padding-inline: .4em; } } /* A text table needs the room. */
/* A Persian prompt or message in a fence is text, not code. */
pre[dir="rtl"], code[dir="rtl"] { font-family: inherit; font-size: .95em; }
pre[dir="rtl"] { line-height: 1.9; }
pre code { white-space: inherit; }
figure { margin: 1.2em 0; text-align: center; break-inside: avoid; }
img { max-width: 100%; height: auto; vertical-align: middle; }
figure img { max-height: 85vh; object-fit: contain; }
.formula { display: inline-block; max-width: 100%; vertical-align: middle; }
.equation { display: block; margin: 1em 0; text-align: center; break-inside: avoid; }
.equation, .columns, .table-wrap { container-type: inline-size; }
td .equation, th .equation, td .columns, th .columns { container-type: normal; }
/* Without this rule, Chromium makes a table column narrower than a formula in it. */
math { overflow-wrap: normal; }
/* The parts of a wide formula wrap like words. In a display formula, the next line is indented. */
.parts bdi { display: inline-block; max-width: 100%; box-sizing: border-box; }
.parts.equation { line-height: 1.2; }
.parts.equation bdi { padding-inline-start: 1em; text-align: start; }
.parts.equation bdi > :first-child { margin-inline-start: -1em; }
.parts.equation math { margin-block: .2em; }
/* Make a formula, a table or a text table smaller if it does not fit. --width is an estimate in em. */
@supports (container-type: inline-size) {
.equation > * { font-size: calc(1em * min(1, var(--room, 99) / var(--width, 1))); }
/* Each column is as wide as its longest word. Below 60% of the font size, words can break.
   A browser starts from 13px and not 16px for monospace text, but not below a size with calc(). */
.table-wrap > table { font-size: calc(.94em * clamp(.6, var(--room, 99) / var(--width, 1), 1)); }
.table-wrap code { font-size: .723em; }
.table-wrap th, .table-wrap td { --column: 0; min-width: calc(1em * var(--column) * min(1, var(--room, 99) / var(--width, 1) / .6)); }
/* Keep the columns of a text table. The smallest size is 9px, .778 of the normal 11.6px. After that,
   set the letters up to 6% closer. If the rows still do not fit (--long is 1), keep the normal size. */
.columns > code { --normal: var(--code, .89); --least: calc(.778 * var(--normal)); --fit: calc(var(--room, 99) / var(--width));
  --long: clamp(0, 999 * (.94 * var(--least) - var(--fit)), 1);
  font-size: calc(1em * max(clamp(var(--least), var(--fit), var(--normal)), var(--long) * var(--normal)));
  letter-spacing: calc(.6em * clamp(-.06, var(--fit) / var(--least) - 1, 0) * (1 - var(--long))); }
${steps}
}
.formula img { background: white; padding: .12em; box-sizing: border-box; }
.formula:not(.equation) img { max-height: 2.4em; }
/* Do not use a scroll box for a table. Chromium does not split it between two pages, and the
   page mode of WebKit does not draw it if the table is too wide. */
.table-wrap { margin: 1em 0; }
table { border-collapse: collapse; font-size: .94em; min-width: 100%; }
th,td { box-sizing: border-box; text-align: start; vertical-align: top; padding: .4em; border-bottom: 1px solid rgba(128,128,128,.4); }
th,tr:nth-child(even) { background: rgba(113,143,172,.11); }
td img.small { width: 1.8em; margin-inline-end: .5em; }
/* The bar of a chart is a stretched picture. Apple Books sets contain for each picture, and then each bar is a thin line. */
img[style*="height:"] { object-fit: fill; }
/* The limit of 5% keeps room for formulas and long words if the text is large. */
blockquote,.callout,.answer-details { margin: 1em 0; border-inline-start: .2em solid #db9043;
  padding: .3em 1em; padding-inline: min(1em, 5%); background: rgba(219,144,67,.08); }
.answer-summary { font-weight: bold; }
.rp-example, .notes { font-size: .9em; }
.notes { margin-block-start: 2.4em; border-block-start: 1px solid #279c8b; }
.notes ol { padding-inline-start: 1.7em; }
.title { margin: 8% auto; padding: 1.6em 1.2em; border: .12em solid #279c8b; }
.title h1 { margin: 1.5em 0 0; text-align: start; }
.title p { margin: .8em 0; }
.title .byline { font-size: 1.2em; font-weight: bold; }
.cover { margin: 0; text-align: center; }
/* A reader can measure the cover before it sets the frame height. */
.cover img { max-height: 42rem; object-fit: contain; }
nav ol { list-style: none; padding: 0; }
nav ol ol { padding-inline-start: 1.2em; margin-block-end: .8em; }
nav li { padding: .35em 0; }
nav > ol > li { border-bottom: 1px solid rgba(128,128,128,.45); }
nav li li { font-size: .94em; }
nav a { color: inherit; text-decoration: none; }
nav > ol > li > a { font-weight: bold; }
@media (prefers-color-scheme: dark) {
  body { color: #f7f7f7; background: #191c21; }
  a { color: #88dfe2; }
}
`;
