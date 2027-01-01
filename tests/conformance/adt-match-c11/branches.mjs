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

// #1994. A flat statement at the end of a block owes the same returns
// as the grouped pattern. Keep a following statement legal as well.
function flatReturns() {
    const dense = "match v { A => { return 3 }, B => { return 7 }, }";
    const bool = "match n > 0 { true => { return 3 }, false => { return 7 } }";
    const guard = "match v { A if n > 0 => { print(3) }, A => { return 4 }, B => { return 7 } }";
    const partial = "match n > 0 { true => { if n > 1 { return 3 } }, false => { return 7 } }";
    const both = "3\n7\n";
    const refuse = (name, body, code) => ({ ...sample(name, body), error: { code } });
    function missing(name, body, pattern, at, result = "Int") {
        const item = sample(name, body, undefined, result);
        item.error.code = "E2S19";
        item.error.message = "error[E2S19]: match arm `" + pattern +
            "` may complete without returning " + result + " at byte " + at;
        return item;
    }
    return [
        sample("flat-enum", dense, both),
        sample("flat-grouped", dense.replace("A =>", "(A) =>"), both),
        sample("flat-wildcard", dense.replace("B =>", "_ =>"), both),
        sample("flat-only-arm", "match v { _ => { return n } }", "1\n0\n"),
        sample("flat-trailing", dense + " return 9", both),
        sample("flat-bool", bool, both),
        sample("flat-bool-local", "let good: Bool = n > 0\n" + bool.replace("n > 0", "good"), both),
        sample("flat-bool-inferred", "let good = n > 0\n" + bool.replace("n > 0", "good"), both),
        sample("flat-bool-expression", "let good = n > 0\n" + bool.replace("n > 0", "(good)"), both),
        sample("flat-text", dense.replace("3", '"yes"').replace("7", '"no"'), "yes\nno\n", "Text"),
        missing("flat-text-missing", 'match v { A => { return "yes" }, B => { print(0) } }', "B", 86, "Text"),
        sample("flat-bool-trailing", bool + " return 9", both),
        sample("flat-bool-result", dense.replace("3", "true").replace("7", "false"), "1\n0\n", "Bool"),
        sample("flat-guard", guard.replace("print(3)", "return 3"), both),
        sample("flat-guard-retry", guard.replace("n > 0", "n > 1").replace("print(3)", "return 3"), "4\n7\n"),
        sample("flat-bool-guard", "match n > 0 { _ if n > 0 => { return 3 }, _ => { return 7 } }", both),
        {
            name: "flat-payload",
            source: "type Tag = | A | B(value: Int)\n" +
                "fn item(v: Tag) -> Int { match v { A => { return 3 }, B(n) => { return n }, } }\n" +
                "fn main() -> Int { print(item(A)) print(item(B(7))) return 0 }\n",
            output: both,
        },
        sample("flat-guard-continues", guard + " return 9", "3\n9\n7\n"),
        sample("flat-arm-if", dense.replace("return 3",
            "if n > 0 { return 3 } else { return 5 }"), both),
        sample("flat-arm-chain", bool.replace("return 7",
            "if n > 1 { return 4 } else if n < 0 { return 5 } else { return 7 }"), both),
        refuse("flat-arm-gap", dense.replace("return 3",
            "if n > 1 { return 3 } else if n > 0 { print(4) } else { return 5 }"), "E2S19"),
        {
            name: "flat-guard-list",
            source: "type Tag = | A | B\n" +
                "fn item(v: Tag, n: Int) -> List[Int] { let xs = [3, 7] " +
                "match v { A if 10 // n > 1 => { return xs }, _ => { return xs } } }\n" +
                "fn main() -> Int { let xs = item(A, 1) print(len(xs)) return 0 }\n",
            output: "2\n",
        },
        {
            name: "flat-guard-error",
            source: "type Tag = | A | B\n" +
                "fn item(v: Tag, n: Int) -> Int? { let x: Int? = 3 " +
                "let data = stage2_bytes_empty()\n    stage2_bytes_append(data, 7)\n    " +
                "match v { A if 10 // n > 1 => { return x }, _ => { return x } } }\n" +
                "fn main() -> Int { let x: Int? = item(A, 0) print(x ?? 0) return 0 }\n",
            runtime: { status: 1, stdout: "", stderr: "error[R010]: operator `//` failed: division by zero\n" },
        },
        sample("flat-nested", dense.replace("return 3", bool), both),
        sample("flat-bool-continues", partial + " return 9", "9\n7\n"),
        missing("flat-guard-fallthrough", guard, "A", 62),
        missing("flat-bool-fallthrough", partial, "true", 66),
        missing("flat-both-fallthrough", "match v { B => {}, A => {} }", "B", 62),
        refuse("flat-missing-before-fallthrough", "match v { A => {} }", "E2S25"),
        refuse("flat-missing", "match v { A => { return 3 } }", "E2S25"),
        refuse("flat-guard-missing", dense.replace("B =>", "B if n == 0 =>"), "E2S25"),
        refuse("flat-bool-missing", bool.replace("true =>", "true if n > 0 =>"), "E2S25"),
    ];
}

export function cases() {
    const text = 'if n > 0 { ' + words + ' } else { "out" }';
    const bool = "if n > 0 { " + flags + " } else { true }";
    const integer = "if n > 0 { " + integers + " } else { 9 }";
    const bad = 'if n > 0 { ' + integers + ' } else { "wrong" }';
    return [
        ...flatReturns(),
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
