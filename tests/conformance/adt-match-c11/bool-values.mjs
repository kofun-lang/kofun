// A runs with n = 1, B with n = 0. The markers 1 and 2 can only come
// from executing the selected arm. The caller prints 10/11 and 20/21
// for the two Bool results, including a return from inside an operand.
export function cases() {
    const value = "match v { A => { mark(1) }, B => { mark(2) }, }";
    const exit = "match v { A => { mark(1) }, B => { return true }, }";
    const yes = "yes(" + value + ")";
    const early = "yes(" + exit + ")";
    function program(name, body, output) {
        const source = `type Tag = | A | B
fn mark(x: Int) -> Int { print(x) return x }
fn yes(x: Int) -> Bool { return x > 0 }
fn item(v: Tag, n: Int) -> Bool { ${body} }
fn main() -> Int {
    let a: Tag = A
    let b: Tag = B
    if item(a, 1) { print(10) } else { print(11) }
    if item(b, 0) { print(20) } else { print(21) }
    return 0
}
`;
        return { name, source, output: output.join("\n") + "\n" };
    }
    const taken = "yes(match take v { Some(x) => { len(x) }, None => { 0 }, })";
    function use(name, expression, result) {
        const source = `type Opt[T] = | None | Some(value: T)
fn yes(n: Int) -> Bool { return n > 0 }
fn item(take v: Opt[Text]) -> Bool { ${expression} }
fn main() -> Int {
    let w: Opt[Text] = Some("abc")
    if item(w) { print(1) } else { print(0) }
    return 0
}
`;
        if (typeof result === "number") return { name, source, output: result + "\n" };
        const at = source.indexOf(result);
        const message = "error[E2S122]: match payload ownership differs across continuing branches at byte " + at + "\n";
        return { name, source, error: { code: "E2S122", message } };
    }
    return [
        use("bool-skip-take", "return true || " + taken, "||"),
        use("bool-skip-let", "let b: Bool = false && " + taken + " return b", "&&"),
        use("bool-skip-assign", "let mut b: Bool = true b = false || (" + taken + ") return b", "||"),
        use("bool-take-first", "return " + taken + " && false", 0),
        use("bool-read-later", "return false || " + taken.replace("take v", "v"), 1),
        program("bool-left-group", "return (false && " + yes + ") || true", [10, 20]),
        program("bool-left-compare", "let b: Bool = (n > 0 && " + yes + ") || n == 0 return b", [1, 10, 20]),
        program("bool-left-inferred", "let b = (n == 0 || " + early + ") && false return b", [1, 11, 21]),
        program("bool-comparison-call", "return mark(" + value + ") > 1", [1, 1, 11, 2, 2, 20]),
        program("bool-comparison-group", "return (n + mark(" + value + ")) > 1", [1, 1, 10, 2, 2, 20]),
        program("bool-return-and", "return false && " + yes, [11, 21]),
        program("bool-return-or", "return true || " + yes, [10, 20]),
        program("bool-let-and", "let b: Bool = n > 0 && " + yes + " return b", [1, 10, 21]),
        program("bool-assign-or", "let mut b: Bool = false b = n > 0 || " + yes + " return b", [10, 2, 20]),
        program("bool-return-group", "return n > 0 && (false || " + yes + ")", [1, 10, 21]),
        program("bool-return-pair", "return n > 0 && " + yes + " || n == 0 && " + yes, [1, 10, 2, 20]),
        program("bool-return-compare", "return mark(4) > mark(" + value + ")", [4, 1, 1, 10, 4, 2, 2, 20]),
        program("bool-call-argument", "return yes(mark((if n > 0 || " + yes + " { 8 } else { 9 })))",
            [8, 10, 2, 8, 20]),
        program("bool-if-assign", "let mut b = false b = if n > 0 { true || " + yes +
            " } else { false } return b", [10, 21]),
        program("bool-if-skip-exit", "return if true { (n > 0 && " + early + ") } else { true }", [1, 10, 21]),
        program("bool-match-skip-exit", "return match v { A => { false }, B => { false && " + early +
            " }, }", [11, 21]),
        program("bool-if-live-exit", "return if n == 0 && " + early + " { false } else { false }", [11, 20]),
    ];
}
