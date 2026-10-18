'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const manifest = require('../docs/source-manifest.json');
for (const row of manifest.files) {
  const bytes = fs.readFileSync(path.join(__dirname, '..', row.file));
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== row.sha256) throw Error('Source changed: ' + row.file + '; update the provenance record after reviewing.');
}
console.log(manifest.files.length + ' extracted source files match the accepted source manifest.');
