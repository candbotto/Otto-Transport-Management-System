'use strict';

/** Syntax-checks every .js file under src/, scripts/ and tests/ (used by CI). */
const { readdirSync, statSync } = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');

const root = join(__dirname, '..');
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith('.js')) files.push(p);
  }
};
['src', 'scripts', 'tests'].forEach((d) => walk(join(root, d)));
for (const f of files) execFileSync(process.execPath, ['--check', f], { stdio: 'inherit' });
process.stdout.write(`syntax ok: ${files.length} files\n`);
