// Source counterparts of the unary matrices in adt-usefulness-v2/fixtures.
import assert from "node:assert/strict";

const inner = "type Inner = | Left | Right";
const outer = "type Outer = | Wrap(item: Inner) | Empty";
const nested = ["Outer", inner, outer];
const deep = [
    "Level1",
    "type Level1 = | W1(item: Level2) | E1",
    "type Level2 = | W2(item: Level3) | E2",
    "type Level3 = | A3 | B3",
];
const generic = [
    "Opt[Choice[Int]]",
    "type Choice[A] = | One(value: A) | Zero",
    "type Opt[T] = | Some(item: T) | None",
];

// Each successful family gives its expected arm numbers in this input order.
const inputs = {
    Outer: ["Wrap(Left)", "Wrap(Right)", "Empty"],
    Level1: ["W1(W2(A3))", "W1(W2(B3))", "W1(E2)", "E1"],
    "Opt[Choice[Int]]": ["None", "Some(One(1000))", "Some(Zero)", "Some(One(1001))"],
};

// Mark the range while assembling the source. Explicit § pairs delimit just
// the unreachable alternative, even when the same spelling occurred earlier.
function sample(name, [type, ...types], patterns, options = {}) {
    const { witness, arm, results, alias, expression } = options;
    const rows = patterns.map((pattern, i) =>
        pattern + " => " + (expression ? i : `{ return ${i} }`));
    let outcome;
    if (witness) {
        outcome = { code: "E2S25", witness };
    } else if (arm !== undefined) {
        rows[arm] = `§${rows[arm]}§`;
        outcome = { code: "E2S26", part: "arm" };
    } else if (patterns.some(pattern => pattern.includes("§"))) {
        outcome = { code: "E2S26", part: "alternative" };
    }

    const subject = alias ? "alias" : "value";
    const match = `match ${subject} {
        ${rows.join(",\n        ")},
    }`;
    const lines = [...types, `fn classify(value: ${type}) -> Int {`];
    if (alias) lines.push("    let alias = (value)");
    const statement = witness ? `§${match}§` : match;
    lines.push(expression ? `    return ${statement}` : `    ${statement}`, "}", "fn main() {}", "");
    const parts = lines.join("\n").split("§");
    if (!outcome) {
        assert.equal(parts.length, 1, name);
        assert.equal(results?.length, inputs[type].length, name);
        const checks = inputs[type].map((value, i) => [`classify(${value})`, results[i]]);
        return { name, type, source: parts[0], checks };
    }
    assert.equal(parts.length, 3, name);
    const start = Buffer.byteLength(parts[0]);
    const end = start + Buffer.byteLength(parts[1]);
    return { name, type, source: parts.join(""), ...outcome, start, end };
}

export function families() {
    return [
        sample("nested-exhaustive", nested, ["Wrap(Left)", "Wrap(Right)", "Empty"], { results: [0, 1, 2] }),
        sample("nested-missing", nested, ["Wrap(Left)", "Empty"], { witness: "Wrap(Right)" }),
        // Parentheses route this through the general pattern checker. A
        // payload never visited by the search stays closed in the witness.
        sample("nested-outer-missing", nested, ["(Empty)"], { witness: "Wrap(_)" }),
        // Only Wrap occurs without a guard. Name the missing outer case
        // before specializing the earlier Wrap to its missing Right.
        sample("outer-before-payload", nested, ["Wrap(Left)"], { witness: "Empty" }),
        sample("guarded-outer-before-payload", nested, ["Empty if true", "Wrap(Left)"],
            { witness: "Empty" }),
        sample("nested-redundant-nested", nested,
            ["Wrap(Left)", "Wrap(Left)", "Wrap(Right)", "Empty"], { arm: 1 }),
        sample("nested-redundant-whole", nested, ["Wrap(_)", "Wrap(Left)", "Empty"], { arm: 1 }),
        sample("reordered-arms", nested, ["Wrap(Left)", "Wrap(_)", "Empty"], { results: [0, 1, 2] }),
        sample("reordered-declarations", ["Outer", outer, inner],
            ["Empty", "Wrap(Left)", "Wrap(Right)"], { results: [1, 2, 0] }),
        sample("renamed", ["Renamed", inner, "type Renamed = | Boxed(item: Inner) | Empty"],
            ["Boxed(Left)", "Empty"], { witness: "Boxed(Right)" }),

        // Source order assigns constructor ordinals. Both Alpha and Zulu are
        // absent. Alphabetical order would give the same answer both times.
        sample("ordinal-zulu", ["Outer", "# 順序", "type Inner = | Zulu | Alpha | Beta", outer],
            ["Wrap( Beta )", "Empty"], { witness: "Wrap(Zulu)" }),
        sample("ordinal-alpha", ["Outer", "# 順序", "type Inner = | Alpha | Zulu | Beta", outer],
            ["Wrap( Beta )", "Empty"], { witness: "Wrap(Alpha)" }),

        sample("depth-three-exhaustive", deep,
            ["W1(W2(A3))", "W1(W2(B3))", "W1(E2)", "E1"], { expression: true, results: [0, 1, 2, 3] }),
        sample("depth-three-missing", deep, ["W1(W2(A3))", "W1(E2)", "E1"],
            { witness: "W1(W2(B3))" }),
        sample("depth-three-redundant", deep, ["W1(W2(_))", "W1(W2(A3))", "W1(E2)", "E1"],
            { arm: 1 }),
        sample("depth-three-guarded", deep, ["W1(W2(A3)) if true", "W1(_)", "E1"], { results: [0, 1, 1, 2] }),

        sample("guarded-not-covering", nested, ["Wrap(Left) if true", "Wrap(Left)", "Empty"],
            { witness: "Wrap(Right)" }),
        sample("guarded-wildcard-not-covering", nested, ["_ if true", "Wrap(Left)", "Empty"],
            { witness: "Wrap(Right)" }),
        sample("guarded-then-wildcard", nested, ["(_) if true", "_"], { results: [0, 0, 0] }),
        sample("or-exhaustive", nested, ["Wrap(Left | Right) | Empty"], { results: [0, 0, 0] }),
        sample("or-previous-arm", nested, ["Wrap(Left)", "Wrap(Right | §Left§) | Empty"]),
        sample("or-same-arm", nested, ["Wrap((Left | Right) | §Left§ | Right)", "Empty"]),

        // Same binding name and field path on both sides of the or. A guard
        // cannot make the second occurrence useful inside the same arm.
        sample("or-guarded-binding", generic,
            ["Some(One(n)) | §(Some(One(n)))§ if n > 0", "_"]),
        sample("alias-open-int", generic,
            ["Some(One(n)) if n > 0", "Some(One(0))", "Some(Zero)", "None"],
            { alias: true, witness: "Some(One(_))" }),
        sample("literal-covered", generic,
            ["None", "Some(One(1_000))", "Some(Zero)", "Some(One(n))"], { results: [0, 1, 2, 3] }),
        sample("literal-equality", generic,
            ["Some(One(1_000) | One(0 | §1000§))", "_"]),
    ];
}
