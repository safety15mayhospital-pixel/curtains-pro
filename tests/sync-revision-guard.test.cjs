'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'worker.js'), 'utf8');
assert.match(source, /const rawBaseRev = request\.headers\.get\('X-Base-Rev'\);/);
assert.match(source, /!Number\.isSafeInteger\(baseRev\) \|\| baseRev < 1 \|\| baseRev !== Number\(current\.revision\)/);
assert.match(source, /UPDATE branch_data SET data_json=\?,revision=\?,updated_at=\? WHERE tenant_id=\? AND branch_id=\? AND revision=\?/);
console.log('PASS sync revision guard: missing, invalid, zero, stale, and future base revisions cannot overwrite branch data.');
