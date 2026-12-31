import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadCompiler, bytes, text, scalarAt, sameFile, HostOperationError } from '../../../bootstrap/stage2/host-driver.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
fs.mkdirSync(path.join(root, 'build'), {recursive:true});
const work = fs.mkdtempSync(path.join(root, 'build/host-primitives-'));
const pairPath = path.join(root, 'bootstrap/stage2/compiler.kofun');
const cPath = path.join(root, 'bootstrap/stage2/compiler.c');
const pairSource = fs.readFileSync(pairPath,'utf8');
const cSource = fs.readFileSync(cPath,'utf8');
const fixture = JSON.parse(fs.readFileSync(new URL('./cases.json', import.meta.url),'utf8'));
assert.equal(fixture.schema, 'kofun.stage2-host-operation-fixture/v1');
const covered = new Set(fixture.cases.flatMap(test=>test.covers));
for (const funnel of ['function-prototype','function-body','function-reference','direct-call','ordered-comparison-call','parameter','local-binding','constant-declaration','constant-reference','constant-argument','function-value-argument','fixed-slot-call','labelled-parameter','record-type','record-field','record-field-reference','record-parameter','record-return','two-byte-scalar','three-byte-scalar','four-byte-scalar','mixed-ascii-name','combining-continue','ordinary-shadowing','const-record-specialization']) assert(covered.has(funnel), `missing funnel: ${funnel}`);
function run(command,args,options={}) {
  const result = spawnSync(command,args,{cwd:root,encoding:'utf8',timeout:120000,maxBuffer:16*1024*1024,...options});
  if (result.error) throw result.error;
  return result;
}
function buildNative(name, source) {
  const binary = path.join(work,name);
  const args=['-std=c11','-O0','-Wall','-Wextra','-Werror','-pedantic','-I',path.join(root,'bootstrap/stage2')];
  if (source !== undefined) {
    const input=path.join(work,`${name}.c`);fs.writeFileSync(input,source);
    args.push(`-DKOFUN_PAIR_COMPILER=${JSON.stringify(input)}`);
  }
  const result=run(process.env.CC || 'cc',[...args,'tests/stage2/host-primitives/driver.c','-o',binary]);
  assert.equal(result.status,0,`native fixture must build: ${result.stderr}`);
  return binary;
}
const native = buildNative('native');
// The coverage harness collects the supplied production compiler's profile.
// Exercise its public entry points too; private fault probes still belong to
// the isolated fixture and must never require a production fault switch.
const production = process.env.KOFUN_STAGE2_COMPILER || native;
// Generic ADT lowering lexes its declaration document. Give the normal
// and mutated compilers the same Unicode validator as the CLI tests.
function validateSource(value) {
  const input = path.join(work, 'validate.kofun');
  fs.writeFileSync(input, Buffer.from(value, 'latin1'));
  const result = run(native, ['--pair-validate', input]);
  assert.equal(result.status, 0, result.stderr);
  return bytes(result.stdout.trimEnd());
}
const compiler = loadCompiler({validate:validateSource});
const textFixture = loadCompiler({source:
  'fn substitute(value: Text, old: Text, replacement: Text) -> Text { return replace(value, old, replacement) }'});
assert.equal(textFixture.substitute('a_a', '', 'x'), 'a_a');
assert.equal(textFixture.substitute('aa', 'a', '$&'), '$&$&');
// The driver must preserve the compiler's Int/list semantics too. Exercise
// the canonical SHA-256 functions against the maintained C vectors.
let shaOutput='';
const shaCompiler=loadCompiler({print:value=>{shaOutput+=text(value)+'\n';}});
assert.equal(shaCompiler.sha256_selftest(),0n);
const shaReference=run(native,['--sha256-selftest']);
assert.equal(shaReference.status,0);assert.equal(shaOutput,shaReference.stdout);
// The ordinary compiler builds the checked pattern plan before lowering.
// The private scope-only entry point cannot exercise nested payload tests.
function matchOutput(engine,test) {
  const input=path.join(work,`${test.name}.kofun`);
  fs.writeFileSync(input,test.source);
  const products=['.c','.ir','.tokens'].map(ext=>input+ext);
  for(const file of products)fs.rmSync(file,{force:true});
  const args=[input,...products];
  if(typeof engine==='string') {
    const result=run(engine,['--compile-outcome',...args]);
    assert.equal(result.status,0,result.stdout+result.stderr);
  } else {
    assert.equal(Number(engine.compile_file(...args.map(bytes))),0,test.name);
  }
  return fs.readFileSync(products[0],'utf8');
}
function nativeLower(binary,test) {
  if(test.name==='match-value-payload') {
    const output=matchOutput(binary,test);
    if(binary===native && production!==native)assert.equal(matchOutput(production,test),output);
    return output;
  }
  const input=path.join(work,`${test.name}.kofun`);fs.writeFileSync(input,test.source);
  const result=run(binary,['--pair-lower',input]);
  assert.equal(result.status,0,result.stderr);
  if(binary===native) {
    const output=path.join(work,`${test.name}.production.c`);
    fs.rmSync(output,{force:true});
    const compiled=run(production,['--compile-outcome',input,output,`${output}.ir`,`${output}.tokens`]);
    if(result.stdout.startsWith('error[')) {
      assert.notEqual(compiled.status,0,`public compiler must refuse ${test.name}`);
      assert.equal(compiled.stdout.trimEnd(),result.stdout.trimEnd());
      assert(!fs.existsSync(output),`refused ${test.name} published C`);
    } else {
      assert.equal(compiled.status,0,`${test.name}: ${compiled.stdout}${compiled.stderr}`);
      assert.equal(fs.readFileSync(output,'utf8'),result.stdout,`public compiler output: ${test.name}`);
    }
  }
  return result.stdout;
}
function kofunLower(side,test) {
  if(test.name==='match-value-payload')return matchOutput(side,test);
  const source=bytes(test.source), hir=side.build_scope_hir(source);
  return text(hir).startsWith('error[') ? text(hir) : text(side.lower_c(source,hir));
}
function buildProgram(name, source, flags = []) {
  const emitted = path.join(work, name + '.c');
  const binary = path.join(work, name);
  fs.writeFileSync(emitted, source);
  const build = run(process.env.CC || 'cc', ['-std=c11', '-Wall', '-Wextra', '-Werror',
    '-pedantic', ...flags, emitted, '-o', binary]);
  assert.equal(build.status, 0, name + ': ' + build.stderr);
  return binary;
}
// #1852. Both emitters used to agree on the same duplicate C symbol.
// Pin spellings independently, including the escape of an escape.
const spellings = [
  ['k_u', 'k_u'], ['k_user', 'k_user'], ['k_u2', 'k_u2'], ['k_U0', 'k_U0'],
  ['古', 'k_u0053E4'], ['k_u0053E4', 'k_ux0053E4'],
  ['k_ux0053E4', 'k_uxx0053E4'], ['k_uxx0053E4', 'k_uxxx0053E4'],
  ['k_u1', 'k_ux1'], ['k_ux', 'k_uxx'], ['𐐀', 'k_u010400'],
  ['k_u0古', 'k_u00006B_u00005F_u000075_u000030_u0053E4'],
];
assert.equal(new Set(spellings.map(([,name])=>name)).size, spellings.length);
for (const [input, name] of spellings) {
  const actual = run(native, ['--pair-name', input]);
  assert.equal(actual.status, 0, actual.stderr);
  assert.equal(actual.stdout, name + '\n', `C spelling of ${input}`);
  assert.equal(text(compiler.c_identifier_name(bytes(input))), name, `Kofun spelling of ${input}`);
}
for (const funnel of ['ascii-escape', 'ascii-field-escape', 'generic-adt-payload', 'match-value-payload']) assert(covered.has(funnel), funnel);
const expected = new Map();
for(const test of fixture.cases) {
  const output=nativeLower(native,test);
  assert(!output.startsWith('error['),`${test.name}: ${output}`);
  assert.equal(kofunLower(compiler,test),output,`complete C output: ${test.name}`);
  if (test.name === 'generic-adt-payload') {
    assert.match(output, /int64_t payload_k_u0053E4;/);
    assert.match(output, /int64_t payload_k_ux0053E4;/);
  }
  if (test.name === 'match-value-payload') {
    assert.match(output, /kofun_match_value\.payload_k_u0053E4 == INT64_C\(42\)/);
    assert.match(output, /kofun_match_value\.payload_k_ux0053E4 == INT64_C\(50\)/);
  }
  expected.set(test.name,output);
  const input=path.join(work,`${test.name}.kofun`);
  const validation=run(native,['--pair-validate',input]);
  assert.equal(validation.status,0);assert.equal(validation.stdout,'',`valid Unicode fixture: ${test.name}`);
  for (const level of ['-O0', '-O2']) {
    const binary = buildProgram(test.name, output, [level]);
    const execution = run(binary, []);
    assert.equal(execution.status, 0, `${test.name} ${level}: ${execution.stderr}`);
    assert.equal(execution.stdout, test.output, `${test.name} ${level}`);
  }
}
console.log(`PASS: ${covered.size} identifier funnels, byte-identical C and strict C11 execution in both halves`);

// #1838. Count real balanced-body walks in a private build. Only this test
// binary can turn reuse off. Compare every public output before counting work.
{
  const isolation = run(native, ['--pair-function-ends']);
  assert.equal(isolation.status, 0, `function-end cache isolation: ${isolation.stderr}`);
  const scan = 'int64_t end = balanced_end(source, cursor, "{", "}");';
  const enable = 'function_end_cache = &cache;';
  for (const hook of [scan, enable]) assert.equal(cSource.split(hook).length, 2, hook);
  const measured = buildNative('count-body-scans', cSource
    .replace(scan, `fputc('.', stderr); ${scan}`)
    .replace(enable, 'function_end_cache = getenv("PAIR_RESCAN") ? NULL : &cache;'));
  const helpers = ['fn f0(x: Int) -> Int { return x }'];
  for (let i = 1; i < 24; i++) helpers.push(`fn f${i}(x: Int) -> Int { return f${i-1}(x) }`);
  const input = path.join(work, 'lookups.kofun');
  const paths = ['c', 'ir', 'tokens'].map(ext => path.join(work, 'lookups.' + ext));
  function measure(rescan) {
    for (const file of paths) fs.rmSync(file, {force:true});
    const env = {...process.env};
    if (rescan) env.PAIR_RESCAN = '1';
    else delete env.PAIR_RESCAN;
    const result = run(measured, ['--compile-outcome', input, ...paths], {env});
    assert.match(result.stderr, /^\.+$/);
    const files = paths.map(file => fs.existsSync(file) ? fs.readFileSync(file) : null);
    return {scans: result.stderr.length, outcome: [result.status, result.stdout, ...files]};
  }
  for (const call of ['f23(7)', 'f23()']) {
    fs.writeFileSync(input, helpers.join('\n') + `\nfn main() -> Int { print(${call}) return 0 }\n`);
    const cold = measure(true);
    const warm = measure(false);
    assert.deepEqual(warm.outcome, cold.outcome);
    const [status, stdout, emitted, ir, tokens] = warm.outcome;
    assert(ir?.length && tokens?.length);
    if (call === 'f23()') {
      assert.equal(status, 1);
      assert.match(stdout, /^error\[E2S17\]/);
      assert.equal(emitted, null);
    } else {
      assert.equal(status, 0, stdout);
      assert(warm.scans * 5 <= cold.scans, `body scans: ${warm.scans} of ${cold.scans}`);
      const program = buildProgram('function-lookups', emitted);
      const execution = run(program, []);
      assert.equal(execution.status, 0, execution.stderr);
      assert.equal(execution.stdout, '7\n');
    }
  }
  console.log('PASS: function-end cache isolation, fallback, scan bound and identical public outcomes');
}

// #1854. Compile the writer as ordinary Core, then consume its bytes as C.
// The expected names are independent of either compiler's implementation.
const writerPair = path.join(work, 'writer');
const pairCheck = run(process.execPath, [
  'tests/conformance/callable-purity/pair.mjs', production, writerPair,
  'tests/stage2/host-primitives/identifier_writer.kofun',
]);
assert.equal(pairCheck.status, 0, pairCheck.stdout + pairCheck.stderr);
const writerTest = fs.readFileSync(new URL('./identifier_writer_test.c', import.meta.url), 'utf8');
const names = [
  ['abc', 'abc'], ['k_user', 'k_user'], ['k_u0053E4', 'k_ux0053E4'],
  ['k_ux0053E4', 'k_uxx0053E4'], ['k_u1', 'k_ux1'],
  ['k_u0古', 'k_u00006B_u00005F_u000075_u000030_u0053E4'],
  ['古', 'k_u0053E4'], ['a古𐐀', 'k_u000061_u0053E4_u010400'],
  ['古' + 'a'.repeat(30), 'k_u0053E4' + '_u000061'.repeat(30)],
  ['古' + 'a'.repeat(30) + 'b', 'k_u0053E4' + '_u000061'.repeat(30) + '_u000062'],
  ['古' + 'a'.repeat(30) + 'c', 'k_u0053E4' + '_u000061'.repeat(30) + '_u000063'],
  ['k_u0' + 'a'.repeat(251), 'k_ux0' + 'a'.repeat(251)],
];
// #1856. Execute that same file as trusted code, in addition to compiling it
// as input data above. Do not reproduce identifier encoding in the driver.
const writerSource = fs.readFileSync(new URL('./identifier_writer.kofun', import.meta.url), 'utf8');
const direct = loadCompiler({source: writerSource});
const defaultPrint = run(process.execPath, ['--input-type=module', '-e', `
  import fs from 'node:fs';
  import {loadCompiler} from './bootstrap/stage2/host-driver.mjs';
  const source = fs.readFileSync('tests/stage2/host-primitives/identifier_writer.kofun', 'utf8');
  process.exitCode = Number(loadCompiler({source}).main());
`]);
assert.equal(defaultPrint.status, 0, defaultPrint.stderr);
assert.equal(defaultPrint.stdout, '23895\nn0\n');
assert.equal(defaultPrint.stderr, '');

// Independent probes for the six operations. Only the trusted fixture has
// access to raw storage. Programs compiled by the driver still go through
// the ordinary resolver, type checks and ownership checks.
const probe = loadCompiler({source: `
  fn empty() -> Bytes { return stage2_bytes_empty() }
  fn add(edit b: Bytes, n: Int) -> Int {
      stage2_bytes_append(b, n)
      return stage2_bytes_len(b)
  }
  fn reserve(edit b: Bytes, n: Int) -> Int {
      stage2_bytes_reserve(b, n)
      return stage2_bytes_capacity(b)
  }
  fn view(edit b: Bytes, offset: Int, count: Int) -> Text {
      return stage2_bytes_text(b, offset, count)
  }
  fn ordinary(edit: Int) -> Int { return edit }
`});
assert.equal(probe.ordinary(42n), 42n);
for (const parameter of ['edit b: Int', 'read b: Bytes', 'take b: Bytes', 'b: Bytes']) {
  assert.throws(() => loadCompiler({source: `fn bad(${parameter}) -> Int { return 0 }`}), /trusted compiler/);
}
function contents(owner) {
  return owner.data.subarray(0, owner.length).toString('latin1');
}
function ownerWith(values) {
  const owner = probe.empty();
  for (const value of values) probe.add(owner, BigInt(value));
  return owner;
}
const sample = ownerWith(Buffer.from('x古𐐀y'));
assert.equal(probe.view(sample, 1n, 7n), bytes('古𐐀'));
assert.equal(probe.view(sample, 9n, 0n), '');
for (const invalid of [-1n, 256n, 1n << 60n]) assert.equal(probe.add(sample, invalid), 9n);
for (const invalid of [-1n, 65537n, 1n << 60n]) assert.equal(probe.reserve(sample, invalid), 16n);
assert.equal(contents(sample), bytes('x古𐐀y'));
assert.equal(probe.reserve(sample, 17n), 32n);
assert.equal(probe.reserve(sample, 300n), 512n);
assert.equal(contents(sample), bytes('x古𐐀y'));
for (const [values, offset, count, code] of [
  [[], -1, 0, 'R029'], [[65], 0, -1, 'R029'], [[0], 0, 256, 'R029'],
  [Array(256).fill(0), 0, 256, 'R030'], [[0, 255], 0, 2, 'R031'],
  [[255, 0], 0, 2, 'R032'], [[0xe5, 0], 0, 2, 'R032'], [[0xe5, 0x8f, 0xa4], 1, 2, 'R032'],
]) {
  const owner = ownerWith(values);
  assert.throws(() => probe.view(owner, BigInt(offset), BigInt(count)),
    error => error.message.startsWith(`error[${code}]:`), code);
}

function checkTextPair(i) {
  const pair = [i >> 8, i & 255];
  try {
    assert.equal(probe.view(ownerWith(pair), 0n, 2n), String.fromCharCode(...pair));
    return 'V';
  } catch (error) {
    if (error.message.startsWith('error[R031]:')) return 'N';
    if (error.message.startsWith('error[R032]:')) return 'U';
    throw error;
  }
}
const textPairs = Array.from({length: 65536}, (_, i) => checkTextPair(i)).join('');
const retainedOwner = probe.empty();
assert.equal(direct.fill_names(retainedOwner), 0n);
const expectedNames = Array.from({length: 5001}, (_, i) => 'n' + i).join('');
assert.equal(contents(retainedOwner), expectedNames);
let budget = 0;
const gated = loadCompiler({source: writerSource, allowBytesGrowth: () => {
  if (!budget) return false;
  budget--;
  return true;
}});
function refused(owner, source, start, stop, status) {
  const before = owner.data, length = owner.length, previous = contents(owner);
  assert.equal(gated.append_identifier(owner, source, start, stop), status);
  assert.equal(owner.data, before);
  assert.equal(owner.length, length);
  assert.equal(contents(owner), previous);
}
refused(retainedOwner, 'a'.repeat(10000), 0n, 10000n, 3n);
const prefix = '0123456789abcde';
const retry = ownerWith(Buffer.from(prefix));
assert.equal(retry.data.length, 16);
refused(retry, bytes('古'), 0n, 2n, 1n);
assert.throws(() => gated.append_identifier(retry, bytes('古'), 1n, 3n),
  error => error instanceof HostOperationError && error.kind === 'continuation');
refused(retry, bytes('古'), 0n, 3n, 3n);
budget = 1;
assert.equal(gated.append_identifier(retry, bytes('古'), 0n, 3n), 0n);
assert.equal(budget, 0);
assert.equal(gated.append_identifier(retry, 'x', 0n, 1n), 0n);
assert.equal(contents(retry), prefix + 'k_u0053E4x');
const full = probe.empty();
assert.equal(direct.append_identifier(full, 'a'.repeat(65536), 0n, 65536n), 0n);
refused(full, 'a', 0n, 1n, 2n);
assert.equal(probe.add(full, 65n), 65536n);
assert.equal(contents(full), 'a'.repeat(65536));

const trustedNames = names.map(([name, expected]) => {
  const out = probe.empty(), input = bytes(`fn ${name}()`);
  assert.equal(direct.append_identifier(out, 'kofun_fn_', 0n, 9n), 0n);
  assert.equal(direct.append_identifier(out, input, 3n, BigInt(input.length - 2)), 0n);
  assert.equal(contents(out), 'kofun_fn_' + expected);
  return contents(out);
});
for (const level of ['-O0', '-O2']) {
  const writer = buildProgram('test-writer', writerTest, [level, '-I', path.join(writerPair, 'c')]);
  const pairs = run(writer, ['--text-pairs']);
  assert.equal(pairs.status, 0, pairs.stderr);
  assert.equal(pairs.stderr, '');
  assert.equal(pairs.stdout.length, textPairs.length);
  for (let i = 0; i < textPairs.length; i++) {
    assert.equal(pairs.stdout[i], textPairs[i], `Bytes text pair 0x${i.toString(16)}`);
  }
  const retained = run(writer, []);
  assert.equal(retained.status, 0, retained.stderr);
  assert.equal(retained.stderr, '');
  assert.equal(retained.stdout, '', 'refusal and retention checks must not publish output');
  const functions = names.map(([name, encoded]) => {
    const result = run(writer, [`fn ${name}()`]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, 'kofun_fn_' + encoded, name);
    return result.stdout;
  });
  assert.deepEqual(functions, trustedNames);
  const definitions = functions.map((name,i) => `static int ${name}(void) { return ${i}; }\n`);
  const calls = functions.map((name,i) => `    if (${name}() != ${i}) return 1;\n`);
  const program = definitions.join('') + 'int main(void) {\n' + calls.join('') + '    return 0;\n}\n';
  const consumer = buildProgram('consume-names', program, [level]);
  const result = run(consumer, []);
  assert.equal(result.status, 0, result.stderr);
}
console.log('PASS: trusted Core writer agrees with C at O0 and O2 on names, retention and failed growth');

// Scalars are checked at UTF-8 boundaries, including values that identifiers
// cannot contain. Each typed failure has its own observable status.
const kinds=['ok','index','end','continuation','malformed','overlong','surrogate','range'];
const scalarCases=[['',0,'end'],['61',-1,'index'],['61',2,'index'],['61',1,'end'],['80',0,'continuation'],['e697a5',1,'continuation'],['c0af',0,'overlong'],['c1bf',0,'overlong'],['e08080',0,'overlong'],['f0808080',0,'overlong'],['eda080',0,'surrogate'],['edbfbf',0,'surrogate'],['f4908080',0,'range'],['f5808080',0,'range'],['ff',0,'malformed'],['e697',0,'malformed'],['e641a5',0,'malformed']];
for(const value of [0,0x7f,0x80,0x7ff,0x800,0xd7ff,0xe000,0xffff,0x10000,0x10ffff]) scalarCases.push([Buffer.from(String.fromCodePoint(value)).toString('hex'),0,value]);
for(const [hex,offset,wanted] of scalarCases) {
  const result=run(native,['--pair-scalar',hex,String(offset)]);assert.equal(result.status,0);
  const [status,value]=result.stdout.trim().split('|').map(Number);
  const input=Buffer.from(hex,'hex').toString('latin1');
  if(typeof wanted==='number') { assert.equal(status,0);assert.equal(value,wanted);assert.equal(scalarAt(input,BigInt(offset)),BigInt(wanted)); }
  else { assert.equal(kinds[status],wanted);assert.throws(()=>scalarAt(input,BigInt(offset)),error=>error instanceof HostOperationError && error.kind===wanted); }
}
// The classifier consumes pinned Unicode 17 tables; test all range edges and
// the adjacent holes instead of relying on the host's Unicode version.
const tables=fs.readFileSync(path.join(root,'unicode/kofun_unicode_tables.inc'),'utf8');
for(const kind of ['start','continue']) {
  const body=tables.match(new RegExp(`kofun_xid_${kind}_ranges\\[\\] = \\{([\\s\\S]*?)\\n\\};`))[1];
  const ranges=[...body.matchAll(/0x([0-9A-F]+)\), UINT32_C\(0x([0-9A-F]+)/g)].map(m=>[parseInt(m[1],16),parseInt(m[2],16)]);
  const points=new Set(ranges.flatMap(([a,b])=>[a-1,a,b,b+1]));
  for(const point of points) if(point>=0 && point<=0x10ffff && !(point>=0xd800 && point<=0xdfff)) {
    const wanted=point===95 || ranges.some(([a,b])=>point>=a && point<=b);
    assert.equal(compiler[`identifier_${kind}_at`](bytes(String.fromCodePoint(point)),0n),wanted,`${kind} U+${point.toString(16)}`);
  }
}
console.log('PASS: scalar boundaries and distinct typed failures; pinned XID range boundaries and holes');

// #1858. Use a counter over the actual generated program, independent of
// wall time and of how the compiler spells its C temporaries.
const lengthTest = {name: 'parameter-length', source: `
fn scan(source: Text, start: Int, stop: Int) -> Int {
    if start < 0 { return -1 }
    if stop > len(source) { return -2 }
    let mut pass = 0
    let mut total = 0
    while pass < 2 {
        let mut i = start
        while i < stop {
            total = total + stage2_unicode_scalar_at(source, i)
            i = i + 1
        }
        pass = pass + 1
    }
    return total
}
fn last(source: Text) -> Int {
    return stage2_unicode_scalar_at(source, len(source) - 1)
}
fn sizes(left: Text, right: Text) -> Int {
    return len(left) + len(right) + len(left) + len(right)
}
fn shadow(source: Text) -> Int {
    let mut result = len(source)
    let mut i = 0
    while i < 105 {
        let source = "n" + to_text(i)
        result = result + len(source)
        i = i + 1
    }
    return result + len(source)
}
fn provide(source: Text) -> Text {
    print(77)
    return source
}
fn effect(source: Text) -> Int {
    return stage2_unicode_scalar_at(provide(source), 0)
}
fn at(source: Text, offset: Int) -> Int {
    return stage2_unicode_scalar_at(source, offset)
}
fn main() -> Int { return 0 }
`};
const lengthC = nativeLower(native, lengthTest);
assert(!lengthC.startsWith('error['), lengthC);
assert.equal(kofunLower(compiler, lengthTest), lengthC);
const lengthHarness = fs.readFileSync(new URL('./parameter_length_test.c', import.meta.url), 'utf8');
for (const level of ['-O0', '-O2']) {
  const binary = buildProgram('test-parameter-length', lengthHarness, [level]);
  const result = run(binary, []);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '77\n', 'a non-parameter expression must run exactly once');
  assert.equal(result.stderr, ['index', 'index', 'end', 'continuation']
    .map(kind => 'error[E2S35]: stage2_unicode_scalar_at: ' + kind + '\n').join(''));
}
console.log('PASS: one lazy byte length per immutable Text parameter and invocation at O0 and O2');

// #1782/#1784. The scalar operation is admitted to the Core path with bounded
// authority, but it is still absent from the self-host serialization profile.
assert.equal(compiler.builtin_arity('stage2_unicode_scalar_at'),2n);
assert.equal(compiler.selfhost_builtin_slot('stage2_unicode_scalar_at'),-1n);
assert.equal(compiler.selfhost_c11_builtin_helper('stage2_unicode_scalar_at'),'');
const scalarTest={name:'admitted-scalar',source:'fn main() -> Int { return stage2_unicode_scalar_at("A", 0) }\n'};
for(const output of [nativeLower(native,scalarTest),kofunLower(compiler,scalarTest)]) assert.ok(!output.startsWith('error['),`scalar admitted: ${output.slice(0,80)}`);

assert.equal(compiler.builtin_arity('stage2_same_file'),2n);
assert.equal(compiler.selfhost_builtin_slot('stage2_same_file'),-1n);
assert.equal(compiler.selfhost_c11_builtin_helper('stage2_same_file'),'');
assert.doesNotMatch(expected.get('private-spelling-declarations'), /sys\/stat\.h|kofun_same_file\(/);
// Compile the writer's actual three-destination guard. The rest of the
// compiler source still depends on Core builtins that have separate owners.
const fileGuard = pairSource.match(/^fn compiler_output_aliases_input\([\s\S]*?^}/m);
assert.ok(fileGuard, 'expected the canonical compiler output guard');
const fileTest = {
  name: 'core-file-identity',
  source: [
    fileGuard[0],
    'fn report(value: Int) -> Int { print(value)',
    '    return 0',
    '}',
    'fn main() -> Int {',
    '    let input = stage2_command_operand_text(1)',
    '    let output = stage2_command_operand_text(2)',
    '    let ir = stage2_command_operand_text(3)',
    '    let tokens = stage2_command_operand_text(4)',
    '    return report(compiler_output_aliases_input(input, output, ir, tokens))',
    '}',
    '',
  ].join('\n'),
};
const fileC = nativeLower(native, fileTest);
assert.match(fileC, /static inline int64_t kofun_same_file\(/);
assert.equal(kofunLower(compiler, fileTest), fileC);
const fileProgram = buildProgram(fileTest.name, fileC, ['-O2']);
for (const [args, error] of [
  ['"a"', /error\[E2S17\]: Core function .* expects 2 arguments, got 1/],
  ['paths, "b"', /error\[E2S15\]: builtin .* expects Text for argument 1, got List/],
  ['"a", paths', /error\[E2S15\]: builtin .* expects Text for argument 2, got List/],
]) {
  const invalid = {name: 'file-identity-signature', source:
    'fn main() -> Int {\n    let paths: List[Int] = [1, 2]\n    return stage2_same_file(' + args + ')\n}\n'};
  const refusal = nativeLower(native, invalid);
  assert.match(refusal, error);
  assert.equal(kofunLower(compiler, invalid), refusal);
}

const modes=[
  ['--emit-selfhost-hir','emit_selfhost_hir_file','selfhost-HIR',true],
  ['--lower-selfhost-c11','lower_selfhost_c11_file','selfhost-C11',false],
  ['--selfhost-compile','selfhost_compile_file','selfhost-compile',true],
  ['--emit-scope-hir','emit_scope_hir_file','scope-HIR',false],
  ['--emit-scope-hir-v2','emit_scope_hir_v2_file','scope-HIR',false,'../invalid.kofun'],
  ['--emit-place-hir-v2','emit_place_hir_v2_file','scope-HIR',false,'../invalid.kofun','bad-index','bad-start','bad-end'],
  ['--emit-capture-hir-v2','emit_capture_hir_v2_file','scope-HIR',false,'../invalid.kofun'],
  ['--emit-complete-capture-hir-v2','emit_complete_capture_hir_v2_file','scope-HIR',false,'../invalid.kofun'],
  ['--parse-patterns','parse_patterns_file','patterns',false],
];
const digest='0'.repeat(64);
const input=path.join(work,'input.kofun'), output=path.join(work,'output'), hard=path.join(work,'hard'), link=path.join(work,'link');
const source='fn main() -> Int { return 0 }\n';
fs.writeFileSync(input,source);fs.linkSync(input,hard);fs.symlinkSync(input,link);fs.mkdirSync(path.join(work,'dir'));
const aliases=[input,hard,link,`${work}/./input.kofun`,`${work}/dir/../input.kofun`,path.relative(root,input)];
const absent = path.join(work, 'absent-output');
const loop = path.join(work, 'symlink-loop');
fs.symlinkSync(loop, loop);
fs.writeFileSync(output, 'preserve output');
for (const [paths, identity] of [
  ...aliases.map(alias => [[input, alias, loop, loop], 1]),
  [[absent, absent, loop, loop], 1],
  [[input, output, hard, loop], 1],
  [[input, output, absent, link], 1],
  [[input, output, output, output], 0],
  [[input, absent, absent, absent], 0],
  [[absent, output, absent, absent], null],
  [[absent, absent + '-other', absent, absent], null],
  [[input, path.join(input, 'child'), hard, hard], null],
  [[input, output, loop, hard], null],
  [[input, output, absent, loop], null],
]) {
  const result = run(fileProgram, paths);
  const failed = identity === null;
  assert.equal(result.status, failed ? 2 : 0);
  assert.equal(result.stdout, failed ? '' : String(identity) + '\n');
  assert.equal(result.stderr, failed ? 'error[E2S35]: stage2_same_file: file lookup failed before output open\n' : '');
  assert.equal(fs.readFileSync(input, 'utf8'), source);
  assert.equal(fs.readFileSync(output, 'utf8'), 'preserve output');
  assert(!fs.existsSync(absent));
  assert(!fs.existsSync(absent + '-other'));
}
console.log('PASS: Core file identity in both halves, alias and lookup precedence, typed refusal before the caller continues');
function invokeKofun(pair,mode,left,right,{fault,invalidDigest=false,writeProbe,extra=[]}={}) {
  let printed='';
  const stat=p=> { if(text(p)===fault) { const error=new Error('injected lookup');error.code='EACCES';throw error; } return fs.statSync(text(p),{bigint:true}); };
  const side=loadCompiler({source:pair,stat,print:value=>{printed+=text(value)+'\n';}, validate:validateSource,...(writeProbe ? {write:writeProbe}: {})});
  try {
    const args=[bytes(left),bytes(right),...extra.map(bytes)];args.push(...mode.slice(4).map(bytes));if(mode[3])args.push(invalidDigest?'bad':digest);
    const result=side[mode[1]](...args);
    return {status:typeof result==='boolean' ? result?0:1 : Number(result),stdout:printed};
  } catch(error) {
    if(!(error instanceof HostOperationError))throw error;
    return {status:2,stdout:printed+error.message+'\n'};
  }
}
function invokeC(binary,mode,left,right,{fault,invalidDigest=false,extra=[]}={}) {
  const executable=binary===native && !fault ? production : binary;
  return run(executable,[mode[0],left,right,...extra,...mode.slice(4),...(mode[3]?[invalidDigest?'bad':digest]:[])],{env:{...process.env,...(fault?{KOFUN_PAIR_STAT_FAULT:fault}:{})}});
}
for(const mode of modes) {
  for(const alias of aliases) {
    const expectedMessage=`error[E2S35]: ${mode[2]} input and output must be distinct\n`;
    for(const side of ['C','Kofun']) {
      fs.writeFileSync(input,source);
      const result=side==='C'?invokeC(native,mode,input,alias,{invalidDigest:true}):invokeKofun(pairSource,mode,input,alias,{invalidDigest:true});
      assert.notEqual(result.status,0,`${side} ${mode[0]} ${alias}`);
      assert.equal(result.stdout,expectedMessage,'identity refusal precedes digest and source processing');
      assert.equal(fs.readFileSync(input,'utf8'),source,'alias refusal preserves source bytes');
    }
  }
  // Both operand lookups have priority over digest validation and source reads.
  for(const fault of [input,output]) for(const side of ['C','Kofun']) {
    fs.writeFileSync(output,'preserve output');
    const options={fault,invalidDigest:true};
    const result=side==='C'?invokeC(native,mode,input,output,options):invokeKofun(pairSource,mode,input,output,options);
    assert.equal(result.status,2);assert.match(result.stdout,/stage2_same_file: file lookup failed before output open/);
    assert.equal(fs.readFileSync(input,'utf8'),source);assert.equal(fs.readFileSync(output,'utf8'),'preserve output');
  }
  // Reach real lookup failures through the public driver as well, including
  // during instrumented coverage. Neither case relies on fault injection.
  for(const [left,right] of [[`${work}/absent-input.kofun`,output],[input,`${input}/child`]]) for(const side of ['C','Kofun']) {
    const options={invalidDigest:true};
    const result=side==='C'?invokeC(native,mode,left,right,options):invokeKofun(pairSource,mode,left,right,options);
    assert.equal(result.status,2);assert.match(result.stdout,/stage2_same_file: file lookup failed before output open/);
    assert.equal(fs.readFileSync(input,'utf8'),source);assert.equal(fs.readFileSync(output,'utf8'),'preserve output');
  }
}
// The ordinary driver has three outputs. Refuse aliases and failed lookups
// at any one of them before publishing even an earlier, safe destination.
const compileMode=['--compile-outcome','compile_file','compiler',false];
const outputs=['compiler-output.c','compiler.ir','compiler.tokens'].map(name=>path.join(work,name));
for(let target=0;target<outputs.length;target++) {
  for(const alias of aliases) for(const side of ['C','Kofun']) {
    fs.writeFileSync(input,source);
    for(const destination of outputs)fs.writeFileSync(destination,'preserve artifact');
    const destinations=outputs.map((destination,index)=>index===target?alias:destination);
    const options={extra:destinations.slice(1)};
    const result=side==='C'?invokeC(native,compileMode,input,destinations[0],options):invokeKofun(pairSource,compileMode,input,destinations[0],options);
    assert.equal(result.status,2);assert.equal(result.stdout,'error[E2S35]: compiler input and output must be distinct\n');
    assert.equal(fs.readFileSync(input,'utf8'),source);
    for(const destination of outputs)assert.equal(fs.readFileSync(destination,'utf8'),'preserve artifact');
  }
  for(const side of ['C','Kofun']) {
    const options={fault:outputs[target],extra:outputs.slice(1)};
    const result=side==='C'?invokeC(native,compileMode,input,outputs[0],options):invokeKofun(pairSource,compileMode,input,outputs[0],options);
    assert.equal(result.status,2);assert.match(result.stdout,/stage2_same_file: file lookup failed before output open/);
    for(const destination of outputs)assert.equal(fs.readFileSync(destination,'utf8'),'preserve artifact');
  }
  for(const side of ['C','Kofun']) {
    const destinations=outputs.map((destination,index)=>index===target?`${input}/child`:destination);
    const options={extra:destinations.slice(1)};
    const result=side==='C'?invokeC(native,compileMode,input,destinations[0],options):invokeKofun(pairSource,compileMode,input,destinations[0],options);
    assert.equal(result.status,2);assert.match(result.stdout,/stage2_same_file: file lookup failed before output open/);
    assert.equal(fs.readFileSync(input,'utf8'),source);
    for(const destination of outputs)assert.equal(fs.readFileSync(destination,'utf8'),'preserve artifact');
  }
}
// A missing input must not borrow the missing-output exception, and all other
// output errors (including ENOTDIR) are indeterminate, not Different.
fs.unlinkSync(output);
for(const [left,right,wanted] of [[input,output,0],[input,hard,1],[input,link,1],[input,`${input}/child`,2],[`${work}/missing`,output,2],[output,output,1]]) {
  assert.equal(Number(run(native,['--pair-identity',left,right]).stdout.trim()),wanted);
  if(wanted===2)assert.throws(()=>sameFile(bytes(left),bytes(right)),HostOperationError);
  else assert.equal(sameFile(bytes(left),bytes(right)),BigInt(wanted));
}
// Success goes through the real HIR writer in each half; no write-probe can
// turn a skipped guard into evidence that a safe output was published.
for(const side of ['C','Kofun']) {
  if(fs.existsSync(output))fs.unlinkSync(output);
  const result=side==='C'?invokeC(native,modes[0],input,output):invokeKofun(pairSource,modes[0],input,output);
  assert.equal(result.status,0,result.stdout);assert.match(fs.readFileSync(output,'utf8'),/^schema\|kofun\.selfhost-hir\/v1/);
  assert.equal(fs.readFileSync(input,'utf8'),source);
}
for(const code of ['EACCES','EIO','EOVERFLOW','EPERM','ENOTDIR','ELOOP']) {
  const result=run(native,['--pair-identity',input,output],{env:{...process.env,KOFUN_PAIR_STAT_FAULT:output,KOFUN_PAIR_STAT_ERRNO:code}});
  assert.equal(result.stdout,'2\n');
  assert.throws(()=>sameFile(bytes(input),bytes(output),p=>{
    if(text(p)===output) { const error=new Error('injected lookup');error.code=code;throw error; }
    return fs.statSync(text(p),{bigint:true});
  }),error=>error instanceof HostOperationError && error.kind==='lookup');
}
console.log('PASS: every writer and all three compiler outputs, six aliases, absent output, and lookup-error precedence without writes');

function changeOnce(source,needle,replacement) {
  assert(source.includes(needle),`mutation anchor missing: ${needle}`);
  return source.replace(needle,replacement);
}
// These mutations remove the production decisions, then run the same behavior
// checks. A syntax error or failed mutant build does not count as detection.
const badScalarC=buildNative('no-c-scalar',changeOnce(cSource,'Stage2Scalar scalar = stage2_unicode_scalar_at(identifier, length, (int64_t)cursor);','Stage2Scalar scalar = {STAGE2_SCALAR_OK, 65, 1};'));
assert.notEqual(nativeLower(badScalarC,fixture.cases[0]),expected.get(fixture.cases[0].name));
const badScalarK=loadCompiler({validate:validateSource,source:pairSource.replaceAll('stage2_unicode_scalar_at(identifier, cursor)','65')});
assert.notEqual(kofunLower(badScalarK,fixture.cases[0]),expected.get(fixture.cases[0].name));
const badIdentityC=buildNative('no-c-identity',cSource.replaceAll('if (identity == STAGE2_FILE_SAME) {','if (false && identity == STAGE2_FILE_SAME) {'));
const badIdentityK=pairSource.replaceAll('if stage2_same_file(input_path, output_path) == 1 {','if false && stage2_same_file(input_path, output_path) == 1 {');
for(const [side,pair] of [['C',badIdentityC],['Kofun',badIdentityK]]) {
  fs.writeFileSync(input,source);
  const result=side==='C'?invokeC(pair,modes[0],input,hard):invokeKofun(pair,modes[0],input,hard);
  assert.equal(result.status,0,result.stdout);
  assert.notEqual(fs.readFileSync(input,'utf8'),source,`${side}: removing identity guard must overwrite the fixture`);
}
// Every escaping dispatch has an executable fixture, not just a declared
// inventory. Bypass each Kofun call separately while preserving the parser.
const calls=[...pairSource.matchAll(/\bc_identifier_name\(/g)].filter(m=>!pairSource.slice(Math.max(0,m.index-3),m.index).endsWith('fn '));
for(const call of calls) {
  const mutated=pairSource.slice(0,call.index)+'pair_unescaped('+pairSource.slice(call.index+'c_identifier_name('.length)+'\nfn pair_unescaped(value: Text) -> Text { return value }\n';
  const side=loadCompiler({source:mutated,validate:validateSource});
  assert(fixture.cases.some(test=>kofunLower(side,test)!==expected.get(test.name)),`unexercised escape funnel at byte ${call.index}`);
}
console.log(`PASS: removing either scalar path or identity guard fails; all ${calls.length} Kofun escape dispatch mutations detected`);
// Prove the C dispatch inventory independently too: agreement alone could
// miss a fixture that never passes through one of the maintained C funnels.
const cCalls=[...cSource.matchAll(/\bc_identifier_name\(/g)].filter(m=>!cSource.slice(Math.max(0,m.index-13),m.index).endsWith('static char *'));
for(const [index,call] of cCalls.entries()) {
  const mutated=(cSource.slice(0,call.index)+'pair_unescaped('+cSource.slice(call.index+'c_identifier_name('.length))
    .replace('static char *c_identifier_name(', 'static char *pair_unescaped(const char *identifier) { return owned_text(identifier); }\nstatic char *c_identifier_name(');
  const binary=buildNative(`c-escape-${index}`,mutated);
  assert(fixture.cases.some(test=>nativeLower(binary,test)!==expected.get(test.name)),`unexercised C escape funnel at byte ${call.index}`);
}
console.log(`PASS: all ${cCalls.length} C escape dispatch mutations detected`);
console.log(`PASS: Stage 2 host-primitives pair (${work})`);
fs.rmSync(work,{recursive:true});
