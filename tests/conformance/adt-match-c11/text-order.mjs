// The match in the right operand may leave item before its caller runs.
// Markers also distinguish source order from declaration order in labels.
export function cases() {
    const first = "to_text(mark(4))";
    const last = "to_text(mark(3))";
    const middle = 'to_text(match v { A => { mark(1) }, B => { return "out" }, })';
    const chain = first + " + " + middle;
    const pair = "fn pair(read left a: Text, read right b: Text) -> Text { return a + b }";
    const wrap = 'fn wrap(read s: Text) -> Text { return s + "!" }';
    function program(name, body, output, helper = "") {
        const source = [
            "type Tag = | A | B",
            "fn mark(x: Int) -> Int { print(x) return x }",
            helper,
            "fn item(v: Tag) -> Text { " + body + " }",
            "fn main() -> Int { print(item(A)) print(item(B)) return 0 }",
        ].filter(Boolean).join("\n") + "\n";
        return { name, source, output: output.join("\n") + "\n" };
    }
    function failure(name, expression, stdout, stderr) {
        const { source } = program(name, "return " + expression + " + " + middle, []);
        return { name, source, runtime: { status: 1, stdout, stderr } };
    }
    const regular = [4, 1, 41, 4, "out"];
    return [
        program("text-order-return", "return " + chain, regular),
        program("text-order-let", "let s = (" + chain + ") return s", regular),
        program("text-order-if", 'return if true { ' + chain + ' } else { "other" }', regular),
        program("text-order-arm", 'return match v { A => { ' + chain + ' }, B => { "other" }, }',
            [4, 1, 41, "other"]),
        program("text-order-three", "return " + chain + " + " + last, [4, 1, 3, 413, 4, "out"]),
        program("text-order-group", "return " + first + " + (" + last + " + " + middle + ")",
            [4, 3, 1, 431, 4, 3, "out"]),
        program("text-order-argument", "return wrap((" + chain + "))", [4, 1, "41!", 4, "out"], wrap),
        program("text-order-labels", "return pair(right: " + chain + ", left: " + last + ")",
            [4, 1, 3, 341, 4, "out"], pair),
        program("text-order-numeric", 'return to_text(len(' + chain + ') + len("x"))', [4, 1, 3, 4, "out"]),
        failure("text-order-left-failure", "to_text(mark(4) // 0)", "4\n",
            "error[R010]: operator `//` failed: division by zero\n"),
        failure("text-order-intermediate-failure", '"' + "a".repeat(160) + '" + "' + "b".repeat(96) + '"', "",
            "error[R021]: bounded Text concatenation exceeds 255 bytes\n"),
    ];
}
