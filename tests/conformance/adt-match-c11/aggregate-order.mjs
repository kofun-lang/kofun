// A match in a field or element can return from item. Earlier effects
// must happen once, in source order, and later effects only on the A path.
export function cases() {
    const value = "match v { A => { mark(1) }, B => { return 9 }, }";
    function program(name, body, output) {
        const source = `type Tag = | A | B
type Pair = { x: Int, y: Int }
fn mark(x: Int) -> Int { print(x) return x }
fn one(x: Int) -> Int { return x }
fn item(v: Tag) -> Int { ${body} }
fn main() -> Int { print(item(A)) print(item(B)) return 0 }
`;
        return { name, source, output: output.join("\n") + "\n" };
    }
    const pair = (fields) => "let p: Pair = Pair(" + fields + ") return p.x * 10 + p.y";
    const failed = "mark(4) // mark(0), ";
    function failure(name, body) {
        const { source } = program(name, body, []);
        return { name, source, runtime: {
            status: 1, stdout: "4\n0\n", stderr: "error[R010]: operator `//` failed: division by zero\n",
        } };
    }
    function recordList(name, elements, output, annotation = "") {
        const body = "let xs" + annotation + " = [" + elements + "] return len(xs)";
        const test = program(name, body, output);
        const make = "fn pair(n: Int) -> Pair { let r: Pair = Pair(x: n, y: n) return r }\n";
        test.source = test.source.replace("fn item", make + "fn item");
        return test;
    }
    const elements = "pair(mark(4)), pair(" + value + "), pair(mark(7))";
    const single = program("order-list-statement", "let xs = [" + value + "] return xs[0]", []);
    return [
        program("order-record-field", pair("x: mark(4), y: " + value), [4, 1, 41, 4, 9]),
        program("order-record-labels", pair("y: mark(4), x: mark(7) + one(" + value + ")"),
            [4, 7, 1, 84, 4, 7, 9]),
        program("order-list-element", "let xs = [mark(4), " + value + "] return xs[0] + xs[1]",
            [4, 1, 5, 4, 9]),
        program("order-list-call", "let xs: List[Int] = [mark(4), one(" + value +
            "), mark(2)] return xs[0] + xs[1] + xs[2]", [4, 1, 2, 7, 4, 9]),
        program("order-single-list-expression", "let xs = [mark(4) + one(" + value + ")] return xs[0]",
            [4, 1, 5, 4, 9]),
        program("order-list-index", "let xs = [1, 2, 3, 4, 5, 6] return xs[mark(4) + one(" + value + ")]",
            [4, 1, 6, 4, 9]),
        recordList("inferred-record-list", "pair(4), pair(1)", [2, 2]),
        recordList("order-inferred-record-list", elements, [4, 1, 7, 3, 4, 9]),
        recordList("order-typed-record-list", elements, [4, 1, 7, 3, 4, 9], ": List[Pair]"),
        failure("order-field-failure", pair("x: " + failed + "y: " + value)),
        failure("order-list-failure", "let xs = [" + failed + value + "] return xs[0] + xs[1]"),
        { name: single.name, source: single.source, error: { code: "E2S12" } },
    ];
}
