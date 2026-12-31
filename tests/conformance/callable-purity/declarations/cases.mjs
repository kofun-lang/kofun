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
  function reject(name, marked, code, reason) {
    const [prefix, token, suffix] = marked.split('@');
    const start = Buffer.byteLength(prefix);
    const end = start + Buffer.byteLength(token);
    const message = 'error[' + code + ']: ' + reason + ' at byte ' + start + '\n';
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
  return samples;
}
