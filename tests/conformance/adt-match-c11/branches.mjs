// Independent #1287 controls. A missing output requires an ordinary type
// refusal before publishing C. E2S235 would be a compiler inconsistency.
const integers = "match v { A => { 3 }, B => { 7 }, }";
const words = 'match v { A => { "abc" }, B => { "seven" }, }';
const flags = "match v { A => { true }, B => { false }, }";
const one = "fn one(x: Int) -> Int { return x }";
const yes = "fn yes(x: Int) -> Bool { return x > 0 }";
const length = "fn length(read word: Text) -> Int { return len(word) }";

function sample(name, body, output, result = "Int", helpers = "") {
    const source = [
        "type Tag = | A | B",
        helpers,
        "fn item(v: Tag, n: Int) -> " + result + " { " + body + " }",
        "fn main() -> Int { print(item(A, 1)) print(item(B, 0)) return 0 }",
    ].filter(Boolean).join("\n") + "\n";
    return output === undefined ? { name, source, error: { code: name === "if-infer-as-int" ? "E2S15" : "E2S30" } }
        : { name, source, output };
}

// A return uses the function's result, while the continuing edge supplies
// the argument. Also cover a match nested in a helper and in a later slot.
function callCases() {
    function call(name, mode, body, output, code) {
        const source = `type Tag = | A | B
fn drain(${mode} s: Text) -> Int { return len(s) }
fn wrap(read s: Text) -> Text { return s + "!" }
fn combine(${mode} s: Text, n: Int) -> Int { return len(s) + n }
fn item(v: Tag, n: Int, take x: Text) -> Int { ${body} }
fn main() -> Int { print(item(A, 1, "four")) print(item(B, 0, "five!")) return 0 }
`;
        return code ? { name, source, error: { code } } : { name, source, output };
    }
    const first = "if n > 0 { return " + integers + " } else { x }";
    const last = "if n > 0 { x } else { return " + integers + " }";
    const wrapped = "if n > 0 { x } else { wrap(match v { A => { x }, B => { x }, }) }";
    const sibling = "combine((if n > 0 { x } else { x }), " + integers + ")";
    const reuse = expr => "let k = " + expr + " return k + len(x)";
    return [
        call("if-first-exit", "take", "return drain(" + first + ")", "3\n5\n"),
        call("if-last-exit", "take", "return drain(" + last + ")", "4\n7\n"),
        call("if-first-read", "read", reuse("drain(" + first + ")"), "3\n10\n"),
        call("if-last-reuse", "take", reuse("drain(" + last + ")"), undefined, "E2S123"),
        call("if-next-argument", "take", "return combine(" + last + ", len(x))", undefined, "E2S123"),
        call("if-wrapped-read", "read", reuse("drain(" + wrapped + ")"), "8\n11\n"),
        call("if-wrapped-reuse", "take", reuse("drain(" + wrapped + ")"), undefined, "E2S123"),
        call("if-wrapped-type", "take", "return drain(" + wrapped.replace("{ x }", "{ 42 }") + ")",
            undefined, "E2S30"),
        call("if-sibling-read", "read", reuse(sibling), "11\n17\n"),
        call("if-sibling-reuse", "take", reuse(sibling), undefined, "E2S123"),
        call("if-sibling-type", "take", "return " + sibling.replace("{ x }", "{ 3 }"), undefined, "E2S30"),
    ];
}

export function cases() {
    const text = 'if n > 0 { ' + words + ' } else { "out" }';
    const bool = "if n > 0 { " + flags + " } else { true }";
    const integer = "if n > 0 { " + integers + " } else { 9 }";
    const bad = 'if n > 0 { ' + integers + ' } else { "wrong" }';
    return [
        ...callCases(),
        sample("if-int-let", "let x = " + integer + " return x", "3\n9\n"),
        sample("if-int-update", "let mut x = 0 x = " + integer + " return x", "3\n9\n"),
        sample("if-text-annotated", "let x: Text = " + text + " return x", "abc\nout\n", "Text"),
        sample("if-text-inferred", "let x = " + text + " return x", "abc\nout\n", "Text"),
        sample("if-text-print", "let x = " + text + " print(x) return 0", "abc\n0\nout\n0\n"),
        sample("if-bool-annotated", "let x: Bool = " + bool + " if x { return 1 } return 0", "1\n1\n"),
        sample("if-bool-inferred", "let x = " + bool + " if x { return 1 } return 0", "1\n1\n"),
        sample("if-text-assign", 'let mut x: Text = "old" x = ' + text + ' return x', "abc\nout\n", "Text"),
        sample("if-call-group", "return one((if (yes(n)) { (" + integers + ") } else { 9 }))",
            "3\n9\n", "Int", yes + "\n" + one),
        sample("if-outer-exit", "return length(if n > 0 { " + words + " } else { return 9 })",
            "3\n9\n", "Int", length),
        sample("if-outer-wrong-exit", 'return length(if n > 0 { ' + words + ' } else { return "bad" })',
            undefined, "Int", length),
        sample("if-text-int-right", "return " + bad),
        sample("if-text-int-left", 'return if n > 0 { "bad" } else { ' + integers + ' }'),
        sample("if-text-int-annotated", "let x: Int = " + bad + " return x"),
        sample("if-text-int-assign", "let mut x = 0 x = " + bad + " return x"),
        sample("if-text-null", "return length(if n > 0 { " + words + " } else { 0 })", undefined, "Int", length),
        sample("if-bool-int", "return if n > 0 { " + integers + " } else { n == 0 }"),
        sample("if-bool-call-int", "return if n > 0 { " + integers + " } else { yes(n) }", undefined, "Int", yes),
        sample("if-infer-as-int", "let x = " + text + " return x"),
    ];
}
