// #1946. Mark the exact offending expression in the source template. A
// syntactically reachable branch must type-check even when never selected.
function messageFor(code, type, start) {
  const where = ' at byte ' + start;
  if (code === 'E2S101') return 'binding `x` is Int but its value is ' + type + where + '; convert explicitly';
  const messages = {
    E2S12: 'integer literal outside Int range',
    E2S28: 'value-position if branch must produce Int, got ' + type,
    E2S30: 'value-position match arm must produce Int, got ' + type,
    E2S15: 'expected an Int result, got ' + type,
  };
  if (!messages[code]) throw new Error(code);
  return messages[code] + where;
}
const apply = 'fn apply(value: Int, action: Int -> Int) -> Int { return action(value) }';
const label = 'fn label(n: Int) -> Text { return to_text(n) }';
const size = 'fn size(read word: Text) -> Int { return len(word) }';

export function cases() {
  const samples = [];
  function add(name, body, answer, helpers = [], forward = false, type = 'Text', text = '') {
    const sample = 'fn sample() -> Int { ' + body + ' }';
    const code = typeof answer === 'string' ? answer : '';
    const main = code ? 'fn main() -> Int { return sample() }' :
      'fn main() -> Int { print(sample()) return 0 }';
    const lines = forward ? [sample, main, ...helpers] : [...helpers, sample, main];
    const template = lines.join('\n') + '\n';
    if (!code) {
      samples.push({name, source: template, expected: {output: answer + '\n'}});
      return;
    }
    const parts = template.split('§');
    if (parts.length !== 3 || !parts[1]) throw new Error(name);
    const [prefix, value, suffix] = parts;
    const start = Buffer.byteLength(prefix);
    const end = start + Buffer.byteLength(value);
    const message = 'error[' + code + ']: ' + (text ? text + ' at byte ' + start : messageFor(code, type, start)) + '\n';
    samples.push({name, source: prefix + value + suffix, expected: {code, message, start, end}});
  }

  add('branch', 'let x = if true { §"ok"§ } else { "no" } return 1', 'E2S28');
  add('arm', 'return match true { true => { 1 }, false => { §"bad"§ }, }', 'E2S30');
  add('lambda', 'let f = (n: Int) => §to_text(n)§ return f(1)', 'E2S15');
  add('good', 'let f = (n: Int) => n + 1 return if true { f(1) } else { 0 }', 2);

  const identity = 'fn identity(n: Int) -> Int { return n }';
  for (const [name, annotation] of [['if-let', ''], ['if-typed-let', ': Text']]) {
    add(name, 'let answer' + annotation + ' = if true { §"hi"§ } else { "ho" } return identity(answer)',
      'E2S28', [identity]);
  }
  add('lambda-local', 'let s = (x:Int) => §to_text(x)§ return identity(s(2))', 'E2S15', [identity]);

  // The first group tests the selected branch, the second an unselected
  // one. Reverse the Bool patterns as well as the order of the results.
  for (const [origin, setup, value, helpers] of [
    ['literal', '', '"日本語"', []],
    ['local', 'let word = "本文" ', 'word', []],
    ['alias', 'let text: Text = "ok" let word = text ', '((word))', []],
    ['call', '', 'label(123)', [label]],
    ['group', '', '(("あ" + "い"))', []],
    ['pipeline', '', '(7 |> label())', [label]],
    ['pipeline-sum', '', '(1 |> label()) + (2 |> label())', [label]],
  ]) {
    const bad = '§' + value + '§';
    add('then-' + origin, setup + 'return if true { ' + bad + ' } else { 3 }', 'E2S28', helpers);
    add('else-' + origin, setup + 'let x = if true { 3 } else { ' + bad + ' } return x', 'E2S28', helpers, true);
    add('first-' + origin, setup + 'return match false { false => { ' + bad + ' }, true => { 3 }, }',
      'E2S30', helpers);
    add('second-' + origin, setup + 'let mut x = 0 x = match false { false => { 3 }, true => { ' +
      bad + ' }, } return x', 'E2S30', helpers, true);
  }

  add('match-in-if', 'return if false { match true { true => { §"err"§ }, false => { 1 }, } } else { 2 }', 'E2S30');
  add('if-in-match', 'return match false { true => { if false { 1 } else { §"値"§ } }, false => { 2 }, }', 'E2S28');
  add('else-if', 'return if true { 1 } else if false { 2 } else { §label(7)§ }', 'E2S28', [label], true);
  add('guard', 'return match true { true if 1 == 2 => { §"skip"§ }, true => { 1 }, false => { 2 }, }', 'E2S30');
  add('both-arms', 'return match false { true => { §"first"§ }, false => { "second" }, }', 'E2S30');
  add('print-if', 'print(if true { 2 } else { §to_text(1)§ }) return 0', 'E2S28');
  add('print-match', 'print(match false { false => { §"bad"§ }, _ => { 1 }, }) return 0', 'E2S30');
  add('unused-zero', 'let later = fn() => §"未使用"§ return 7', 'E2S15');
  add('inner-lambda', 'let outer = (x) => apply(x, (y) => §to_text(y)§) return outer(6)', 'E2S15', [apply]);

  for (const [site, body, helpers] of [
    ['bound', 'let f = (n: Int) => @ return f(7)', []],
    ['unused', 'let f = fn(n: Int) => @ return 7', []],
    ['argument', 'return apply(7, n => @)', [apply]],
    ['argument-typed', 'return apply(7, (n: Int) => @)', [apply]],
    ['trailing', 'return apply(7) fn(n: Int) => @', [apply]],
    ['pipe-trailing', 'return 7 |> apply() fn(n: Int) => @', [apply]],
  ]) {
    add(site + '-literal', body.replace('@', '§"文字"§'), 'E2S15', helpers);
    add(site + '-call', body.replace('@', '§((label(n)))§'), 'E2S15', [...helpers, label], true);
    add(site + '-length', body.replace('@', 'len(label(n)) + 6'), 7, [...helpers, label]);
  }

  add('if-length', 'let word = "1234567" return if true { len(word) } else { 0 }', 7);
  add('if-pipeline', 'return if false { 0 } else { ("abc" |> size()) }', 3, [size], true);
  add('if-product', 'return if true { ("abc" |> size()) * 2 } else { 1 }', 6, [size], true);
  add('branch-leading-sign', 'return if 1.0 < 1.5 { -("abc" |> size()) } else { 0 }', -3, [size]);
  add('arm-product', 'return match false { true => { 0 }, _ => { ("abc" |> size()) * 2 }, }', 6, [size]);
  add('nested-product', 'return if true { match false { true => { 1 }, _ => { ("abc" |> size()) + 3 }, } } else { 0 }',
    6, [size]);
  add('lambda-product', 'let f = (n: Int) => ((("abc" |> size()) * n)) return f(2)', 6, [size]);
  add('inline-product', 'return apply(2, (n: Int) => ("abc" |> size()) * n)', 6, [apply, size]);
  add('lambda-concat', 'let f = (n: Int) => §(n |> label()) + (2 |> label())§ return f(1)',
    'E2S15', [label]);
  add('arm-length', 'let x = match false { true => { 0 }, false => { len(label(123)) }, } return x', 3, [label]);
  add('nested-length', 'return if true { match true { true => { len("ok") }, _ => { 1 }, } } else { 0 }', 2);
  add('nested-lambda', 'let f = (n: Int) => apply(n, (m) => len(to_text(m))) return f(1234)', 4, [apply]);
  // Syntax, existing branch diagnostics and errors in other statements
  // retain their original location, even when a later lambda returns Text.
  function keep(name, line, code, reason, helpers = [], suffix = '') {
    const template = [...helpers, 'fn sample() -> Int { ' + line + ' }',
      'fn main() -> Int { print(sample()) return 0 }'].join('\n') + '\n';
    const parts = template.split('§');
    if (parts.length !== 2) throw new Error(name);
    const start = Buffer.byteLength(parts[0]);
    const message = 'error[' + code + ']: ' + reason + ' at byte ' + start + suffix + '\n';
    samples.push({name, source: parts.join(''), expected: {code, message, earlier: true}});
  }
  keep('earlier-if', 'let x = if true { 3 } §let f = n => to_text(n) return x',
    'E2S27', 'value-position if requires `else`');
  keep('earlier-match', 'let y = §match true { true => { 1 }, } let f = n => to_text(n) return y',
    'E2S25', 'non-exhaustive Bool match; missing pattern `false`');
  keep('earlier-plus', 'let x = 1 §+ "bad" let f = n => to_text(n) return x',
    'E2S155', 'operator `+` requires Text + Text or matching numeric operands');
  keep('earlier-arg', 'let x = if true { 3 } §return apply(x, n => to_text(n))',
    'E2S27', 'value-position if requires `else`', [apply]);
  keep('earlier-other-lambda', 'let f = n => to_text(n) let g = n => "abc" §+ n return 0',
    'E2S155', 'operator `+` requires Text + Text or matching numeric operands');
  keep('inline-fn-text', 'return §apply(7, fn(n: Int) => to_text(n))',
    'E2S12', 'invalid return expression', [apply]);
  keep('no-case', 'return §match true { true => { "skip" }, }',
    'E2S25', 'non-exhaustive Bool match; missing pattern `false`');
  keep('already-covered', 'return match false { true => { "x" }, §true => { 1 }, false => { 2 }, }',
    'E2S26', 'duplicate `true` pattern is unreachable');
  keep('bad-cond', 'return if §1 { "a" } else { 2 }',
    'E2S23', 'if condition must be Bool or an Int comparison');
  keep('missing-arm-value', 'return match true { true => { "z" }, _ => { §}, }',
    'E2S30', 'value-position match arm must produce Int');
  keep('bad-print', 'return if true { "abc" } else { §print(2) }',
    'E2S28', 'value-position if branch must produce Int, not Void');
  keep('if-bool', 'return if true { §true } else { 0 }',
    'E2S28', 'value-position if branch must produce Int');
  keep('arm-bool', 'return match true { true => { §false }, _ => { 1 }, }',
    'E2S30', 'value-position match arm must produce Int');
  keep('bad-lambda', 'let f = (n: Int) => "a" §+ n return f(1)',
    'E2S155', 'operator `+` requires Text + Text or matching numeric operands');
  keep('if-mix', 'return if true { "bad" } else { §missing() }',
    'E2S16', 'unknown Core function `missing`');
  keep('arm-mix', 'return match true { true => { "bad" }, false => { §missing() }, }',
    'E2S16', 'unknown Core function `missing`');
  keep('bad-arm', 'return match true { true => { "ok" §+ 1 }, _ => { 0 }, }',
    'E2S155', 'operator `+` requires Text + Text or matching numeric operands');
  keep('bad-op', 'return if true { "bad" §+ 1 } else { 0 }',
    'E2S155', 'operator `+` requires Text + Text or matching numeric operands');
  keep('if-label-arity', 'return if true { §label(1,2) } else { 0 }',
    'E2S17', 'Core function `label` expects 1 arguments, got 2', [label]);
  keep('if-label-bool', 'return if true { label(§true) } else { 0 }',
    'E2S12', 'invalid Int expression', [label]);

  // #1971. An assignment to an Int local refuses a value that leaves Int
  // before any C is written, whether or not the statement is reached.
  for (const [name, setup, value, helpers] of [
    ['literal', '', '"b"', []],
    ['local', 'let word = "w" ', 'word', []],
    ['call', '', 'label(1)', [label]],
    ['concat', '', '"c" + "d"', []],
    ['list', '', '[3]', []],
    ['chars', '', 'chars("ab")', []],
    ['bytes', '', 'stage2_bytes_empty()', []],
  ]) {
    add('assign-' + name, 'let mut x = 0 ' + setup + 'x = §' + value + '§ return x',
      'E2S15', helpers, false, undefined, 'assignment type mismatch');
  }
  for (const [name, body] of [
    ['unreached', 'let mut x = 0 if false { x = §"b"§ } return x'],
    ['loop', 'let mut x = 0 while x < 1 { x = §"b"§ } return x'],
    ['compared', 'let mut x = 0 x = §1 < 2§ return x'],
    ['bool-literal', 'let mut x = 0 x = §true§ return x'],
    ['to-bool', 'let mut f = false f = §1 + 2§ return 0'],
    ['to-list', 'let mut xs = [1] xs = §"b"§ return 0'],
  ]) {
    add('assign-' + name, body, 'E2S15', [], false, undefined, 'assignment type mismatch');
  }
  // The type is asked about only after the value lowers, so a form that is
  // not supported keeps its own diagnostic.
  keep('assign-member-call', 'let mut x = 0 x = "abc".§len() return x',
    'E2S32', 'member `len` cannot be read from a string literal; only a field of a bound record local is read');
  keep('assign-grouped-index', 'let xs = [4] let mut x = 0 x = (xs)§[0] return x',
    'E2S32', 'an index cannot follow a parenthesised expression; only a bound list or a `List[Int]` record field is indexed');
  // The values that stay legal: a narrowed optional, and Int results whose
  // operands are not Int.
  add('assign-narrowed', 'return bump(1)', 2,
    ['fn bump(x: Int?) -> Int { let mut seen = 0 if x != null { seen = x + 1 } return seen }']);
  add('assign-from-text', 'let mut x = 0 x = len("ab") return x', 2);
  add('assign-from-list', 'let xs = [4] let mut x = 0 x = xs[0] return x', 4);

  add('assign-decimal', 'let mut x = 0 x = §1.5§ return x', 'E2S15', [], false, 'Decimal');

  // #1963. An Int destination cannot accept a fractional value, even if
  // its value happens to be integral or the branch will not be selected.
  for (const [type, literal, expr] of [
    ['Decimal', '1.75', '1.75 * 2.0 + 1.0'],
    ['Float', '1.75f64', '1.75f64 * 2f64 + 1f64'],
  ]) {
    function wrong(site, body, code = 'E2S15', helpers = []) {
      add(type.toLowerCase() + '-' + site, body, code, helpers, false, type);
    }
    const bad = '§' + expr + '§';
    const alias = 'let price = ' + literal + ' let copy = price ';
    wrong('return', 'return ' + bad);
    wrong('implicit', '§(' + expr + ')§');
    wrong('update', 'let mut x = 1 x = ' + bad + ' return x');
    // E2S101 already points at the first token of the annotated initializer.
    wrong('annotated', 'let x: Int = §' + literal + '§' + expr.slice(literal.length) + ' return x', 'E2S101');
    wrong('then', 'return if true { ' + bad + ' } else { 0 }', 'E2S28');
    wrong('arm', 'return match true { true => { ' + bad + ' }, false => { 0 }, }', 'E2S30');
    wrong('signed', 'return §-((' + literal + '))§');
    wrong('alias', alias + 'return §copy§');
    wrong('alias-update', alias + 'let mut x = 0 x = §copy§ return x');
    wrong('else', alias + 'let x = if true { 1 } else { §copy§ } return x', 'E2S28');
    wrong('wildcard', alias + 'return match false { false => { 2 }, _ => { §((copy))§ }, }', 'E2S30');
    wrong('lambda', 'let f = (n: Int) => ' + bad + ' return f(7)');
    wrong('capture', alias + 'let f = n => §copy§ return 7');
    wrong('inline', 'return apply(7, n => §-((' + literal + '))§)', 'E2S15', [apply]);
    wrong('trailing', 'return 7 |> apply() fn(n: Int) => ' + bad, 'E2S15', [apply]);
  }
  add('decimal-from-int', 'return apply(7, n => §Decimal.from_int(n)§)', 'E2S15', [apply], false, 'Decimal');
  keep('numeric-name', 'return if true { 1.0 } else { §missing() }',
    'E2S16', 'unknown Core function `missing`');
  keep('numeric-arity', 'return §identity(1.0, 2)',
    'E2S17', 'Core function `identity` expects 1 arguments, got 2', [identity]);
  keep('numeric-operator', 'let f = n => 1f64 §+ 2 return f(1)',
    'E2S100', 'operator `+` mixes Float and Int', [], '; no conversion between them exists');
  keep('numeric-purity', 'return 0', 'E2S176', '`pure fn compute` reaches `print` directly',
    ['pure §fn compute() -> Int { print(1) return 1.5 }']);

  add('above-max', 'return §9223372036854775808§', 'E2S12');
  add('below-min', 'print(-§9_223_372_036_854_775_809§) return 0', 'E2S12');
  add('huge', 'let x = 1 + §10000000000000000000000000000000000§ return x', 'E2S12');
  add('minimum', 'return -9_223_372_036_854_775_808', -9223372036854775808n);
  add('min-remainder', 'return -9223372036854775808 % -1', 0);
  add('leading-zeroes', 'return 0008 + 010 + 0_0', 18);
  // The ordered Int path must leave other numeric operations to their own
  // emitters. In particular, grouping must not truncate intermediate values.
  for (const [kind, expr, output] of [
    ['decimal', '1.75 * 2.0 + 1.0', '45e-1'],
    ['float', '1.75f64 * 2f64 + 1f64', '4.5'],
  ]) {
    samples.push({
      name: 'order-' + kind,
      source: 'fn main() -> Int { let n = ' + expr + ' print(n) print((' + expr + ')) return 0 }\n',
      expected: {output: output + '\n' + output + '\n'},
    });
  }
  return samples.concat(orderedResults(), nestedOperands());
}

const division = 'error[R010]: operator `//` failed: division by zero\n';

// #1960. Output records order and multiplicity. print suppresses output on
// failure, so each call also creates a file on entry, before it can return.
function orderedResults() {
  const helpers = [
    'fn mark(n: Int) -> Int { write_text(to_text(n), "hit") print(n) return n }',
    'fn trap() -> Int { write_text("trap", "hit") return 1 // 0 }',
    'fn pair(a: Int, b: Int) -> Int { write_text("pair", "hit") print(7) return a * 10 + b }',
  ];
  const overflow = 'error[R010]: integer overflow in operator `+`\n';
  const samples = [];
  function add(name, expr, output, markers, stderr = '') {
    const files = Object.fromEntries(markers.map(marker => [marker, 'hit']));
    for (const [site, body] of [
      ['return', 'return ' + expr],
      ['let', 'let x: Int = ' + expr + ' return x'],
      ['assign', 'let mut x = 0 x = ' + expr + ' return x'],
      ['print', 'print(' + expr + ') return 0'],
      // The implicit result syntax admits groups, including an initial unary minus.
      ['final', '(' + expr + ')'],
      ['if', 'return if true { ' + expr + ' } else { mark(9) }'],
      ['match', 'return match true { true => { ' + expr + ' }, false => { mark(9) }, }'],
    ]) {
      const lines = site === 'print' ? ['fn main() -> Int { ' + body + ' }'] :
        ['fn sample() -> Int { ' + body + ' }', 'fn main() -> Int { print(sample()) return 0 }'];
      samples.push({
        name: 'order-' + site + '-' + name,
        source: [...helpers, ...lines].join('\n') + '\n',
        expected: {output, files, stderr, status: stderr ? 1 : 0},
      });
    }
  }
  add('precedence', 'mark(3) * 10 + mark(2)', '3\n2\n32\n', ['3', '2']);
  add('arguments', 'pair(-mark(3), mark(2))', '3\n2\n7\n-28\n', ['3', '2', 'pair']);
  add('divide', 'mark(3) // 0 + mark(2)', '3\n', ['3'], division);
  add('first', 'pair(trap(), mark(2))', '', ['trap'], division);
  add('second', 'pair(mark(3), trap())', '3\n', ['3', 'trap'], division);
  add('nested', 'pair(mark(3), -(mark(2) // 0)) + mark(4)', '3\n2\n', ['3', '2'], division);
  add('overflow', '-(9223372036854775807 + mark(1)) + mark(2)', '1\n', ['1'], overflow);
  // Both operands fail with distinct operators. Only the left diagnostic survives.
  const high = '9223372036854775807 + 1';
  const low = '-9223372036854775808 - 1';
  add('high-first', 'pair(' + high + ', ' + low + ')', '', [], overflow);
  add('low-first', 'pair(' + low + ', ' + high + ')', '', [], overflow.replace('+', '-'));
  add('negate-min', '-(-9223372036854775808) + mark(2)', '', [],
    'error[R010]: integer overflow in unary operator `-`\n');
  return samples;
}

// #1981. Keep the combined reproducer and check each failure independently.
function nestedOperands() {
  const mark = 'fn mark(x: Int) -> Int { print(x) return x }';
  const opt = 'type Opt[T] = | None | Some(value: T)';
  const row = 'type Row = { a: Int, b: Int }';
  const samples = [{
    name: 'order-nested-combined',
    source: `type Row = { a: Int }
${opt}

${mark}

fn main() -> Int {
    let row: Row = Row(a: mark(1) + mark(2))
    print(row.a)
    let opt: Opt[Int] = Some(mark(3) + mark(4))
    let xs: List[Int] = [mark(5) + mark(6)]
    print(xs[mark(8) // mark(9)])
    print(len(text_slice("abcdef", mark(1), mark(3))))
    return 0
}
`,
    expected: {output: '1\n2\n3\n3\n4\n5\n6\n8\n9\n11\n1\n3\n2\n'},
  }, {
    name: 'order-nested-siblings',
    source: `${row}
${mark}
fn word(x: Int) -> Text { print(x) return to_text(x) }
fn main() -> Int {
    print(find(word(1), word(2)) + len(word(3) + word(4)))
    write_text(word(5), word(6))
    let row: Row = Row(b: mark(7), a: mark(8) - mark(9))
    let xs = [mark(10), mark(11) * mark(12)]
    print(row.a + xs[1])
    return 0
}
`,
    expected: {output: '1\n2\n3\n4\n1\n5\n6\n7\n8\n9\n10\n11\n12\n131\n', files: {5: '6'}},
  }];

  // A temporary belongs to its function. Its assignment stays inside
  // the branch, loop iteration or lifted lambda that evaluates the value.
  samples.push({
    name: 'order-nested-control',
    source: [mark, 'fn main() -> Int {',
      '    if false && (len(text_slice("abcd", mark(2), mark(3))) > 0) { print(4) }',
      '    let add = n => mark(n) + mark(3)',
      '    let mut i = 1',
      '    while i < 3 {',
      '        let xs = [add(i), mark(i + 5)]',
      '        print(xs[0])',
      '        i = i + 1',
      '    }',
      '    return 0',
      '}',
    ].join('\n') + '\n',
    expected: {output: '1\n3\n6\n4\n2\n3\n7\n5\n'},
  });

  samples.push({
    name: 'order-nested-methods',
    source: [mark, 'fn main() -> Int {',
      '    print(mark(1).and(mark(2)))',
      '    print(mark(3).wrapping_add(mark(4), mark(5)))',
      '    let data = stage2_bytes_empty()',
      '    stage2_bytes_assign_zeroed(data, mark(1))',
      '    stage2_bytes_byte_set(data, mark(0), mark(65))',
      '    print(stage2_bytes_byte_at(data, 0))',
      '    return 0',
      '}',
    ].join('\n') + '\n',
    expected: {output: '1\n2\n0\n3\n4\n5\n7\n1\n0\n65\n65\n'},
  });

  // Operators at one precedence level form a flat chain. The apparent
  // declaration in the string literal must survive as ordinary data.
  samples.push({
    name: 'order-nested-chain',
    source: [mark, 'fn main() -> Int {',
      '    let xs = [mark(8) - mark(2) + mark(1) * mark(3) * mark(4) // mark(2)]',
      '    print(xs[0])',
      '    print("\\n@slot int64_t x;\\n")',
      '    return 0',
      '}',
    ].join('\n') + '\n',
    expected: {output: '8\n2\n1\n3\n4\n2\n12\n\n@slot int64_t x;\n\n'},
  });

  // Literal paths make an unexpected call observable even after print stops.
  // Check the following sibling and the enclosing call as well as the RHS.
  const failed = 'mark(1) // 0 + later()';
  const later = 'fn later() -> Int { write_text("later", "hit") return 0 }';
  const sibling = 'fn sibling() -> Int { write_text("sibling", "hit") return 1 }';
  const pair = 'fn pair(a: Int, b: Int) -> Int { write_text("pair", "hit") return a + b }';
  const words = [
    'fn bad() -> Text { return to_text(mark(1) // 0) }',
    'fn tail() -> Text { write_text("tail", "hit") return "end" }',
  ];
  for (const [site, body, helpers] of [
    ['field', 'let r: Row = Row(b: ' + failed + ', a: sibling()) print(r.a)', [row, later, sibling]],
    ['payload', 'let x: Opt[Int] = Some(' + failed + ')', [opt, later]],
    ['element', 'let xs: List[Int] = [' + failed + ', sibling()] print(xs[0])', [later, sibling]],
    ['subscript', 'let xs = [42] print(xs[' + failed + '])', [later]],
    ['builtin', 'print(len(text_slice("abc", ' + failed + ', sibling())))', [later, sibling]],
    ['call', 'let xs = [pair(' + failed + ', sibling())] print(xs[0])', [later, sibling, pair]],
    ['unary-call', 'let xs = [once(mark(1) // 0)] print(xs[0])', [
      'fn once(n: Int) -> Int { write_text("once", "hit") return n }',
    ]],
    ['plain-call', 'let xs = [pair(mark(1) // 0, sibling())] print(xs[0])', [sibling, pair]],
    ['wrapped-call', 'print(unpack(Some(mark(1) // 0)))', [
      opt, 'fn unpack(x: Opt[Int]) -> Int { write_text("unpack", "hit") return 0 }',
    ]],
    ['bit', 'print((mark(1) // 0).xor(later()))', [later]],
    ['byte', [
      'let data = stage2_bytes_empty()',
      'stage2_bytes_append(data, 42)',
      'stage2_bytes_byte_set(data, mark(1) // 0, later())',
      '',
    ].join('\n'), [later]],
    ['receiver', 'print(chars(bad())[later()])', [words[0], later]],
    ['replace', 'print(replace("a", bad(), tail()))', words],
    ['concat', 'print(len(bad() + tail()))', words],
    ['find', 'print(find(bad(), tail()))', words],
    ['write', 'write_text("called", to_text(mark(1) // 0))', []],
  ]) {
    const lines = [mark, ...helpers, 'fn main() -> Int { ' + body + ' return 0 }'];
    samples.push({
      name: 'order-nested-fail-' + site,
      source: lines.join('\n') + '\n',
      expected: {output: '1\n', status: 1, stderr: division, files: {}},
    });
  }
  return samples;
}
