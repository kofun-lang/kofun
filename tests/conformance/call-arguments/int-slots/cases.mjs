// #1944. Each row fixes a declaration slot and the result when the
// marked value is 7. Neither depends on the compiler's binding order.
const pair = 'fn pair(left a: Int, right b: Int) -> Int { return a * 10 + b }';
const identity = 'fn identity(n: Int) -> Int { return n }';
const calls = [
  ['positional', identity, 'identity', 1, 'identity(§)', 7],
  ['labelled', 'fn identity(num n: Int) -> Int { return n }', 'identity', 1, 'identity(num: §)', 7],
  ['reverse-first', pair, 'pair', 1, 'pair(right: 4, left: §)', 74],
  ['reverse-second', pair, 'pair', 2, 'pair(right: §, left: 4)', 47],
  ['subject', identity, 'identity', 1, '§ |> identity()', 7],
  ['pipe-positional', 'fn add(a: Int, b: Int) -> Int { return a + b }',
    'add', 2, '4 |> add(§)', 11],
  ['pipe-labelled', 'fn add(a: Int, num b: Int) -> Int { return a + b }',
    'add', 2, '4 |> add(num: §)', 11],
  ['pipe-reverse', 'fn digits(a: Int, middle b: Int, last c: Int) -> Int { return a * 100 + b * 10 + c }',
    'digits', 3, '4 |> digits(last: §, middle: 3)', 437],
];

const label = 'fn label() -> Text { return "ok" }\n';
const show = 'fn show(n: Int) -> Text { return to_text(n) }\n';
const size = 'fn size(read t: Text) -> Int { return len(t) }\n';
const argumentsByType = [
  ['pipeline-text', 'Text', '', '((7 |> show()))', show],
  ['pipeline-alias', 'Text', 'let answer = (7 |> show()) ', 'answer', show],
  ['pipeline-length', 'Int', '', '("1234567" |> size())', size],
  ['pipeline-product', 'Int', '', '("1234567" |> size()) * 1', size],
  ['pipeline-sum', 'Int', '', '((("abc" |> size()) + 4))', size],
  ['pipeline-concat', 'Text', '', '(1 |> show()) + (2 |> show())', show],
  ['literal', 'Text', '', '"ok"'],
  ['group', 'Text', '', '(("本文"))'],
  ['inferred', 'Text', 'let value = "ok" ', 'value'],
  ['annotated', 'Text', 'let value: Text = "ok" ', 'value'],
  ['alias', 'Text', 'let value = "日本語" let copy = value ', 'copy'],
  ['result', 'Text', '', 'label()', label],
  ['group-result', 'Text', '', '((label()))', label],
  ['conversion', 'Text', '', 'to_text(7)'],
  ['bool', 'Bool', 'let flag = true ', 'flag'],
  ['list', 'List[Int]', '', '[1, 2]'],
  ['integer', 'Int', '', '7'],
  ['length', 'Int', 'let value = "1234567" ', 'len(value)'],
  ['computed', 'Int', '', '(len(label()) + 5)', label],
];

export function cases() {
  const samples = [...priorErrors(), ...signedPipelines(), ...shadowedCalls(), ...lexicalPipelines()];
  for (const [shape, declaration, callee, slot, call, answer] of calls) {
    const [left, right] = call.split('§');
    for (const [origin, type, setup, value, helper = ''] of argumentsByType) {
      const name = shape + '-' + origin;
      const ok = type === 'Int';
      const main = 'fn main() -> Int { ' + setup + (ok ? 'print(' : 'return ');
      const tail = right + (ok ? ') return 0' : '') + ' }\n';
      const definitions = declaration + '\n' + helper;
      // Exercise both forward references and declarations before use.
      const forward = origin === 'group-result' || origin === 'annotated' || origin === 'computed' ||
        origin === 'pipeline-alias';
      const prefix = (forward ? '' : definitions) + main + left;
      const source = prefix + value + tail + (forward ? definitions : '');
      if (ok) {
        samples.push({name, source, expected: {output: answer + '\n'}});
        continue;
      }
      const start = Buffer.byteLength(prefix);
      // Existing Bool and List failures are point diagnostics.
      const end = type === 'Text' ? start + Buffer.byteLength(value) : start;
      const message = 'error[E2S15]: Core function `' + callee + '` expects Int for argument ' +
        slot + ', got ' + type + ' at byte ' + start + '\n';
      samples.push({name, source, expected: {code: 'E2S15', message, start, end}});
    }
  }
  return samples;
}

// Diagnosis belongs to the first broken expression. The outer slot
// cannot take ownership of an error inside a call or an operator.
function priorErrors() {
  const samples = [];
  const wrongType = 'Core function `show` expects Int for argument 1, got ';
  for (const [name, setup, value, token, code, reason] of [
    ['inner-list', '', 'show([1,2])', '[', 'E2S15', wrongType + 'List[Int]'],
    ['inner-bool', 'let flag = true ', 'show(flag)', 'flag', 'E2S15', wrongType + 'Bool'],
    ['inner-literal', '', 'show(true)', 'true', 'E2S12', 'invalid Int expression'],
    ['operator', '', '"a" + 1', '+', 'E2S155', 'operator `+` requires Text + Text or matching numeric operands'],
    ['field', '', '"ok".x', 'x', 'E2S32',
      'member `x` cannot be read from a string literal; only a field of a bound record local is read'],
  ]) {
    const prefix = identity + '\n' + show + 'fn main() -> Int { ' + setup + 'return identity(';
    const source = prefix + value + ') }\n';
    const start = Buffer.byteLength(prefix + value.slice(0, value.indexOf(token)));
    const message = 'error[' + code + ']: ' + reason + ' at byte ' + start + '\n';
    samples.push({name, source, expected: {code, message, start, end: start, earlier: code !== 'E2S15'}});
  }
  return samples;
}

// The result of a grouped pipeline is also the type of the operand.
// A leading sign in a new condition has no left operand, even when the
// preceding statement ends in a fractional literal.
function signedPipelines() {
  const prefix = size + 'fn probe() -> Int { ';
  const suffix = ' }\nfn main() -> Int { print(probe()) return 0 }\n';
  const group = '("abc" |> size())';
  const samples = [
    {name: 'unary-after-float', expected: {output: '6\n'}, source: prefix +
      'let d = 2.0f64\nif -' + group + ' < 0 { return 6 } return 1' + suffix},
    {name: 'unary-after-condition', expected: {output: '6\n'}, source: prefix +
      'if 1.0f64 < 1.5f64 && -' + group + ' < 0 { return 6 } return 1' + suffix},
    {name: 'unary-after-decimal', expected: {output: '3\n'}, source: prefix +
      'let d = 2.0\nreturn +' + group + suffix},
  ];
  for (const [name, left, right, types] of [
    ['decimal-left', '(2.0)', group, 'Decimal and Int'],
    ['decimal-right', group, '2.0', 'Int and Decimal'],
  ]) {
    const before = prefix + 'return ' + left + ' ';
    const start = Buffer.byteLength(before);
    const message = 'error[E2S100]: operator `-` mixes ' + types + ' at byte ' + start +
      '; write Decimal.from_int(...)\n';
    samples.push({name, source: before + '- ' + right + suffix,
      expected: {code: 'E2S100', message, start, end: start + 1}});
  }
  return samples;
}

function shadowedCalls() {
  const prefix = identity + '\n' + show;
  return [
    {name: 'local-function', expected: {output: '8\n'}, source: prefix +
      'fn main() -> Int { let show = (x: Int) => x + 1 print(identity(show(7))) return 0 }\n'},
    {name: 'parameter-function', expected: {output: '8\n'}, source: prefix +
      'fn relay(show: (Int) -> Int) -> Int { return identity(show(7)) }\n' +
      'fn inc(x: Int) -> Int { return x + 1 }\n' +
      'fn main() -> Int { print(relay(inc)) return 0 }\n'},
  ];
}

// This pipeline profile requires a top-level declaration. The call cannot
// silently disappear or acquire the slots of a shadowed function.
function lexicalPipelines() {
  const samples = [];
  const target = 'show';
  const code = 'E2S158';
  for (const [site, declaration, body] of [
    ['local', '', 'return 7 |> @()'],
    ['nested', show, 'return identity((7 |> @()))'],
    ['branch', show, 'return if true { 7 |> @() } else { 0 }'],
    ['arm', show, 'return match false { true => { 0 }, _ => { 7 |> @() }, }'],
    ['group', show, 'return (7 |> @())'],
    ['argument', show, 'return 7 |> @()'],
    ['chain', '', 'return 7 |> identity() |> @()'],
    ['text', 'fn show(read text: Text) -> Int { return len(text) }\n', 'return "値" |> @()'],
  ]) {
    const fn = site === 'argument' ?
      'fn useIt(show: (Int) -> Int) -> Int { ' :
      'fn main() -> Int { let show = n => n + 1 ';
    const after = site === 'argument' ?
      'fn inc(n: Int) -> Int { return n + 1 }\nfn main() -> Int { return useIt(inc) }\n' : '';
    const [before, rest] = body.split('@');
    const prefix = identity + '\n' + declaration + fn + before;
    const source = prefix + target + rest + ' }\n' + after;
    const start = Buffer.byteLength(prefix);
    const end = start + target.length;
    const message = 'error[E2S158]: a pipeline cannot call a lexical binding at byte ' + start + '\n';
    samples.push({name: 'lexical-pipe-' + site, source, expected: {code, message, start, end}});
  }
  return samples;
}
