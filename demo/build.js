'use strict';
// Builds demo/Inventory_Subsystem_Demo.html: the real client screens in one
// self-contained file, with mock_api.js in place of the live API.
// Run: node demo/build.js
const fs = require('fs');
const path = require('path');

const client = path.join(__dirname, '..', 'client');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const script = (code) => `<script>\n${code.replace(/<\/script/gi, '<\\/script')}\n</script>`;

let html = read(client, 'index.html');
html = html
  .replace(/<title>.*<\/title>/, '<title>Inventory Subsystem — Demo</title>')
  .replace(/<link rel="stylesheet"[^>]*>/, `<style>\n${read(client, 'css', 'app.css')}
.demo-tag { background: #fef3c7; color: #b45309; border-radius: 999px; padding: 3px 10px; font-size: 11px; font-weight: 600; white-space: nowrap; }
.demo-role { display: flex; align-items: center; gap: 8px; font-size: 12px; color: #64748b; white-space: nowrap; }
.demo-role select { width: auto; height: 32px; font-size: 12.5px; }
</style>`)
  .replace(/\s*<!-- Catalyst Web SDK[\s\S]*?init\.js"><\/script>/, '')
  .replace('<div class="crumbs" id="crumbs"></div>',
    '<div class="crumbs" id="crumbs"></div><span class="demo-tag" title="Sample data only. Nothing is saved or sent to Zoho; it resets when you reload.">DEMO — sample data</span>')
  .replace('<div class="topbar-right">', `<div class="topbar-right">
      <span class="demo-role">View as
        <select id="demoRole" aria-label="View as role">
          <option value="all">All roles</option><option value="requester">Requester</option><option value="approver">Approver</option>
          <option value="resolver">Resolver</option><option value="admin">Admin</option>
        </select></span>`)
  .replace(/<script src="js\/(\w+)\.js[^"]*"><\/script>/g, (m, name) => script(name === 'api' ? read(__dirname, 'mock_api.js') : read(client, 'js', `${name}.js`)));

if (/<script src=|<link rel="stylesheet"/.test(html)) throw new Error('Something was not inlined.');
const out = path.join(__dirname, 'Inventory_Subsystem_Demo.html');
fs.writeFileSync(out, html);
console.log(`Wrote ${out} (${Math.round(html.length / 1024)} KB)`);
