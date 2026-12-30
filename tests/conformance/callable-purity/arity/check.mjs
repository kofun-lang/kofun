// #1943. Keep both the callee slot and the byte of the actual argument
// independent of the compiler's call binding and signature routines.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

export function arityCases(work) {
  const directory = path.resolve(work, 'arity');
  fs.mkdirSync(directory, {recursive: true});
  const samples = new Map();
  function add(name, definitions, expected, slot = 1) {
    const file = path.join(directory, 'arity-' + name + '.kofun');
    assert(!samples.has(file), name);
    const input = definitions.join('\n') + '\nfn main() -> Int { print(test()) return 0 }\n';
    const parts = input.split('§');
    let diagnostic, span;
    if (Array.isArray(expected)) {
      assert.equal(parts.length, 3, name);
      span = Buffer.byteLength(parts[0]) + '..' + Buffer.byteLength(parts[0] + parts[1]);
      const [wanted, supplied] = expected;
      diagnostic = 'error[E2S15]: argument ' + slot + ' of `apply` expects callable arity ' +
        wanted + ', got ' + supplied + ' at byte ' + Buffer.byteLength(parts[0]) + '\n';
    } else if (typeof expected === 'string') {
      assert.equal(parts.length, 2, name);
      assert.equal(expected.split('@').length, 2, name);
      diagnostic = expected.replace('@', String(Buffer.byteLength(parts[0]))) + '\n';
    } else {
      assert.equal(parts.length, 1, name);
    }
    fs.writeFileSync(file, parts.join(''));
    samples.set(file, {name, diagnostic, expected, span});
  }

  // Both callable spellings have one domain. Verify zero and multiple
  // parameters as well, with and without a purity requirement.
  for (let wanted = 0; wanted <= 3; ++wanted) {
    const domain = Array(wanted).fill('Int').join(', ');
    const args = Array(wanted).fill('2').join(', ');
    for (let actual = 0; actual <= 3; ++actual) {
      const parameters = Array.from({length: actual}, (_, i) => 'v' + i);
      const declaration = parameters.map(n => n + ': Int').join(', ');
      const body = [...parameters, '1'].join(' + ');
      const fn = 'fn fetch(' + declaration + ') -> Int { return ' + body + ' }';
      for (const required of [false, true]) {
        for (const reverse of [false, true]) {
          const type = (required ? 'pure ' : '') + '(' + domain + ') -> Int';
          const apply = 'fn apply(f: ' + type + ') -> Int { return f(' + args + ') }';
          const value = wanted === actual ? 'fetch' : '§fetch§';
          const caller = (reverse ? 'pure ' : '') + 'fn test() -> Int { return apply(' + value + ') }';
          const lines = ['# 適用', fn, apply, caller];
          if (reverse) lines.reverse();
          const label = [wanted, actual, +required, +reverse].join('-');
          add(label, lines, wanted === actual ? 1 + 2 * actual : [wanted, actual]);
        }
      }
    }
  }

  const one = 'fn fetch(x: Int) -> Int { return x + 1 }';
  const two = 'fn fetch(x: Int, y: Int) -> Int { return x + y }';
  const unary = 'fn apply(f: (Int) -> Int, x: Int) -> Int { return f(x) }';
  const bare = 'fn apply(f: Int -> Int, num x: Int) -> Int { return f(x) }';
  const labelled = 'fn apply(via f: Int -> Int, num x: Int) -> Int { return f(x) }';
  const pipe = 'fn apply(x: Int, f: (Int) -> Int) -> Int { return f(x) }';
  const call = expr => 'fn test() -> Int { return ' + expr + ' }';
  const local = body => 'fn test() -> Int { ' + body + ' }';
  const forward = 'fn send(value: (Int, Int) -> Int) -> Int { return apply(§(value)§, 3) }';
  const rebind = 'fn send(fetch: (Int, Int) -> Int) -> Int { return apply(§fetch§, 3) }';
  add('forward', [two, forward, unary, call('send(fetch)')], [1, 2]);
  add('forward-shadow', [two.replace('fetch', 'other'), one, rebind, unary, call('send(other)')], [1, 2]);
  add('local-shadow', [one, unary, local('let fetch = (x: Int, y: Int) => x + y return apply(§fetch§, 3)')], [1, 2]);
  add('local-match', [two, unary, local('let fetch = (x: Int) => x + 5 return apply(fetch, 3)')], 8);
  add('callee-shadow', [one, unary, 'fn send(apply: (Int) -> Int) -> Int { return apply(3) }', call('send(fetch)')], 4);
  add('trailing', [pipe, call('apply(3) §fn(x: Int, y: Int) => x + y§')], [1, 2], 2);
  add('block', [pipe, call('apply(3) §fn(x: Int, y: Int) { return x + y }§')], [1, 2], 2);
  add('inline', [unary, call('apply(§(x: Int, y: Int) => x + y§, 3)')], [1, 2]);
  add('bare', [two, bare, call('apply(§fetch§, num: 3)')], [1, 2]);
  add('bare-ok', [one, bare, call('apply(fetch, num: 3)')], 4);
  add('labels', [labelled, two, call('send(fetch)'),
    'fn send(g: (Int, Int) -> Int) -> Int { return apply(num: 2, via: §g§) }'], [1, 2]);
  add('labels-ok', [labelled, one, call('send(fetch)'),
    'fn send(g: Int -> Int) -> Int { return apply(num: 2, via: g) }'], 3);
  add('labels-local', [labelled, local('let f = (x: Int) => x + 7 return apply(num: 2, via: f)')], 9);
  add('piped', [two, pipe, call('3 |> apply(§fetch§)')], [1, 2], 2);
  add('pipe-zero', ['fn fetch() -> Int { return 4 }',
    'fn apply(x: Int, f: () -> Int) -> Int { return x + f() }', call('3 |> apply(fetch)')], 7);
  add('pipe-multiple', [two, 'fn apply(x: Int, f: (Int, Int) -> Int) -> Int { return f(x, 2) }',
    call('3 |> apply(fetch)')], 5);
  add('pipe-twice', [one, pipe, call('3 |> apply(fetch) |> apply(fetch)')], 5);
  add('pipe-lambda', [pipe, call('3 |> apply((x: Int) => x + 9)')], 12);

  add('unicode', [two.replace('fetch', '変換'), unary, call('apply(§変換§, 3)')], [1, 2]);
  add('comment', [two, unary, call('apply(§fetch§  # 引数\n    , 3)')], [1, 2]);
  add('shadow-lambda', [unary, local('let apply = (x: Int) => x + 1 return apply(2)')], 3);

  // Reordered labels are applied to declaration slots. A callable also
  // needs a pointer temporary with a parenthesized domain.
  const pair = 'fn apply(first f: () -> Int, second g: (Int, Int) -> Int) -> Int { return f() * 10 + g(2, 3) }';
  const order = 'fn send(u: () -> Int, v: (Int, Int) -> Int) -> Int { return apply(second: v, first: u) }';
  const zero = 'fn start() -> Int { return 7 }';
  add('labels-multi', [zero, two, pair, order, call('send(start, fetch)')], 75);
  add('labels-first-error', [zero, two, pair, order.replace('second: v, first: u', 'second: §u§, first: v'),
    call('send(start, fetch)')], [2, 0], 2);
  add('labels-second-error', [zero, two, pair, order.replace('first: u', 'first: §v§'),
    call('send(start, fetch)')], [0, 2]);
  add('labels-domain', [one, unary.replace('x: Int', 'num x: Int'), call('apply(fetch, num: 3)')], 4);
  add('labels-pipeline', ['fn apply(x: Int, via f: (Int) -> Int) -> Int { return f(x) }',
    local('let inc = x => x + 3 return 3 |> apply(via: inc)')], 6);

  // The actual may follow a label directly. Only a declared callable
  // slot accepts a bare function name. A lexical binding still wins.
  add('named-label', [one, labelled, call('apply(num: 4, via: fetch)')], 5);
  add('named-label-arity', [two, labelled, call('apply(num: 4, via: §fetch§)')], [1, 2]);
  add('named-label-pipe', [one, 'fn apply(x: Int, via f: (Int) -> Int) -> Int { return f(x) }',
    call('3 |> apply(via: fetch)')], 4);
  add('named-label-pair', [zero, two, pair, call('apply(second: fetch, first: start)')], 75);
  add('named-label-shadow', [one, labelled,
    local('let fetch = (x: Int, y: Int) => x + y return apply(via: §fetch§, num: 4)')], [1, 2]);
  add('named-label-unbound', [labelled, call('apply(via: §fetch, num: 4)')],
    'error[E2S35]: unknown lexical binding `fetch` at byte @');
  add('named-label-wrong-slot', [one, 'fn apply(num x: Int) -> Int { return x }',
    call('apply(num: §fetch)')], 'error[E2S35]: unknown lexical binding `fetch` at byte @');
  add('named-label-effect', [one.replace('return', 'print(x) return'),
    'fn apply(via f: pure (Int) -> Int) -> Int { return f(3) }', call('apply(via: §fetch)')],
    'error[E2S218]: argument `fetch` to `pure` parameter `f` of `apply` reaches `print` directly at byte @');

  add('named-label-boundary', [one.replace('return', 'print(x) return'),
    labelled, 'pure §fn test() -> Int { return apply(num: 4, via: fetch) }'],
    'error[E2S176]: `pure fn test` reaches `print` through `fetch` at byte @');

  // The callable subset uses Int parameters and an Int result. Equal
  // argument counts alone cannot justify passing a C function pointer.
  const wrongType = 'error[E2S15]: a callable argument requires Int parameters and an Int result at byte @';
  for (const [name, definition] of [
    ['text', 'fn fetch(read t: Text) -> Int { return len(t) }'],
    ['fn', 'fn fetch(t: Int -> Int) -> Int { return t(3) }'],
    ['result', 'fn fetch(t: Int) -> Text { return "hi" }'],
    ['optional', 'fn fetch(t: Int?) -> Int { return t ?? 0 }'],
  ]) {
    add(name, [definition, unary, call('apply(§fetch, 3)')], wrongType);
    add(name + '-pipe', [definition, pipe, call('3 |> apply(§fetch)')], wrongType);
  }
  add('pipe-not-fn', [pipe, local('let fetch = 1 return 3 |> apply(§fetch§)')],
    [1, 'a non-callable value'], 2);
  add('pipe-trailing', [pipe, call('3 |> apply() fn(x: Int) => x + 9')], 12);

  // Earlier errors still win, even if the value also has the wrong arity.
  const capture = 'error[E2S96]: lambda argument at byte @ captures an enclosing binding; ' +
    'pass a lambda that reads only its parameters';
  add('capture-inline', [unary, local('let n = 4 return apply(§(x: Int, y: Int) => x + y + n, 3)')], capture);
  add('capture-name', [unary, local('let n = 4 let fetch = (x: Int) => x + n return apply(§fetch, 3)')], capture);
  add('outer-count', [two, unary, call('§apply(fetch)')],
    'error[E2S17]: Core function `apply` expects 2 arguments, got 1 at byte @');
  add('empty-slot', [unary, call('apply(§, 3)')],
    'error[E2S182]: argument list has an empty argument at this comma at byte @');
  add('unbound', [unary, call('apply(§fetch, 3)')], 'error[E2S35]: unknown lexical binding `fetch` at byte @');
  add('bool', [unary, call('apply(§true, 3)')], 'error[E2S12]: invalid Int expression at byte @');
  add('list', [unary, call('apply(§[1, 2], 3)')],
    'error[E2S15]: Core function `apply` expects Fn for argument 1, got List[Int] at byte @');
  const required = 'fn apply(f: pure (Int) -> Int, x: Int) -> Int { return f(x) }';
  add('impure', [two.replace('return', 'print(x) return'), required, call('apply(§fetch, 3)')],
    'error[E2S218]: argument `fetch` to `pure` parameter `f` of `apply` reaches `print` directly at byte @');
  add('unproven', [two, required, call('send(fetch)'),
    'fn send(x: (Int, Int) -> Int) -> Int { return apply(§x, 3) }'],
    'error[E2S219]: argument `x` to `pure` parameter `f` of `apply` is parameter `x` of `send`, ' +
    'which has no `pure` requirement at byte @');

  // A constructor and a function can have the same name. Neither
  // the declaration nor the pattern below is a call of the function.
  add('constructor', ['type T = | A(n: Int) | B',
    'fn A(f: (Int) -> Int) -> Int { return f(3) }', two,
    local('let v: T = A(2) match v { A(fetch) => { return fetch }, B => { return 0 }, } return 0')], 2);
  return samples;
}

export function checkArity(sample, result, generated, include) {
  const {name, diagnostic, expected} = sample;
  if (diagnostic) {
    assert.equal(result.status, 1, name);
    assert.equal(result.stdout, diagnostic, name);
    assert.equal(fs.readFileSync(generated, 'utf8'), 'previous C\n', name);
    return;
  }
  assert.equal(result.status, 0, name + ': ' + result.stdout);
  assert.equal(result.stdout, generated + '\n', name);
  const executable = generated.slice(0, -2);
  for (const level of ['-O0', '-O2']) {
    const cc = spawnSync(process.env.CC || 'cc', ['-std=c11', level, '-Wall', '-Wextra', '-Werror',
      '-pedantic', '-I' + include, generated, '-o', executable], {encoding: 'utf8'});
    assert.equal(cc.status, 0, name + ' ' + level + '\n' + cc.stderr);
    const run = spawnSync(executable, [], {encoding: 'utf8'});
    assert.equal(run.status, 0, name + ' ' + level);
    assert.equal(run.stderr, '', name);
    assert.equal(run.stdout, expected + '\n', name);
  }
}

function checkArityAPI(samples, root, work) {
  const driver = path.resolve(work, 'arity', 'api');
  const include = path.join(root, 'bootstrap/stage2');
  const source = path.join(root, 'tests/conformance/callable-purity/arity/driver.c');
  const cc = spawnSync(process.env.CC || 'cc', ['-std=c11', '-Wall', '-Wextra', '-Werror',
    '-pedantic', '-O0', '-I' + include, source, '-o', driver], {encoding: 'utf8'});
  assert.equal(cc.status, 0, cc.stderr);
  const checked = [...samples].filter(([, row]) => row.span);
  assert(checked.length > 0);
  const output = spawnSync(driver, checked.map(([file]) => file), {encoding: 'utf8'});
  assert.equal(output.status, 0, output.stderr);
  assert.equal(output.stderr, '');
  assert.equal(output.stdout, checked.map(([, row]) => row.span + ' ' + row.diagnostic).join(''));
  console.log('PASS: ' + checked.length + ' callable argument spans agree with the compiler API');
}

export function checkArityAdapters(samples, root, binary, work) {
  checkArityAPI(samples, root, work);
  const dir = path.resolve(work, 'arity', 'cli');
  fs.mkdirSync(dir, {recursive: true});
  const executable = path.join(dir, 'program');
  const c = executable + '.c';
  const marker = path.join(dir, 'cc-ran');
  const cc = path.join(dir, 'unexpected-cc');
  fs.rmSync(marker, {force: true});
  // build queries the target first. Any actual C compilation is a failure.
  fs.writeFileSync(cc, '#!/bin/sh\n' +
    'if test "$#" = 1 && test "$1" = -dumpmachine; then exec "$ARITY_CC" "$@"; fi\n' +
    ': >"$ARITY_CC_MARKER"\nexit 77\n', {mode: 0o755});
  const env = {
    ...process.env,
    CC: cc,
    ARITY_CC: process.env.CC || 'cc',
    ARITY_CC_MARKER: marker,
    KOFUN_STAGE2_COMPILER: path.resolve(binary),
    KOFUN_STAGE2_BUILD_DIR: path.join(dir, 'compiler'),
  };
  const selected = new Set(['0-1-0-0', '1-0-1-1', 'forward', 'labels', 'inline', 'piped']);
  for (const [source, {name, diagnostic}] of samples) {
    if (!selected.delete(name)) continue;
    assert(diagnostic?.startsWith('error[E2S15]'), name);
    fs.writeFileSync(executable, 'previous executable\n');
    fs.writeFileSync(c, 'previous C\n');
    for (const command of ['check', 'build', 'run']) {
      const args = [command, source];
      if (command === 'build') args.push('-o', executable, '--emit-c', c);
      const result = spawnSync(path.join(root, 'bin/kofun'), args, {env, encoding: 'utf8'});
      const label = name + ' ' + command;
      assert.equal(result.status, 1, label + '\n' + result.stderr);
      assert.equal(result.stdout, '', label);
      assert.equal(result.stderr, diagnostic, label);
      assert(!fs.existsSync(marker), label + ' launched the host C compiler');
      assert.equal(fs.readFileSync(executable, 'utf8'), 'previous executable\n', label);
      assert.equal(fs.readFileSync(c, 'utf8'), 'previous C\n', label);
    }
  }
  assert.equal(selected.size, 0);
  console.log('PASS: check, build and run preserve both destinations without compiling C');
}
