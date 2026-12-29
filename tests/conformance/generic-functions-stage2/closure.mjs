// #1271. Feed these programs through the independent typed frontend.
// Expected results, instance budgets and source spans come from the fixtures.
export function closureCases({ accepted, refused, variant, oracle }) {
    const choose = `fn choose[A, B](a: A, b: B) -> A {
    let result: A = a
    return result
}`;
    const chain = [
        `fn top[X, Y](first: X, last: Y) -> Y {
    let x: Y = relay[X, Y](first, last)
    return choose[Y, X](x, first)
}`,
        `fn relay[A, B](left: A, right: B) -> B {
    return choose[B, A](right, left)
}`,
        choose,
        `fn unused[T](arg: T) -> Int { return choose[Int, T](17, arg) }`,
    ];
    const calls = [
        'print(top[Bool, Text](true, "word"))',
        'print(top[Text, Bool]("word", false))',
        'print(relay[Bool, Text](false, "again"))',
        'print(choose[Text, Bool]("shared", false))',
    ];
    function program(decls, statements) {
        return [...decls, "fn main() {\n    " + statements.join("\n    ") + "\n}"].join("\n\n") + "\n";
    }
    accepted(variant("paths", program(chain, calls)), "word\nfalse\nagain\nshared\n");
    accepted(variant("paths-reverse", program([...chain].reverse(), [...calls].reverse())),
        "shared\nagain\nfalse\nword\n");
    // A parameter and its type can have the same spelling. An unused
    // function can name a fully concrete instance without making it live.
    const inner = `fn inner[U](U: U) -> U { return U }`;
    const outer = `fn outer[T](T: T) -> T {
    let v: T = inner[T](inner[T](T))
    return v
}`;
    const helpers = [outer, inner,
        "fn gf_5_inner_Int(x: Int) -> Int { return 7 }",
        "fn unused[T](x: T) -> Bool { return inner[Bool](false) }"];
    accepted(variant("nested-values", program(helpers, ["print(outer[Int](23))", "print(gf_5_inner_Int(0))"])),
        "23\n7\n");

    // Type errors, including in unused declarations, keep the original
    // caller's parameter and local annotation spans.
    for (const [name, statement] of [
        ["bad-nested-argument", "return inner[Int](arg)"],
        ["bad-nested-local", "let n: Int = inner[T](arg); return arg"],
        ["bad-nested-result", "return inner[Int](7)"],
        ["bad-nested-type", "return inner[Missing](arg)"],
        ["bad-carrier", "return inner[Bytes](arg)"],
    ]) {
        const file = variant(name, program([inner, `fn bad[T](arg: T) -> T { ${statement} }`], ["print(1)"]));
        refused(file, oracle(file, true));
    }

    function limit(name, source, expression, reason) {
        const file = variant(name, source);
        oracle(file); // Frontend typing precedes the production budget.
        const start = source.indexOf(expression);
        if (start < 0) throw new Error(name + ": missing limit witness");
        refused(file, "error[E2S84]: " + reason + " at bytes " + start + ".." +
            (start + expression.length) + "\n");
    }
    const cycle = variant("mixed-cycle", program([
        "fn caller[T](value: T) -> Int { return plain(2) }",
        "fn plain(x: Int) -> Int { return caller[Int](x) }",
    ], ["print(1)"]));
    refused(cycle, oracle(cycle, true));

    // This counts expression nesting, separate from specialization paths.
    for (const depth of [64, 65]) {
        const expression = "id[Int](".repeat(depth) + "17" + ")".repeat(depth);
        const file = variant("expression-" + depth, program(
            ["fn id[T](x: T) -> T { return x }"], ["print(" + expression + ")"]));
        if (depth === 64) accepted(file, "17\n");
        else refused(file, oracle(file, true));
    }

    // Eight distinct tuples are legal. Repetition does not consume a
    // slot. The ninth comes from a body reached by a different declaration.
    const scalars = [["Int", "41", "41"], ["Bool", "true", "true"], ["Text", '"a"', "a"]];
    const pairs = scalars.flatMap(([a, x, result]) => scalars.map(([b, y]) =>
        [`print(choose[${a}, ${b}](${x}, ${y}))`, result]));
    const eight = pairs.slice(0, 8);
    eight.push(eight[0]);
    const direct = eight.map(([call]) => call);
    const expected = eight.map(([, result]) => result + "\n").join("");
    accepted(variant("eight-tuples", program([choose], direct)), expected);
    const edge = "choose[T, T](v, v)";
    const wrap = `fn wrap[T](v: T) -> T { return ${edge} }`;
    limit("nine-tuples", program([choose, wrap], [...direct, 'print(wrap[Text]("z"))']),
        edge, "generic instantiation count exceeds 8 for `choose`");

    // Visit the last instance directly as well. Memoizing the first path
    // must not hide the same declaration at depth nine on the other path.
    function steps(count) {
        return Array.from({ length: count }, (_, i) =>
            `fn hop${i}[T](x: T) -> T { return ${i + 1 === count ? "x" : "hop" + (i + 1) + "[T](x)"} }`);
    }
    accepted(variant("eight-deep", program(steps(8), ["print(hop7[Int](9))", "print(hop0[Int](42))"])), "9\n42\n");
    for (const reverse of [false, true]) {
        const roots = ["print(hop8[Int](9))", "print(hop0[Int](42))"];
        limit("nine-deep" + (reverse ? "-reverse" : ""), program(steps(9), reverse ? roots.reverse() : roots),
            "hop8[T](x)", "generic instantiation depth exceeds 8");
    }
}
