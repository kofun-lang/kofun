import assert from "node:assert/strict";

const box = "pub type Box[T] = { value: T }";
const pair = "pub type Pair[A, B] = { left: A, right: B }";
const hidden = "internal type Hidden[T] = { item: T }";
const secret = "private type Secret[T] = | Nothing | Found(item: T)";
const record = type => `pub type Entry[T] = { item: ${type} }`;
const adt = type => `pub type Choice[T] = | Empty | Full(item: ${type})`;
const series = (n, make) => Array.from({ length: n }, (_, i) => make(i));

export function refusalCases() {
    const cases = [];
    function reject(name, ...declarations) {
        cases.push({ name, source: declarations.join("\n") + "\n" });
    }

    // A nested nominal argument can leak an identity even when its outer
    // application is public. Visit each use before sharing a closed type.
    reject("public-internal", hidden, record("Hidden[T]"));
    reject("public-private", adt("Secret[T]"), secret);
    reject("internal-private", secret, "internal type Cache[T] = { item: Secret[T] }");
    reject("public-nested-private", box, pair, secret, adt("Pair[T, Box[Secret[T]]]"));
    reject("internal-nested-private", box, secret,
        "internal type Local[T] = | Absent | Present(item: Box[Secret[T]])");
    reject("shared-hidden-argument", box, hidden,
        "internal type Local[T] = { cached: Box[Hidden[Int]] }", record("Box[Hidden[Int]]"));

    reject("duplicate-type", box, "internal type Box[A] = | Empty | Full(value: A)");
    reject("duplicate-binder", "pub type Pair[T, T] = { item: T }");
    reject("duplicate-field", "pub type Pair[T] = { item: T, item: Int }");
    reject("shared-constructor", adt("T"), "internal type Second[V] = | Empty | Another(x: V)");
    reject("private-constructor", "private type First[V] = | Other | Full(v: V)", adt("T"));
    reject("wildcard-constructor", "pub type Choice[T] = | _ | Full(v: T)");
    reject("reserved-list", "pub type List[T] = { v: T }");
    reject("reserved-authority", "pub type RootAuthority[T] = { v: T }");
    reject("reserved-binder", "pub type Pair[T, EnvironmentAuthority] = { v: T }");
    reject("duplicate-constructor", "pub type Choice[T] = | Same | Same(item: T)");
    reject("single-constructor", "pub type Choice[T] = | Only(item: T)");
    reject("two-payload-fields", "pub type Choice[T] = | Empty | Both(a: T, b: T)");
    reject("unbound-parameter", record("U"));
    reject("unknown-nominal", adt("Missing[T]"));
    reject("bare-generic", box, record("Box"));
    reject("too-few-arguments", pair, adt("Pair[T]"));
    reject("too-many-arguments", box, record("Box[Int, T]"));
    reject("nested-wrong-arity", box, pair, record("Box[Pair[T]]"));

    // Consuming only the head of a TypeRef would silently erase the error.
    reject("applied-parameter", record("T[Int]"));
    reject("applied-primitive", adt("Int[T]"));
    reject("nested-applied-parameter", box, adt("Box[T[Bool]]"));
    reject("nested-applied-primitive", box, record("Box[Int[T]]"));
    reject("missing-binder-comma", "pub type Pair[A B] = { left: A, right: B }");
    reject("missing-argument-comma", pair, adt("Pair[T Int]"));
    reject("missing-field-comma", "pub type Pair[T] = { left: T right: T }");
    reject("empty-arguments", box, record("Box[]"));
    reject("unclosed-arguments", box, record("Box[T"));
    reject("reapplied-type", box, record("Box[T][Int]"));
    reject("function-payload", adt("fn"));
    reject("invalid-private-graph", box, "private type Bad[T] = { value: Missing[T] }");

    reject("direct-cycle", record("Entry[T]"));
    reject("mixed-cycle", record("Choice[T]"), adt("Entry[T]"));
    reject("nested-cycle", box, adt("Box[Choice[T]]"));

    // Cross one bound at a time. The depth probe stays open, and the nine
    // concrete applications use a shallow two-argument declaration.
    reject("binders-3", "pub type Trio[A, B, C] = { value: A }");
    reject("arguments-3", pair, record("Pair[T, Int, Bool]"));
    reject("declarations-65", ...series(65, i => `pub type D${i}[T] = { v: T }`));
    reject("constructors-65", "pub type Many[T] = | " + series(65, i => "C" + i).join(" | "));
    reject("fields-257", "pub type Many[T] = { " + series(257, i => `f${i}: T`).join(", ") + " }");
    reject("depth-9", box, record("Box[".repeat(9) + "T" + "]".repeat(9)));
    const args = ["Int", "Bool", "Text"];
    const fields = series(9, i => `f${i}: Pair[${args[Math.floor(i / 3)]}, ${args[i % 3]}]`);
    reject("applications-9", pair, `pub type Uses[T] = { ${fields.join(", ")} }`);

    // A valid Box alone would yield a plausible but incomplete interface.
    reject("named-module", "module demo.provider", box);
    reject("module-constant", box, "let LIMIT = 42");
    // Nongeneric functions are not nominal declarations: the single-profile
    // nominal entry point rejects them. They are positive combined cases
    // (tested in kif-generics-combined), not combined refusals.
    reject("public-function", box, "pub fn visible(x: Int) -> Int { return x }");
    reject("internal-function", "internal fn local(x: Int) -> Int { return x }", box);
    reject("plain-record", box, "pub type Point = { x: Int }");
    reject("plain-adt", box, "internal type Flag = | Off | On");
    reject("const-record", box, "pub type Sized[const N: Int] = { size: Int }");

    reject("double-binder-comma", "pub type Box[T,,] = { item: T }");
    reject("double-argument-comma", box, record("Box[T, # separator\n,]"));
    reject("double-payload-comma", "pub type Choice[T] = | Empty | Full(item: T,,)");
    reject("empty");
    reject("empty-shape", "pub type Empty[T] = {}");
    reject("primitive-head", "pub type Int[T] = { x: T }");
    reject("primitive-binder", "pub type Box[Bool] = { x: Bool }");
    reject("truncated-token", box, '"end');
    reject("bytes-65537", box + "\n#" + "x".repeat(65537 - box.length - 3));
    // The outer application is open. Only the inner Pair consumes the bound.
    reject("nested-applications-9", pair,
        `pub type Uses[T] = { ${fields.map(f => f.replace(": ", ": Pair[T, ") + "]").join(", ")} }`);
    assert.equal(new Set(cases.map(item => item.name)).size, cases.length, "duplicate refusal name");
    assert.equal(new Set(cases.map(item => item.source)).size, cases.length, "duplicate refusal source");
    return cases;
}
