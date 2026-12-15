import fs from 'node:fs';
import path from 'node:path';

const [inputFile, rawCode] = process.argv.slice(2);
if (!inputFile || !rawCode) {
  console.error('Usage: node scripts/make-import-sql.mjs <path-to-curtains_db.json> <store-code>');
  process.exit(1);
}
const code = String(rawCode).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
if (code.length < 3 || code === 'main') throw new Error('Invalid store code.');
const data = JSON.parse(fs.readFileSync(path.resolve(inputFile), 'utf8'));
if (!data || typeof data !== 'object' || !Array.isArray(data.items) || !Array.isArray(data.orders)) throw new Error('Unsupported database JSON structure.');
data._rev = 1;
const q = value => "'" + String(value).replace(/'/g, "''") + "'";
const sql = `UPDATE tenant_data SET data_json=${q(JSON.stringify(data))}, revision=1, updated_at=${q(new Date().toISOString())} WHERE tenant_id=(SELECT id FROM tenants WHERE store_code=${q(code)});\n`;
const out = path.resolve('import-data.sql');
fs.writeFileSync(out, sql, 'utf8');
console.log(`Created ${out}. Apply it only after creating the matching account in D1.`);
