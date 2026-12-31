// #1947. Pick results that differ from the corresponding builtins.
// For declared print, use the exit status to check the value and expect silence.
const count = 'fn len(t: Text) -> Int { if t == "abc" { return 90 } return 91 }';
const show = 'fn to_text(n: Int) -> Text { if n == 7 { return "seven" } return "other" }';
const slice = 'fn text_slice(t: Text, a: Int, b: Int) -> Text { if a < b { return t } return "empty" }';
const lenInt = 'fn len(n: Int) -> Int { return n + 70 }';
const showInt = 'fn to_text(n: Int) -> Int { return n + 1 }';
const sliceInt = 'fn text_slice(t: Text, a: Int, b: Int) -> Int { if t == "abc" { return a + b } return 0 }';
const print = 'fn print(n: Int) -> Int { return n + 7 }';
const ioPrint = 'fn print(n: Int) -> Int { return n + len(args()) }';

function program(definitions, body, forward = false) {
  const main = 'fn main() -> Int { ' + body + ' }';
  const lines = forward ? [main, definitions] : [definitions, main];
  return lines.filter(Boolean).join('\n') + '\n';
}

export function cases() {
  const samples = [];
  function accept(name, source, output = '') {
    samples.push({name, source, expected: {output}});
  }
  // Mark a half-open span with @...@, or a byte position with @@.
  function reject(name, marked, code, reason, hint = '') {
    const [prefix, token, suffix] = marked.split('@');
    const start = Buffer.byteLength(prefix);
    const end = start + Buffer.byteLength(token);
    const message = 'error[' + code + ']: ' + reason + ' at byte ' + start + hint + '\n';
    samples.push({name, source: prefix + token + suffix, expected: {code, message, start, end}});
  }
  for (const [name, definition, call, result] of [
    ['len-text', count, 'len("abc")', '90'],
    ['show-text', show, 'to_text(7)', 'seven'],
    ['slice-text', slice, 'text_slice("abc", 0, 1)', 'abc'],
    ['len-int', lenInt, 'len(4)', '74'],
    ['show-int', showInt, 'to_text(7)', '8'],
    ['slice-int', sliceInt, 'text_slice("abc", 0, 1)', '1'],
  ]) {
    const body = 'print(' + call + ') return 0';
    accept(name, program(definition, body), result + '\n');
    accept(name + '-forward', program(definition, body, true), result + '\n');
  }
  for (const [name, definition, call, result] of [
    ['len-pipe', lenInt, '4 |> len()', '74'],
    ['show-pipe', showInt, '7 |> to_text()', '8'],
    ['slice-pipe', sliceInt, '"abc" |> text_slice(0, 1)', '1'],
    ['len-pair', 'fn len(a: Int, b: Int) -> Int { return a * 10 + b }', 'len(2, 3)', '23'],
    ['show-nullary', 'fn to_text() -> Int { return 11 }', 'to_text()', '11'],
    ['slice-unary', 'fn text_slice(n: Int) -> Int { return n + 20 }', 'text_slice(2)', '22'],
    ['nested', show + '\n' + count, 'len(to_text(7))', '91'],
    ['utf8', slice, 'text_slice("日本語", 0, 3)', '日本語'],
  ]) {
    accept(name, program(definition, 'let result = ' + call + ' print(result) return 0'), result + '\n');
  }
  accept('builtins', program('', 'print(len("abc")) print(to_text(7)) print(text_slice("abc", 0, 1)) return 0'),
    '3\n7\na\n');
  accept('print-call', program(print, 'return print(3) - 10'));
  accept('print-value', program(print + '\nfn apply(x: Int, f: Int -> Int) -> Int { return f(x) }',
    'return apply(3, print) - 10', true));
  accept('print-explicit-discard', program(print, 'let _ = print(3) return 0'));
  accept('print-pipe', program(print, 'let result = 3 |> print() return result - 10'));
  accept('print-if', program(print, 'let result = if true { print(3) } else { 1 } return result - 10'));
  accept('print-else', program(print, 'let result = if false { 1 } else { print(3) } return result - 10'));
  accept('print-match', program(print,
    'let result = match true { true => { print(3) }, false => { 1 }, } return result - 10'));
  accept('print-pure', program(print + '\npure fn check() -> Int { return print(3) }', 'return check() - 10'));
  accept('print-io', program(ioPrint, 'print(3) return 0'));
  accept('print-io-argument', program(print, 'print(len(args())) return 0'));

  for (const mode of ['read', 'take']) {
    const declared = 'fn print(' + mode + ' x: Fixed[2]) -> Int { return 7 }';
    const invoke = 'fn wrap(' + mode + ' y: Fixed[2]) -> Int { return print(y) }';
    accept('print-fixed-' + mode, program(declared + '\n' + invoke, 'return 0'));
  }

  // The flat enum checker keeps its original position and parse products.
  reject('builtin-print-arm', program('type Tag = | A | B\n' +
    'fn item(v: Tag) -> Int { return match v { A => { @@print(3) }, B => { 0 }, } }',
    'return 0'), 'E2S30', 'value-position match arm must produce Int, not Void');
  reject('print-statement-arity', program(print, '@print@(2, 3) return 0', true), 'E2S17',
    'Core function `print` expects 1 arguments, got 2');
  reject('print-statement-argument', program(print, 'print(@"値"@) return 0'), 'E2S15',
    'Core function `print` expects Int for argument 1, got Text');
  const discard = 'discarded result of pure call `print`';
  reject('print-discard', program(print, '@@print(3) return 0'), 'E2S223', discard);
  reject('print-discard-forward', program(print, '# 日本語\n@@print(3) return 0', true), 'E2S223', discard);
  reject('print-discard-pure', program(print + '\npure fn check() -> Int { @@print(3) return 0 }',
    'return check()'), 'E2S223', discard);
  reject('print-direct-io', program('pure @@fn check() -> Int { print(3) return 0 }', 'return check()'),
    'E2S176', '`pure fn check` reaches `print` directly');
  reject('print-indirect-io', program(ioPrint + '\npure @@fn check() -> Int { return print(3) }', 'return check()'),
    'E2S176', '`pure fn check` reaches `args` through `print`');

  for (const [callee, definition] of [
    ['len', lenInt], ['to_text', showInt], ['text_slice', sliceInt], ['print', print],
  ]) {
    const arity = callee === 'text_slice' ? 3 : 1;
    const args = callee === 'text_slice' ? '"abc", "値", 1' : '"値"';
    const slot = callee === 'text_slice' ? 2 : 1;
    const marked = '@' + callee + '@';
    reject(callee + '-arity', program(definition, 'return ' + marked + '()'), 'E2S17',
      'Core function `' + callee + '` expects ' + arity + ' arguments, got 0');
    reject(callee + '-argument', program(definition, 'return ' + callee + '(' +
      args.replace('"値"', '@"値"@') + ')', true), 'E2S15',
      'Core function `' + callee + '` expects Int for argument ' + slot + ', got Text');
    reject(callee + '-local', program(definition, 'let ' + callee + ' = n => n return ' + marked + '(3)'),
      'E2S16', 'a call through a local binding named `' + callee + '` is not supported; rename the binding');
  }
  printValues(accept, reject);
  return samples;
}

// #1950. A statement can share a spelling with a binding. Check the
// same read at the start of an arm and inside a compound expression.
function printValues(accept, reject) {
  const keep = 'fn keep(n: Int) -> Int { return n }';
  for (const [arm, value] of [
    ['if', 'if true { print } else { 0 }'],
    ['else', 'if false { 0 } else { print + 1 }'],
    ['group', 'if true { ((print)) } else { 0 }'],
    ['arm', 'match true { true => { print }, _ => { 0 }, }'],
    ['wildcard', 'match false { true => { 0 }, _ => { print + 1 }, }'],
    ['nested', 'if true { match false { true => { 0 }, _ => { print }, } } else { 0 }'],
    ['argument', 'keep(print)'],
  ]) {
    const expected = value.includes(' + ') ? 8 : 7;
    const use = 'fn use(print: Int) -> Int { return ' + value + ' }';
    const local = 'let print = 7 let n = ' + value + ' return n - ' + expected;
    accept('print-local-' + arm, program(keep, local));
    accept('print-parameter-' + arm, program(keep + '\n' + use, 'return use(7) - ' + expected, true));
  }
  accept('print-enum', program('type Tag = | A | B\n' +
    'fn item(x: Tag, print: Int) -> Int { return match x { A => { print }, B => { 0 }, } }',
    'let x: Tag = A return item(x, 7) - 7'));
  accept('print-after-block', program('', 'if true { let print = 7 let n = print + 1 } print(4) return 0'), '4\n');
  accept('print-ordinary', program(keep, 'print(keep(4)) return 0'), '4\n');

  accept('print-constant', program('let print = 7', 'let answer = if true { print } else { 1 } return answer - 7'));
  const moduleRead = 'pure fn sample() -> Int { return keep(print) }\nlet print = 7';
  accept('print-constant-argument', program(keep + '\n' + moduleRead, 'return sample() - 7', true));
  reject('print-constant-call', program('let print = 7\npure @@fn f() -> Int { print(1) return 0 }',
    'return f()'), 'E2S176', '`pure fn f` reaches `print` directly');
  const number = keep + '\nlet print = 7';
  accept('print-constant-sum', program(number, 'return keep(print + 1) - 8'));
  accept('print-constant-output', program(number, 'print(keep(print)) return 0'), '7\n');
  accept('constant-product', program(keep + '\nlet factor = 7', 'return keep(factor * 2) - 14', true));
  accept('print-constant-unused', program('let print = 7', 'print(4) return 0'), '4\n');
  accept('constant-shadowed', program('let accent = 7', 'let accent = 4 return accent - 4'));
  accept('constant-call', program(keep + '\nlet len = 7', 'return keep(len("abc")) - 3'));
  accept('print-write', program('',
    'let mut print = 2 print = print + 5 let answer = if true { print } else { 1 } return answer - 7'));
  accept('print-index-write', program('',
    'let mut print: List[Int] = [1, 2] print[0] = 7 return print[0] - 7'));
  accept('print-pure-read', program('pure fn use(print: Int) -> Int { return if true { print } else { 0 } }',
    'return use(7) - 7'));
  const hint = '; declare it with `let mut`';
  reject('print-immutable', program('', 'let print = 2 @@print = 7 return print'), 'E2S22',
    'cannot assign to immutable binding `print`', hint);
  reject('print-immutable-list', program('', 'let print: List[Int] = [1, 2] @@print[0] = 7 return print[0]'),
    'E2S22', 'cannot assign through immutable List[Int] binding `print`', hint);
  reject('print-unbound-write', program('', '@@print = 4 return 0'), 'E2S13', 'expected `print(`');
  reject('print-malformed', program('', 'let print = 1 @@print 4 return 0'), 'E2S13', 'expected `print(`');

  const reason = 'builtin `print` returns Void and cannot be used as a value';
  reject('void-constant', program(number, 'keep(@print(print)@) return 0'), 'E2S15', reason);
  reject('void-constant-add', program(number, 'return keep(print + @print(4)@)'), 'E2S15', reason);
  reject('void-constant-return', program(number, 'return keep(@print(4)@)'), 'E2S15', reason);
  for (const [name, body] of [
    ['return', 'return @print(4)@'],
    ['nested', 'print(@print("値")@) return 0'],
    ['init', 'let n = @print(4)@ return n'],
    ['typed', 'let n: Int = @print(4)@ return n'],
    ['assign', 'let mut n = 3 n = @print(4)@ return n'],
    ['discard', 'let _ = @print(4)@ return 0'],
    ['argument', 'return keep(@print(4)@)'],
    ['grouped', 'return keep(((@print(4)@)))'],
    ['right', 'return 7 + @print(4)@'],
    ['left', 'return @print(4)@ + 7'],
    ['condition', 'if @print(4)@ == 0 { return 1 } return 0'],
    ['condition-right', 'if 0 == @print(4)@ { return 1 } return 0'],
    ['unselected', 'return if true { 0 } else { (@print(4)@) }'],
    ['lambda', 'let f = (n: Int) => @print(n)@ return f(2)'],
    ['unused', 'let f = fn() => @print(4)@ return 0'],
    ['trivia', 'return @print (keep(4))@'],
  ]) {
    reject('void-' + name, program(keep, '# 日本語\n' + body), 'E2S15', reason);
  }
  reject('void-length', program('', 'return len(@@print(4))'), 'E2S15',
    'builtin `len` expects TextOrList for argument 1, got Void');
  reject('void-statement', program('', '@@print 4 return 0'), 'E2S13', 'expected `print(`');
  reject('unbound-if', program('', 'return if true { @print@ } else { 0 }'), 'E2S35',
    'unknown lexical binding `print`');
  reject('unbound-arm', program('', 'return match true { true => { @print@ }, _ => { 0 }, }'), 'E2S35',
    'unknown lexical binding `print`');
  reject('bound-call', program('', 'let print = 7 return @print@(4)'), 'E2S16',
    '`print` is a local binding that is not callable');
  reject('pure-void', program('pure @@fn f() -> Int { return print(4) }', 'return f()'),
    'E2S176', '`pure fn f` reaches `print` directly');
}
