// Use distinct effects to distinguish source order, skipped continuations
// and repeated condition evaluation. The selected B arm exits the function.
export function cases() {
    const value = "match v { A => { mark(1) }, B => { return mark(9) }, }";
    const call = "mix((" + value + "), mark(3))";
    function program(name, body, output) {
        const source = `type Tag = | A | B
fn mark(x: Int) -> Int { print(x) return x }
fn mix(x: Int, y: Int) -> Int { return x * 10 + y }
fn item(v: Tag) -> Int { ${body} }
fn main() -> Int { print(item(A)) print(item(B)) return 0 }
`;
        return { name, source, output: output.join("\n") + "\n" };
    }
    // Both matches may finish. The first can also return before the
    // second starts, or the second can exit after the first has committed.
    const two = `type Tag = | A | B
fn mark(x: Int) -> Int { print(x) return x }
fn mix(x: Int, y: Int) -> Int { return x * 10 + y }
fn item(v: Tag, w: Tag) -> Int {
    return mix(match v { A => { mark(1) }, B => { return 8 }, }, mark(3)) +
           mix(match w { A => { mark(2) }, B => { return 9 }, }, mark(5))
}
fn main() -> Int {
    print(item(A, A))
    print(item(A, B))
    print(item(B, A))
    return 0
}
`;
    // The action parameter begins with Int and occupies a function pointer slot.
    const callable = `type Tag = | A | B
fn apply(value: Int, action: Int -> Int) -> Int { return action(value) }
fn mark(n: Int) -> Int { print(n) return n }
fn item(v: Tag) -> Int {
    return match v {
        A => { apply(mark(1), n => n + mark(2)) },
        B => { apply(1, (n: Int) => n + 6) },
    }
}
fn main() -> Int { print(item(A)) print(item(B)) return 0 }
`;
    const owners = `type Opt[T] = | None | Some(value: T)
fn mark(x: Int) -> Int { print(x) return x }
fn mix(take x: Text, take y: Text) -> Int { return len(x) * 10 + len(y) }
fn item(take a: Opt[Text], take b: Opt[Text]) -> Int {
    return mix(
        match take a { Some(x) => { x }, None => { return mark(8) }, },
        match take b { Some(y) => { y }, None => { return mark(9) }, })
}
fn main() -> Int {
    let u: Opt[Text] = Some("abc")
    let v: Opt[Text] = Some("de")
    print(item(u, v))
    let w: Opt[Text] = Some("four")
    let x: Opt[Text] = None
    print(item(w, x))
    let y: Opt[Text] = None
    let z: Opt[Text] = Some("seven")
    print(item(y, z))
    return 0
}
`;
    const armFailure = program("order-arm-failure",
        "return match v { A => { mark(3) // 0 + mark(2) }, B => { 1 }, }", []);
    const div = program("order-left-failure", "return mark(2) // mark(0) + " + call, []);
    // A match accepted as a statement cannot stand in for a scalar
    // operand. Reject the source before writing a partial C expression.
    function reject(name, body, code = "E2S12") {
        const { source } = program(name, body, []);
        const guard = code === "E2S29";
        const reason = guard ? "match guard must be Bool or an Int comparison" : "invalid Int expression";
        return denial(name, source, code, reason, source.indexOf(guard ? "mark(match" : "match"));
    }
    const operand = "match v { (A) => { 1 }, B => { 2 }, }";
    // A comment, a name, a string and a different function's match
    // must not change the grammar or the diagnostic of this expression.
    const condition = "fn main() -> Int { if if keep(1) > 0 { keep(2) } else { keep(4) } > 0 { return 3 } return 4 }\n";
    const keep = "fn keep(n: Int) -> Int { return n }\n";
    const callIf = keep + "fn main() -> Int { return keep(if true { 1 } else { 3 }) }\n";
    function denial(name, source, code, message, at) {
        return { name, source, error: { code, message: "error[" + code + "]: " + message + " at byte " + at + "\n" } };
    }
    const ifReason = "if condition must be Bool or an Int comparison";
    const returnReason = "invalid return expression";
    return [
        denial("order-comment", keep + condition + "# mismatch\n", "E2S23", ifReason, 58),
        denial("order-name", (keep + condition).replaceAll("keep", "mismatch"), "E2S23", ifReason, 62),
        denial("order-string", callIf + 'fn other() -> Text { return "match" }\n', "E2S12", returnReason, 62),
        denial("order-other-body", "type T = | A | B\n" + callIf +
            "fn other(v: T) -> Int { return match v { A => { 1 }, B => { 2 }, } }\n", "E2S12", returnReason, 79),
        reject("order-guard", "return match v { A if mark(match v { A => { 1 }, B => { 2 }, }" +
            ") == 1 => { 3 }, _ => { 4 }, }", "E2S29"),
        reject("order-bool-operand", "return mark(match true { true => { 1 }, false => { 3 }, })"),
        reject("order-right-operand", "return 1 + " + operand),
        reject("order-list-operand", "let xs = [" + operand + "] return xs[0]"),
        reject("order-compare-operand", "if (" + operand + ") > 0 { return 7 } return 2"),
        { name: "order-two-sites", source: two, output: "1\n3\n2\n5\n38\n1\n3\n9\n8\n" },
        { name: "order-callable", source: callable, output: "1\n2\n3\n7\n" },
        { name: "order-two-takes", source: owners, output: "32\n9\n9\n8\n8\n" },
        program("order-flat-arm", "return match v { A => { mark(3) * 10 + mark(2) }, B => { 7 }, }",
            [3, 2, 32, 7]),
        program("order-grouped-arm", "return match v { (A) => { mix(mark(3), mark(2)) }, B => { 7 }, }",
            [3, 2, 32, 7]),
        program("order-guarded-arm", "return match v { A if true => { mark(3) + mark(2) * mark(4) }, _ => { 7 }, }",
            [3, 2, 4, 11, 7]),
        { name: armFailure.name, source: armFailure.source, runtime: {
            status: 1, stdout: "3\n", stderr: "error[R010]: operator `//` failed: division by zero\n",
        } },
        program("order-prefix", "return mark(2) + " + call, [2, 1, 3, 15, 2, 9, 9]),
        program("order-precedence", "let k = mark(2) * " + call + " + mark(4) return k",
            [2, 1, 3, 4, 30, 2, 9, 9]),
        program("order-compare", "if mark(2) < " + call + " { return 5 } return 3",
            [2, 1, 3, 5, 2, 9, 9]),
        program("order-short-and", "if false && " + call + " == 1 { return 5 } return 3", [3, 3]),
        program("order-short-or", "if true || " + call + " == 1 { return 5 } return 3", [5, 5]),
        program("order-while", "let mut k = 0 while k < mark(" + value + ") { k = k + 1 } return k",
            [1, 1, 1, 1, 1, 9, 9]),
        program("order-else-if", "return if false { mark(6) } else if true { " + value + " } else { mark(7) }",
            [1, 1, 9, 9]),
        program("order-else", "let k = if mark(7) < 0 { " + value + " } else { mark(6) } return k",
            [7, 6, 6, 7, 6, 6]),
        { name: div.name, source: div.source, runtime: {
            status: 1, stdout: "2\n0\n", stderr: "error[R010]: operator `//` failed: division by zero\n",
        } },
    ];
}
