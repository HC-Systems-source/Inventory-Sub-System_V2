'use strict';
// Regenerates setup/DATASTORE_TABLES.md from functions/inventory_api/src/schema.js
//   node setup/gen_schema_doc.js
const fs = require('fs');
const path = require('path');
const { SCHEMA } = require('../functions/inventory_api/src/schema');

const TYPE_LABEL = { varchar: 'Var Char', text: 'Text', double: 'Double', int: 'Int', boolean: 'Boolean', datetime: 'DateTime' };

const out = [
  '# DataStore Tables — create these in the Catalyst console',
  '',
  '> Generated from `functions/inventory_api/src/schema.js`. Do not edit by hand — run `node setup/gen_schema_doc.js`.',
  '',
  'For every table: **Catalyst console → your project → Cloud Scale → Data Store → Create Table**, type the table name exactly, then add each column with **New Column**.',
  'Use exactly these names (lowercase, underscores). ROWID, CREATORID, CREATEDTIME and MODIFIEDTIME are added by Catalyst automatically — do not add them.',
  '',
  'Column settings: leave **Mandatory** and **Unique** OFF for every column. For Boolean columns set **Default value = false**. Var Char max length: 255.',
  '',
  `Total: ${Object.keys(SCHEMA).length} tables, ${Object.values(SCHEMA).reduce((n, t) => n + Object.keys(t.columns).length, 0)} columns.`,
  '',
];
let n = 0;
for (const [table, def] of Object.entries(SCHEMA)) {
  n++;
  out.push(`## ${n}. \`${table}\``, '', `_${def.purpose}_`, '', '| # | Column name | Data type | Notes |', '|---|---|---|---|');
  Object.entries(def.columns).forEach(([col, [type, note]], i) => {
    out.push(`| ${i + 1} | \`${col}\` | ${TYPE_LABEL[type]} | ${note || ''} |`);
  });
  out.push('', '- [ ] Table created and all columns added', '');
}
fs.writeFileSync(path.join(__dirname, 'DATASTORE_TABLES.md'), out.join('\n'));
console.log('Wrote setup/DATASTORE_TABLES.md');
