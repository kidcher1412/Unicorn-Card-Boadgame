// Audit harness wrapper — csv_card_sweep.js:361 parses --json= with slice(6)
// (off-by-one, leaves a leading '='), so we let it write '=sweep-full.json'
// in this directory and rename afterwards. No source modification.
process.chdir(__dirname);
process.argv = [process.argv[0], 'csv_card_sweep.js', '--json=sweep-full.json'];
require('../../../server/csv_card_sweep.js');
const fs = require('fs');
const path = require('path');
const bad = path.join(__dirname, '=sweep-full.json');
const good = path.join(__dirname, 'sweep-full.json');
if (fs.existsSync(bad)) fs.renameSync(bad, good);