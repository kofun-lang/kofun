// Compare valid-UTF-8 fixtures across both halves of the Stage 2 pair.
//
// usage: node pair.mjs STAGE2-BINARY WORK [--arity] SOURCE.kofun...
//
// The C half is the built binary; the Kofun half is bootstrap/stage2/
// compiler.kofun under the canonical interpreter. For every source both must
// agree on the compile outcome (exit status and printed diagnostic), on the
// emitted C, on the tokens, on which checkpoints exist, and on the scope HIR.
// The scope HIR is the interesting half here: it records the one-bit `pure`
// requirement as `Fn[pure]` beside the unannotated `Fn` identity.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {arityCases, checkArity, checkArityAdapters} from './arity/check.mjs';
import {loadCompiler, bytes, text} from '../../../bootstrap/stage2/host-driver.mjs';

const [binary, work, ...sources] = process.argv.slice(2);
// Many other gates reuse this driver. Run the generated callable fixtures
// and the CLI and API controls only in their owning gate.
const withArity = sources[0] === '--arity';
if (withArity) sources.shift();
assert(binary && work && sources.length > 0, 'usage: node pair.mjs STAGE2-BINARY WORK SOURCE.kofun...');
const root = fileURLToPath(new URL('../../../', import.meta.url));
fs.mkdirSync(work, {recursive: true});

let printed = '';
const kofun = loadCompiler({
  source: fs.readFileSync(path.join(root, 'bootstrap/stage2/compiler.kofun'), 'utf8'),
  print: value => { printed += text(value) + '\n'; },
  validate() { return ''; },
});

function artifacts(directory, stem) {
  const names = {c: `${stem}.c`, ir: `${stem}.ir`, tokens: `${stem}.tokens`};
  for (const name of Object.values(names)) fs.rmSync(path.join(directory, name), {force: true});
  return Object.fromEntries(Object.entries(names).map(([key, name]) => [key, path.join(directory, name)]));
}

function read(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'latin1') : null;
}

const arity = withArity ? arityCases(work) : new Map();
let compared = 0;
for (const source of [...sources, ...arity.keys()]) {
  const sample = arity.get(source);
  const stem = path.basename(source, '.kofun');
  const cDirectory = path.join(work, 'c');
  const kDirectory = path.join(work, 'kofun');
  fs.mkdirSync(cDirectory, {recursive: true});
  fs.mkdirSync(kDirectory, {recursive: true});

  const cOut = artifacts(cDirectory, stem);
  if (sample?.diagnostic) fs.writeFileSync(cOut.c, 'previous C\n');
  const c = spawnSync(binary, ['--compile-outcome', source, cOut.c, cOut.ir, cOut.tokens], {encoding: 'latin1'});
  assert.equal(c.error, undefined, `${stem}: the C half did not run`);
  assert.equal(c.stderr, '', `${stem}: the C half wrote internal stderr`);

  const kOut = artifacts(kDirectory, stem);
  if (sample?.diagnostic) fs.writeFileSync(kOut.c, 'previous C\n');
  printed = '';
  const kStatus = Number(kofun.compile_file(bytes(source), bytes(kOut.c), bytes(kOut.ir), bytes(kOut.tokens)));

  assert.equal(kStatus, c.status, `${stem}: exit status differs between the halves`);
  assert.equal(printed.split(kOut.c).join('OUTPUT.c'), text(c.stdout).split(cOut.c).join('OUTPUT.c'),
    `${stem}: printed outcome differs between the halves`);
  for (const key of ['c', 'ir', 'tokens']) {
    assert.equal(read(kOut[key]), read(cOut[key]), `${stem}: ${key} differs between the halves`);
  }

  if (sample) checkArity(sample, c, cOut.c, path.join(root, 'bootstrap/stage2'));

  const cHir = path.join(cDirectory, `${stem}.scope-hir`);
  const kHir = path.join(kDirectory, `${stem}.scope-hir`);
  fs.rmSync(cHir, {force: true});
  fs.rmSync(kHir, {force: true});
  const cScope = spawnSync(binary, ['--emit-scope-hir', source, cHir], {encoding: 'latin1'});
  assert.equal(cScope.error, undefined, `${stem}: the C scope-HIR run did not start`);
  printed = '';
  const kScope = kofun.emit_scope_hir_file(bytes(source), bytes(kHir)) ? 0 : 1;
  assert.equal(kScope, cScope.status, `${stem}: scope-HIR status differs between the halves`);
  assert.equal(printed, text(cScope.stdout), `${stem}: scope-HIR diagnostic differs between the halves`);
  assert.equal(read(kHir), read(cHir), `${stem}: scope HIR differs between the halves`);
  compared += 1;
}
if (withArity) {
  checkArityAdapters(arity, root, binary, work);
  console.log(`PASS: ${arity.size} callable argument cases have exact refusals or execute at O0 and O2`);
}
console.log(`PASS: ${compared} sources agree in both halves of the pair on outcome, emitted C, tokens, and scope HIR`);
