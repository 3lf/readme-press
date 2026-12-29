import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { transformReadme } from '../src/transform.mjs';

const fixture = fileURLToPath(new URL('./fixtures/basic/readme-press.config.mjs', import.meta.url));
const prefix = '# Introduction\n\n# Contents\n\n# Building a reliable book\n\n## Totals\n\n';

for (const type of ['HTML', 'GFM']) {
  for (const rows of [6, 12, 13]) {
    test(`${type} table uses ${rows} rows including its header and ignores whitespace between cells`, async () => {
      const config = await loadConfig(fixture);
      config.security.rawHtml = 'trusted';
      config.contentRules.tableClassRules = [{ headerContains: 'A | B', className: 'matched' }];
      const body = Array.from({ length: rows - 1 }, (_, index) => index + 1);
      const table = type === 'HTML'
        ? `<table>
  <thead>
    <tr>
      <th>A</th>
      <th>B</th>
    </tr>
  </thead>
  <tbody>
    ${body.map((n) => `<tr><td>${n}</td><td>two words</td></tr>`).join('\n    ')}
  </tbody>
</table>`
        : ['| A | B |', '| - | - |', ...body.map((n) => `| ${n} | two words |`)].join('\n');
      const { chapters } = await transformReadme(prefix + table, config);
      const html = chapters[1].html;
      assert.equal(html.includes('table-wrap--long'), rows > 12);
      assert.equal(html.includes('heading-table-group'), rows <= 12);
      assert.match(html, /table-wrap matched/u);
      assert.equal(html.match(/<tr>/gu).length, rows);
      assert.equal(html.match(/two words/gu).length, rows - 1);
    });
  }
}
