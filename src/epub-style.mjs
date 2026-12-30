export const stylesheet = `

body { margin: 0 5%; line-height: 1.72; overflow-wrap: anywhere; }
body:lang(fa) { line-height: 1.95; }
h1,h2,h3,h4,h5,h6 { line-height: 1.45; break-after: avoid; }
h1 { font-size: 1.65em; border-block-start: .18em solid #279c8b; padding-block-start: .8em; }
h2 { font-size: 1.29em; margin-block-start: 1.8em; }
h3 { font-size: 1.12em; }
@media (max-width: 24em) { h1 { font-size: 1.27em; } h2 { font-size: 1.16em; } }
p { margin: .85em 0; orphans: 2; widows: 2; }
ol,ul { padding-inline-start: 1.5em; }
a { color: #005966; text-decoration: underline; text-underline-offset: .2em; }
code { font-family: monospace; font-size: .89em; }
pre { margin: 1.3em 0; border-inline-start: .2em solid #279c8b; background: rgba(113,143,172,.11);
  padding: .8em; text-align: start; line-height: 1.5; white-space: pre-wrap;
  word-wrap: break-word; overflow-wrap: anywhere; tab-size: 4; }
pre code { white-space: inherit; }
figure { margin: 1.2em 0; text-align: center; break-inside: avoid; }
img { max-width: 100%; height: auto; vertical-align: middle; }
figure img { max-height: 85vh; object-fit: contain; }
.formula { display: inline-block; max-width: 100%; overflow-x: auto; vertical-align: middle; }
.equation { display: block; margin: 1em 0; max-width: 100%; text-align: center; overflow-x: auto; }
.formula img { background: white; padding: .12em; box-sizing: border-box; }
.formula:not(.equation) img { max-height: 2.4em; }
.table-wrap { max-width: 100%; overflow-x: auto; margin: 1em 0; }
table { border-collapse: collapse; font-size: .94em; min-width: 100%; }
th,td { text-align: start; vertical-align: top; padding: .4em; border-bottom: 1px solid rgba(128,128,128,.4); }
th,tr:nth-child(even) { background: rgba(113,143,172,.11); }
td img.small { width: 1.8em; margin-inline-end: .5em; }
blockquote,.callout,.answer-details { margin: 1em 0; border-inline-start: .2em solid #db9043;
  padding: .3em 1em; background: rgba(219,144,67,.08); }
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
