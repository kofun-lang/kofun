// Exercise a scalar boundary through the hosted compiler, both native
// builds, the structured API and each user-facing command.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {bytes, loadCompiler, text} from '../../../../bootstrap/stage2/host-driver.mjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const [work, observer, ...seeds] = process.argv.slice(2).map(name => path.resolve(name));
assert.equal(seeds.length, 2);
fs.mkdirSync(work, {recursive: true});
const cc = process.env.CC || 'cc';
const prior = 'previous C\n';
const output = ['c', 'ir', 'tokens'].map(ext => path.join(work, 'out.' + ext));
const executable = path.join(work, 'example');
let printed = '';
const hosted = loadCompiler({print(value) { printed += text(value) + '\n'; }, validate() { return ''; }});

function run(command, args, expectedStatus, env = process.env, cwd) {
  const r = spawnSync(command, args, {encoding: 'utf8', env, cwd});
  assert.ifError(r.error);
  assert.equal(r.status, expectedStatus, [command, ...args, r.stdout, r.stderr].join(' '));
  return r;
}

function compile(seed, file, sample, existing) {
  const {name, expected} = sample;
  const args = [file, ...output];
  for (const dest of output) fs.rmSync(dest, {force: true});
  if (existing && expected.code) fs.writeFileSync(output[0], prior);
  const status = expected.code ? 1 : 0;
  const message = expected.message ?? output[0] + '\n';
  if (seed) {
    const r = run(seed, ['--compile-outcome', ...args], status);
    assert.equal(r.stderr, '', name);
    assert.equal(r.stdout, message, name);
  } else {
    printed = '';
    assert.equal(Number(hosted.compile_file(...args.map(bytes))), status, name);
    assert.equal(printed, message, name);
  }
  if (expected.code) {
    if (existing) assert.equal(fs.readFileSync(output[0], 'utf8'), prior, name);
    else assert(!fs.existsSync(output[0]), name);
  }
  return output.map(f => fs.existsSync(f) ? fs.readFileSync(f) : null);
}

function checkCLI(file, expected) {
  const marker = path.join(work, 'compiled');
  const stop = path.join(work, 'stop-cc');
  // build may ask for the target before the frontend runs.
  fs.writeFileSync(stop, '#!/bin/sh\n' +
    'if test "$#" = 1 && test "$1" = -dumpmachine; then exec "$REAL_CC" "$@"; fi\n' +
    ': >"$MARKER"\nexit 77\n', {mode: 0o755});
  const env = {...process.env, CC: stop, REAL_CC: cc, MARKER: marker,
    KOFUN_STAGE2_COMPILER: seeds[1], KOFUN_STAGE2_BUILD_DIR: path.join(work, 'compiler')};
  for (const existing of [false, true]) {
    for (const dest of [executable, output[0]]) {
      fs.rmSync(dest, {force: true});
      if (existing) fs.writeFileSync(dest, prior);
    }
    for (const cmd of ['check', 'build', 'run']) {
      const args = [cmd, file];
      if (cmd === 'build') args.push('-o', executable, '--emit-c', output[0]);
      const r = run(path.join(root, 'bin/kofun'), args, 1, env);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr, expected.message);
      assert(!fs.existsSync(marker), cmd + ' invoked the host C compiler');
      for (const dest of [executable, output[0]]) {
        if (existing) assert.equal(fs.readFileSync(dest, 'utf8'), prior, cmd);
        else assert(!fs.existsSync(dest), cmd);
      }
    }
  }
}

export function check(label, samples, cliNames) {
  let accepted = 0, spans = 0;
  const cli = new Set(cliNames);
  const seen = new Set();
  for (const sample of samples) {
    const {name, source, expected} = sample;
    assert(!seen.has(name), name);
    seen.add(name);
    const file = path.join(work, name + '.kofun');
    const remapped = path.join(work, 'moved.kofun');
    fs.writeFileSync(file, source);
    fs.writeFileSync(remapped, source);
    for (const existing of expected.code ? [false, true] : [false]) {
      const result = compile(null, file, sample, existing);
      assert.deepEqual(compile(null, remapped, sample, existing), result, name);
      for (const seed of seeds) {
        assert.deepEqual(compile(seed, file, sample, existing), result, name);
        assert.deepEqual(compile(seed, remapped, sample, existing), result, name);
      }
    }
    if (expected.earlier) continue;
    if (expected.code) {
      const r = run(observer, [file, 'primary-span'], 0);
      assert.equal(r.stderr, '', name);
      assert.equal(r.stdout, expected.code + ' ' + expected.start + '..' + expected.end + ' ' + expected.message, name);
      if (cli.delete(name)) checkCLI(file, expected);
      ++spans;
    } else {
      for (const opt of ['-O0', '-O2']) {
        run(cc, ['-std=c11', '-pedantic', '-Wall', '-Wextra', '-Werror', opt,
          '-I' + path.join(root, 'bootstrap/stage2'), output[0], '-o', executable], 0);
        const cwd = expected.files ? fs.mkdtempSync(path.join(work, 'effects-')) : undefined;
        const r = run(executable, [], expected.status ?? 0, process.env, cwd);
        const context = name + ' ' + opt;
        assert.equal(r.stdout, expected.output, context);
        assert.equal(r.stderr, expected.stderr ?? '', context);
        if (cwd) {
          const files = fs.readdirSync(cwd).map(f => [f, fs.readFileSync(path.join(cwd, f), 'utf8')]);
          assert.deepEqual(Object.fromEntries(files), expected.files, context);
        }
      }
      ++accepted;
    }
  }
  assert.equal(cli.size, 0);
  assert(accepted && spans);
  console.log('PASS: ' + label + ' at O0/O2 and hosted, ' + accepted +
    ' executable cases, ' + spans + ' primary spans, CLI preserves absent and existing outputs');
}
