// Match the Stage 2 pair on the HttpError record payload fixture (#1697).
// Check the scope of each result independently of pair agreement (#1270).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {loadCompiler, bytes, text} from '../../../bootstrap/stage2/host-driver.mjs';

const [binary, work, source] = process.argv.slice(2);
assert(binary && work && source, 'usage: value_match_pair.mjs STAGE2-BINARY WORK SOURCE.kofun');
const root = fileURLToPath(new URL('../../../', import.meta.url));
fs.mkdirSync(work, {recursive: true});

let printed = '';
const kofun = loadCompiler({
  source: fs.readFileSync(path.join(root, 'bootstrap/stage2/compiler.kofun'), 'utf8'),
  print: value => { printed += text(value) + '\n'; },
  validate(value) {
    assert(!/[^\x00-\x7f]/.test(value), 'the corpus is ASCII');
    return '';
  },
});

const stem = path.basename(source, '.kofun');
const files = side => ({c: path.join(work, `${stem}.${side}.c`), ir: path.join(work, `${stem}.${side}.ir`), tokens: path.join(work, `${stem}.${side}.tokens`)});
const cFiles = files('c');
const kFiles = files('kofun');
for (const name of [...Object.values(cFiles), ...Object.values(kFiles)]) fs.rmSync(name, {force: true});

const c = spawnSync(binary, ['--compile-outcome', source, cFiles.c, cFiles.ir, cFiles.tokens], {encoding: 'latin1'});
assert.equal(c.error, undefined, 'the C half did not run');
assert.equal(c.stderr, '', 'the C half wrote internal stderr');
const kStatus = Number(kofun.compile_file(bytes(source), bytes(kFiles.c), bytes(kFiles.ir), bytes(kFiles.tokens)));

assert.equal(kStatus, c.status, 'exit status differs between the halves');
assert.equal(c.status, 0, 'the value-match fixture must compile in both halves');
assert.equal(printed.split(kFiles.c).join('OUTPUT.c'), text(c.stdout).split(cFiles.c).join('OUTPUT.c'),
  'printed outcome differs between the halves');
const read = file => fs.readFileSync(file, 'latin1');
assert.equal(read(kFiles.c), read(cFiles.c), 'emitted C differs between the halves');
assert.equal(read(kFiles.tokens), read(cFiles.tokens), 'tokens differ between the halves');

const ir = read(cFiles.ir);
assert.equal(read(kFiles.ir), ir, 'scope IR differs between the halves');

// The fixture closes each match on its own line. Latin-1 keeps the indices
// in bytes, so a result first enters scope just after the closing brace.
const matches = [...read(source).matchAll(/^    let (\w+): Int = match error \{[\s\S]*?^    \}/gm)];
assert.deepEqual(matches.map(match => match[1]), ['offset', 'late', 'safe', 'other']);
const bindings = ir.split('\n').filter(line => line.startsWith('binding|')).map(line => line.split('|'));
for (const match of matches) {
  const [initializer, name] = match;
  const rows = bindings.filter(row => row[3] === name);
  assert.equal(rows.length, 1, `expected one binding for ${name}`);
  assert.equal(rows[0].at(-1), String(match.index + initializer.length),
    `${name} must become visible immediately after its match`);
}
console.log(`PASS: ${stem} agrees on outcome, C, tokens and scope IR, including all four match result scopes`);
