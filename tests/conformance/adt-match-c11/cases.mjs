// #1287. Each output is the complete observation of one successful program.
// The rejection marker denotes a byte position, even after a UTF-8 prefix.
const tag = "type Tag = | A | B";
const opt = "type Opt[T] = | None | Some(value: T)";

function accept(name, source, output, options = {}) {
    return { name, source, output, ...options };
}

function reject(name, marked, code, reason) {
    const [prefix, token, suffix] = marked.split("§");
    const start = Buffer.byteLength(prefix);
    const where = suffix === undefined ? "byte " + start : "bytes " + start + ".." + (start + Buffer.byteLength(token));
    const message = "error[" + code + "]: " + reason + " at " + where + "\n";
    return { name, source: marked.replaceAll("§", ""), error: { code, message } };
}

// Preserve the exact eleven probes that measured the boundary at #1286.
function controls() {
    function item(value, { declarations = tag, args = "v: Tag", type = "Int",
        main = "let a: Tag = A print(item(a)) return 0" } = {}) {
        return declarations + "\nfn item(" + args + ") -> " + type + " { " + value +
            " }\nfn main() -> Int { " + main + " }\n";
    }
    return [
        accept("flat", item("return match v { A => { 7 }, B => { 0 }, }"), "7\n"),
        accept("nested", item("return match v { A => { match w { A => { 0 }, B => { 7 }, } }, B => { 0 }, }", {
            args: "v: Tag, w: Tag", main: "let a: Tag = A let b: Tag = B print(item(a, b)) return 0",
        }), "7\n"),
        accept("bool", item("return match v { A => { true }, B => { false }, }", {
            type: "Bool", main: "let a: Tag = A if item(a) { print(7) } return 0",
        }), "7\n"),
        accept("text", item('return match v { A => { "seven" }, B => { "zero" }, }', { type: "Text" }), "seven\n"),
        accept("list", item("let xs: List[Int] = match v { A => { [7] }, B => { [0] }, } return xs[0]"), "7\n"),
        accept("record", item("let pair: Pair = match v { A => { Pair(number: 7) }, " +
            "B => { Pair(number: 0) }, } return pair.number", {
            declarations: tag + "\ntype Pair = { number: Int }",
        }), "7\n"),
        accept("argument", item('return length(match v { A => { "1234567" }, B => { "" }, })', {
            declarations: tag + "\nfn length(read s: Text) -> Int { return len(s) }",
        }), "7\n"),
        accept("early", item("return match v { A => { return 7 }, B => { 0 }, }"), "7\n"),
        accept("grouped", item("return match v { (A | B) => { 7 }, }"), "7\n"),
        accept("take", item('return match take v { Some(x) => { x }, None => { "" }, }', {
            declarations: opt, args: "take v: Opt[Text]", type: "Text",
            main: 'let a: Opt[Text] = Some("seven") print(item(a)) return 0',
        }), "seven\n"),
        reject("mixed", item('return match v { A => { 7 }, B => { §"zero" }, }'),
            "E2S30", "match result types differ"),
    ];
}

// A case number denotes None, Some(Zero), or Some(One(n)).
// This reference walks actual inputs, without consulting a pattern tree or
// the emitted C. A failed guard is observed once per arm. For One(0), both
// alternatives of the first arm match but its guard prints 111 just once.
const inputs = [null, "Zero", 0, 3, 5, -8];

function trace() {
    const log = [];
    for (const [index, value] of inputs.entries()) {
        log.push(1000 + index);
        let answer;
        if (typeof value === "number") {
            log.push(111);
            if (value === 0 || value === 3) {
                answer = 31;
            } else {
                log.push(value);
                answer = value > 0 ? 40 + value : 50 - value;
            }
        } else {
            log.push(222);
            answer = value === null ? 61 : 62;
        }
        log.push(500 + answer, answer);
    }
    return log.join("\n") + "\n";
}

function ordered(statement, reverse) {
    const inner = reverse ? "type Inner = | One(number: Int) | Zero" : "type Inner = | Zero | One(number: Int)";
    const types = reverse ? [opt, inner] : [inner, opt];
    // The checked scrutinee is a binding. Put the observable producer
    // right before its match, leaving direct call scrutinees unchanged.
    const producer = `fn produce(code: Int) -> Opt[Inner] {
    print(1000 + code)
    if code == 0 { return None }
    if code == 1 { let z: Inner = Zero return Some(z) }
    if code == 2 { let a: Inner = One(0) return Some(a) }
    if code == 3 { let b: Inner = One(3) return Some(b) }
    if code == 4 { let c: Inner = One(5) return Some(c) }
    let d: Inner = One(-8)
    return Some(d)
}`;
    const mark = "fn mark(n: Int) -> Int { print(n) return n }";
    const body = "fn body(n: Int) -> Int { print(500 + n) return n }";
    const effect = expr => (statement ? "answer = " : "") + "body(" + expr + ")";
    const match = `match v {
        Some(One(0)) | Some(One(_)) if mark(111) == 0 => { ${effect("99")} },
        Some(One((3 | 0))) => { ${effect("31")} },
        Some(One(x)) if mark(x) > 0 => { ${effect("40 + x")} },
        Some(One(x)) => { ${effect("50 - x")} },
        (None | Some(Zero)) if mark(222) > 300 => { ${effect("98")} },
        Some(Zero) => { ${effect("62")} },
        _ => { ${effect("61")} },
    }`;
    const inspect = `fn inspect(x: Int) -> Int {
    ${statement ? "let mut answer = 0\n    " : ""}let v: Opt[Inner] = produce(x)
    ${statement ? match + "\n    return answer" : "return " + match}
}`;
    const calls = inputs.map((_, i) => "    print(inspect(" + i + "))");
    const main = ["fn main() -> Int {", ...calls, "    return 0", "}"].join("\n");
    const functions = [producer, mark, body, inspect, main];
    if (reverse) functions.reverse();
    const name = "ordered-" + (statement ? "statement" : "value") + (reverse ? "-reversed" : "");
    return accept(name, [...types, ...functions, ""].join("\n"), trace(), { dispatch: "ordered" });
}

// Only the exhaustive, unguarded statement with nullary constructors
// requires a switch. Case and declaration order intentionally differ.
function dispatch() {
    const color = "type Color = | Blue | Red | Green";
    const run = `fn main() -> Int {
    print(test(Red))
    print(test(Green))
    print(test(Blue))
    return 0
}`;
    function test(name, shape, arms) {
        const source = `${color}
fn test(v: Color) -> Int {
    let mut result = 0
    match v { ${arms} }
    return result
}
${run}
`;
        return accept(name, source, "10\n20\n30\n", { dispatch: shape });
    }
    return [
        test("dense", "switch", "Green => { result = 20 }, Red => { result = 10 }, Blue => { result = 30 },"),
        test("guarded-flat", "ordered", "Blue if false => { result = 90 }, Green => { result = 20 }, " +
            "Red => { result = 10 }, Blue => { result = 30 },"),
        test("wildcard", "ordered", "Green => { result = 20 }, Red => { result = 10 }, _ => { result = 30 },"),
    ];
}

function results() {
    return [
        accept("rematch-binding", `${opt}
fn inspect(v: Opt[Int]) -> Int {
    return match v {
        Some(0) => { 8 },
        rest => { match rest { Some(n) => { n }, None => { 9 }, } },
    }
}
fn main() -> Int {
    print(inspect(Some(0)))
    print(inspect(Some(3)))
    print(inspect(None))
    return 0
}
`, "8\n3\n9\n"),
        accept("argument-exit", `${tag}
fn inspect(read s: Text) -> Int { print(s) return len(s) }
fn item(v: Tag) -> Int {
    return inspect(match v { A => { return 91 }, B => { "live" }, })
}
fn main() -> Int { print(item(A)) print(item(B)) return 0 }
`, "91\nlive\n4\n"),
        accept("reuse-joined-result", `${tag}
${opt}
fn item(v: Tag) -> Int {
    let saved: Opt[Int] = match v { A => { Some(19) }, B => { None }, }
    let first = match saved { None => { 22 }, Some(x) => { x }, }
    return match saved { Some(x) => { first + x }, None => { first }, }
}
fn main() -> Int { print(item(A)) print(item(B)) return 0 }
`, "38\n22\n"),
        accept("assign-text", `${tag}
fn item(v: Tag, read word: Text) -> Text {
    let mut current: Text = word + "old"
    print(current)
    current = match v { B => { word + "right" }, A => { word + "left" }, }
    return current
}
fn main() -> Int { print(item(A, "a")) print(item(B, "b")) return 0 }
`, "aold\naleft\nbold\nbright\n", { stress: true }),
        accept("read-argument", `${tag}
fn length(read word: Text) -> Int { return len(word) }
fn item(v: Tag, read yes: Text, read no: Text) -> Int {
    return length(match v { A => { yes }, B => { no }, })
}
fn main() -> Int {
    let a = "one" + "!"
    let b = "no" + "?"
    print(item(A, a, b))
    print(item(B, a, b))
    print(a)
    print(b)
    return 0
}
`, "4\n3\none!\nno?\n", { stress: true }),
    ];
}

function ownership() {
    return [
        // The first guard can read a payload even when it will ultimately
        // be taken by the second arm. A derived result leaves a drop due.
        accept("rollback-take", `${opt}
fn inspect(read word: Text) -> Int { print(word) return len(word) }
fn item(take v: Opt[Text]) -> Text {
    return match take v {
        Some(x) if inspect(x) > 3 => { x + "!" },
        Some(x) => { x },
        None => { "none" },
    }
}
fn main() -> Int {
    let a: Opt[Text] = Some("ab" + "cd")
    let b: Opt[Text] = Some("x" + "y")
    print(item(a))
    print(item(b))
    print(item(None))
    return 0
}
`, "abcd\nabcd!\nxy\nxy\nnone\n", { stress: true }),
        accept("nested-take", `${opt}
type Wrap = | Done | More(inner: Opt[Text])
fn inspect(read x: Opt[Text]) -> Int {
    return match x { Some(y) => { len(y) }, None => { 0 }, }
}
fn item(take v: Wrap) -> Text {
    return match take v {
        More(x) => { match take x {
            Some(y) if inspect(x) > 3 => { y },
            Some(y) => { y + "!" },
            None => { "empty" },
        } },
        Done => { "done" },
    }
}
fn main() -> Int {
    let a: Opt[Text] = Some("ab" + "cd")
    let b: Opt[Text] = Some("x" + "y")
    let c: Opt[Text] = None
    print(item(More(a)))
    print(item(More(b)))
    print(item(More(c)))
    print(item(Done))
    return 0
}
`, "abcd\nxy!\nempty\ndone\n", { stress: true }),
        accept("read-then-take", `${opt}
type Row = { word: Text, number: Int }
fn inspect(read v: Opt[Row]) -> Int {
    return match v { Some(row) => { len(row.word) }, None => { 0 }, }
}
fn finish(take v: Opt[Row]) -> Int {
    return match take v { Some(row) => { row.number }, None => { 1 }, }
}
fn main() -> Int {
    let row: Row = Row(word: "abc" + "def", number: 7)
    let v: Opt[Row] = Some(row)
    print(inspect(v))
    print(inspect(v))
    print(finish(v))
    print(inspect(None))
    print(finish(None))
    return 0
}
`, "6\n6\n7\n0\n1\n", { stress: true }),
        accept("early-drop", `${opt}
fn item(take v: Opt[Text]) -> Int {
    return match take v {
        Some(x) if len(x) > 2 => { return len(x) },
        _ => { 91 },
    }
}
fn main() -> Int {
    let a: Opt[Text] = Some("ab" + "cd")
    let b: Opt[Text] = Some("a" + "b")
    print(item(a))
    print(item(b))
    print(item(None))
    return 0
}
`, "4\n91\n91\n", { stress: true }),
        accept("statement-drop", `${opt}
fn consume(take word: Text) -> Int { print(word) return len(word) }
fn item(take v: Opt[Text]) -> Int {
    match take v {
        Some(x) if len(x) > 3 => { return consume(x) },
        Some(y) => { print(y) },
        None => { return 0 },
    }
    return 1
}
fn main() -> Int {
    let a: Opt[Text] = Some("abc" + "def")
    let b: Opt[Text] = Some("a" + "b")
    print(item(a))
    print(item(b))
    print(item(None))
    return 0
}
`, "abcdef\n6\nab\n1\n0\n", { stress: true }),
    ];
}

function refusals() {
    const unit = (...lines) => ["# 照合", opt, ...lines, "fn main() -> Int { return 0 }", ""].join("\n");
    const whole = "a take must transfer the whole match payload";
    const source = unit(`fn item(take v: Opt[Text]) -> Int {
    let first = match take v { Some(x) => { len(x) }, None => { 0 }, }
    return match take v { Some(y) => { len(y) }, None => { first }, }
}`);
    const span = offset => offset + ".." + (offset + "take v".length);
    const bytes = Buffer.from(source);
    const first = span(bytes.indexOf("take v", bytes.indexOf("match")));
    const second = span(bytes.lastIndexOf("take v"));
    const message = "error[E2S123]: `v` was already moved by `take` at bytes " + second +
        "; first moved by `take` at bytes " + first + "\n";
    return [
        { name: "double-take", source, error: { code: "E2S123", message } },
        reject("guard-only", unit(
            "fn item(v: Opt[Opt[Int]]) -> Int { return §match v { None => { 0 }, Some(None) => { 1 }, " +
            "Some(Some(x)) if x > 0 => { x }, }§ }"),
            "E2S25", "non-exhaustive match on `Opt[Opt[Int]]`; missing pattern `Some(Some(_))`"),
        reject("redundant-choice", unit(
            "fn item(v: Opt[Int]) -> Int { return match v { Some(0) | §Some(0)§ => { 1 }, _ => { 2 }, } }"),
            "E2S26", "unreachable match alternative"),
        reject("roles", unit(
            "fn item(v: Opt[Int]) -> Int { return match v { §Some(x) | Some(y) => { x }, None => { 0 }, } }"),
            "E2S234", "alternatives must bind the same name, type, field path and mode"),
        reject("borrowed-result", unit(
            'fn item(read v: Opt[Text]) -> Text { return match v { Some(x) => { §x }, None => { "" }, } }'),
            "E2S122", "cannot transfer a borrowed match payload"),
        reject("guard-move", unit("fn length(take word: Text) -> Int { return len(word) }",
            "fn item(take v: Opt[Text]) -> Int { return match take v { " +
            "Some(x) if length(§x) > 0 => { 1 }, _ => { 0 }, } }"),
            "E2S122", "a match guard can only borrow the pending payload"),
        reject("partial-field", unit("type Row = { word: Text, number: Int }",
            'fn item(take v: Opt[Row]) -> Text { return match take v { Some(x) => { §x.word }, None => { "" }, } }'),
            "E2S122", whole),
        reject("nested-partial", unit(
            "fn item(take v: Opt[Opt[Text]]) -> Int { return match take v { " +
            "Some(Some(§x)) => { len(x) }, _ => { 0 }, } }"),
            "E2S122", whole),
    ];
}

// #1287. The absence of a generic ADT declaration must not select the flat
// enum carrier for these patterns. Construct each branch, including by name.
function concreteLayouts() {
    return [
        accept("concrete-layers", `type Shell = | Wrap(item: Middle) | Empty
type Middle = | Full(item: Inner) | Missing
type Inner = | Left | Right
fn classify(value: Shell) -> Int {
    return match value {
        Wrap(Full(Left)) => 10,
        Wrap(Full(Right)) => 20,
        Wrap(Missing) => 30,
        Empty => 40,
    }
}
fn main() -> Int {
    let a: Shell = Wrap(Full(Left))
    let inner: Inner = Right
    let middle: Middle = Full(inner)
    let b: Shell = Wrap(middle)
    let empty: Shell = Empty
    print(classify(a))
    print(classify(b))
    print(classify(Wrap(Missing)))
    print(classify(empty))
    return 0
}
`, "10\n20\n30\n40\n"),
        accept("concrete-record", `type Box[T] = { n: T }
type Inner = | Full(item: Box[Int]) | Missing
type Shell = | Wrap(item: Inner) | Empty
fn classify(value: Shell) -> Int {
    return match value {
        Wrap(Full(box)) => box.n,
        Wrap(Missing) | Empty => 0,
    }
}
fn main() -> Int {
    let box: Box[Int] = Box[Int](n: 13)
    let inner: Inner = Full(box)
    let value: Shell = Wrap(inner)
    print(classify(value))
    return 0
}
`, "13\n"),
    ];
}

// Flat payloads outside the legacy Core representation must fail before C emission.
function flatPayloadRefusals() {
    return [
        // #2001, #2006. Text and Bool are the exceptions: a flat pattern runs
        // them as a nested one does.
        accept("flat-supported-bool", `type Shell = | Wrap(item: Bool) | Empty
fn item(x: Shell) -> Bool {
    return match x { (Wrap(v)) => v, Empty => false, }
}
fn main() -> Int { if item(Wrap(true)) { print(1) } else { print(0) } if item(Empty) { print(1) } else { print(0) } return 0 }
`, "1\n0\n"),
        accept("flat-supported-text", `type Shell = | Wrap(item: Text) | Empty
fn item(x: Shell) -> Int {
    return match x { (Wrap(v)) => len(v), Empty => 0, }
}
fn main() -> Int { print(item(Wrap("abc"))) print(item(Empty)) return 0 }
`, "3\n0\n"),
        reject("flat-unsupported-generic-record", `type Box[T] = { n: T }
type Outer = | Wrap(item: Box[Int]) | Empty
fn item(x: Outer) -> Int {
    return match x { §(Wrap(v)) => v.n, Empty => 0, }
}
fn main() {}
`, "E2S32", "unsupported constructor payload"),
    ];
}

export function cases() {
    return [
        ...flatPayloadRefusals(),
        ...concreteLayouts(),
        ...controls(),
        ...dispatch(),
        ordered(false, false), ordered(false, true),
        ordered(true, false), ordered(true, true),
        ...results(),
        ...ownership(),
        ...refusals(),
    ];
}
