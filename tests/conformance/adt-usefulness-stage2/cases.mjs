import { budget } from "../adt-pattern-hir/refusals.mjs";
import { limitCases } from "../adt-pattern-hir/limits.mjs";

const base = `type Inner = | Zero | One(value: Int)
type Outer[T] = | None | Some(value: T)
`;
const none = "None => { return 0 }, ";
const zero = "Some(Zero) => { return 1 }, ";
const one = "Some(One(_)) => { return 2 }, ";
const sourceOf = arms => base + `fn inspect(v: Outer[Inner]) -> Int {
    match v { ${none}${arms}}
    return 0
}
fn main() {}
`;
function missing(name, source, type, witness, anchor = "match ") {
    const start = source.indexOf(anchor);
    const end = source.indexOf(", }", start) + 3;
    return { name, source, code: "E2S25", start, end, type, witness };
}
function repeated(name, source, pattern) {
    const start = source.lastIndexOf(pattern);
    return { name, source, code: "E2S26", part: "alternative", start, end: start + pattern.length };
}

// #1995. A singleton at the payload position must keep its constructor.
const single = `type Inner = | One(item: Int)
type Outer = | Wrap(item: Inner) | Empty
fn get(v: Outer) -> Int {
    match v { Wrap(One(x)) => { return x }, Empty => { return 1 }, }
}
fn main() {}
`;
const only = single.replace("One(item: Int)", "Only").replace("One(x)", "Only").replace("return x", "return 6");

export function examples() {
    const type = "Outer[Inner]";
    const witness = "Some(One(_))";
    const colors = pattern => `type Color = | Red | Green
fn test(v: Color) -> Int {
    match v { ${pattern} if true => { return 0 }, _ => { return 1 }, }
    return 0
}
fn main() {}
`;
    const opt = `type Opt[T] = | None | Some(value: T)
fn read(v: Opt[Opt[Int]]) -> Int {
    match v { None => { return 0 }, Some(None) => { return 1 }, }
    return 0
}
fn main() {}
`;
    return [
        { name: "single-payload", source: single,
            checks: [["get(Empty)", 1], ["get(Wrap(One(7)))", 7], ["get(Wrap(One(0)))", 0]] },
        { name: "single-unit", source: only, checks: [["get(Wrap(Only))", 6], ["get(Empty)", 1]] },
        { name: "single-both", source: single.replace(" | Empty", "").replace(" Empty => { return 1 },", ""),
            checks: [["get(Wrap(One(42)))", 42]] },
        { name: "single-guard", source: single.replace(")) =>", ")) if x > 0 =>")
            .replace("Empty =>", "Wrap(_) => { return 8 }, Empty =>"),
            checks: [["get(Wrap(One(3)))", 3], ["get(Wrap(One(0)))", 8], ["get(Empty)", 1]] },
        missing("single-literal", single.replace("One(x)", "One(0)").replace("return x", "return 2"),
            "Outer", "Wrap(One(_))"),
        repeated("single-redundant", only.replace("Wrap(Only)", "Wrap(Only) | Wrap(_)"), "Wrap(_)"),
        { name: "complete", source: sourceOf(zero + one),
            checks: [["inspect(None)", 0], ["inspect(Some(Zero))", 1], ["inspect(Some(One(5)))", 2]] },
        missing("missing", sourceOf(zero), type, witness),
        repeated("repeated", sourceOf("Some(Zero) | " + zero + one), "Some(Zero)"),
        missing("guarded", sourceOf(zero + "Some(One(n)) if n > 0 => { return 2 }, "), type, witness),
        missing("take", sourceOf(zero).replace("match v", "match take v"), type, witness),
        missing("bare-inner", opt, "Opt[Opt[Int]]", "Some(Some(_))"),
        repeated("guard-redundant", colors("Red | Red"), "Red"),
        { name: "guard-distinct", source: colors("Red | Green"),
            checks: [["test(Red)", 0], ["test(Green)", 0]] },
    ];
}

export function mixed() {
    // A is a constructor in F and a lexical binding at an Int position.
    const types = "type F = | A | B\ntype E[T] = | Some(f: T) | None\n";
    const inspect = `fn get(v: E[F]) -> Int {
    match v { Some(A) => { return 1 }, None => { return 0 }, }
    return 0
}
`;
    const helper = `fn helper(v: E[Int]) -> Int {
    match v { Some(A) => { return A }, None => { return 0 }, }
    return 0
}
`;
    const main = "fn main() {}\n";
    const same = types + `fn main() {
    let item: E[F] = Some(B)
    match item { Some(A) => { print(1) }, None => { print(0) }, }
    let other: E[Int] = Some(5)
    match other { Some(A) => { print(A) }, None => { print(0) }, }
}
`;
    const unknown = (types + inspect + main).replace("Some(A)", "Some(Wrong)");
    const incompatible = sourceOf("Some(One(x)) | Some(One(y)) => { return 1 }, ");
    const previous = `fn first(q: F) -> Int {
    match q { A => { return 0 }, A => { return 1 }, }
    return 2
}
`;
    const bool = "fn yes(q: Int) -> Int { match q > 0 { true => { return 1 }, false => { return 0 }, } return 0 }\n";
    const many = "fn choices(q: F) -> Int { match q { " + "A if false => { return 0 }, ".repeat(64) +
        "_ => { return 1 }, } return 0 }\n";
    const completeTail = inspect.replace("Some(A)", "Some(B) => { return 2 }, Some(A)");
    const invalidGuard = "match guard must be Bool or an Int comparison";
    const prefixCases = [];
    for (const [suffix, tail] of [["missing", inspect], ["complete", completeTail]]) {
        for (const [label, prior, code, reason, anchor] of [
            ["bool", bool.replace("false", "true"),
                "E2S26", "duplicate `true` pattern is unreachable", "true => { return 0"],
            ["bool-missing", bool.replace("false => { return 0 }, ", ""),
                "E2S25", "non-exhaustive Bool match; missing pattern `false`", "match q"],
            ["guard", previous.replace("A => { return 0", "A if 1 => { return 0").replace("A => { return 1", "B => { return 1"),
                "E2S29", invalidGuard, "1 =>"],
            ["constructor", previous.replace("A =>", "Missing =>"),
                "E2S32", "constructor `Missing` does not belong to enum `F`", "Missing =>"],
        ]) {
            const source = types + prior + tail + main;
            prefixCases.push({ name: "prior-" + label + "-" + suffix, source, code, reason,
                start: source.indexOf(anchor) });
        }
    }
    const outer = types + `fn outer(q: E[E[F]]) -> Int {
    match q {
        Some(x) => { match x { Some(A) => { return 1 }, None => { return 2 }, } },
        Wrong => { return 0 },
    }
    return 3
}
` + main;
    const constant = single.replace("return x", "return 2");
    const flatArity = constant.replace("Wrap(One(x))", "Wrap(a, b)");
    const otherMatch = constant.replace("Wrap(One(x))", "Wrap(_)")
        .replace("return 2", "match v { Wrap(One(x)) => { return x }, _ => { return 0 }, }")
        .replace("Empty =>", "Emtpy =>");
    function badSingle(name, source, head, reason = "unknown pattern constructor") {
        const start = source.indexOf(head, source.indexOf("match v"));
        return { name: "single-" + name, source, code: "E2S233", reason, start };
    }
    const both = types + previous + inspect + main;
    const duplicate = "duplicate enum constructor pattern `A` is unreachable";
    const start = both.indexOf("A => { return 1 }");
    return [
        missing("lexical-after", types + inspect + helper + main, "E[F]", "Some(B)"),
        missing("lexical-before", types + helper + inspect + main, "E[F]", "Some(B)", "match v { Some(A) => { return 1"),
        missing("lexical-same-function", same, "E[F]", "Some(B)"),
        missing("other-signature", types + inspect + "type Extra = | Old(o: Int?) | Fresh\n" + main,
            "E[F]", "Some(B)"),
        missing("with-bool", types + bool + inspect + main, "E[F]", "Some(B)", "match v"),
        missing("with-many-flat-arms", types + many + inspect + main, "E[F]", "Some(B)", "match v"),
        badSingle("typo", single.replace("One(x)", "Ome(x)"), "Ome"),
        badSingle("unit-typo", only.replace("Wrap(Only)", "Wrap(Onli)"), "Onli"),
        badSingle("head", single.replace("Wrap(One(x))", "Warp(One(x))"), "Warp"),
        badSingle("after-nested", single.replace("Empty =>", "Emtpy =>"), "Emtpy"),
        badSingle("outer-owner", single.replace("Empty =>", "One(y) =>"), "One(y)", "constructor belongs to another ADT"),
        badSingle("outer-arity", single.replace("Empty =>", "Empty(y) =>"), "Empty(y)", "wrong constructor payload arity"),
        badSingle("before-nested", single.replace(" Empty => { return 1 },", "")
            .replace("match v {", "match v { Emtpy => { return 1 },"), "Emtpy"),
        badSingle("owner", constant.replace("One(x)", "Empty"), "Empty", "constructor belongs to another ADT"),
        badSingle("arity", constant.replace("One(x)", "One"), "One", "wrong constructor payload arity"),
        badSingle("unit-arity", only.replace("Wrap(Only)", "Wrap(Only(0))"), "Only", "wrong constructor payload arity"),
        { name: "flat-arity", source: flatArity, code: "E2S24", status: 3, parseProducts: true,
            start: flatArity.indexOf("Wrap(a, b)"),
            reason: "general pattern syntax is parsed but not executable in Stage 2 Core" },
        { name: "other-match", source: otherMatch, code: "E2S32", start: otherMatch.indexOf("Emtpy"),
            reason: "constructor `Emtpy` does not belong to enum `Outer`" },
        { name: "unknown", source: unknown, code: "E2S233", reason: "unknown pattern constructor",
            start: unknown.indexOf("Wrong") },
        { name: "roles", source: incompatible, code: "E2S234",
            reason: "alternatives must bind the same name, type, field path and mode",
            start: incompatible.indexOf("Some(One(x))") },
        ...prefixCases,
        { name: "prior-header", source: "fn extra() {}\n" + both, code: "E2S15", parseProducts: true,
            output: "error[E2S15]: Core function `extra` requires Int or concrete enum parameters and return\n" },
        { name: "prior-parameter", code: "E2S15", parseProducts: true,
            source: types + "fn extra(x: Bool) -> Int { return 0 }\n" + previous + inspect + main,
            start: types.length + "fn extra(".length,
            reason: "Core parameters must have type Int, Text, a concrete enum, or a nominal record" },
        { name: "deferred-outer", source: outer, code: "E2S32", start: outer.indexOf("Wrong"),
            reason: "constructor `Wrong` does not belong to enum `E[E[F]]`" },
        { name: "prior-duplicate", source: both, code: "E2S26", reason: duplicate, start },
        { name: "prior-duplicate-complete", code: "E2S26", reason: duplicate, start,
            source: both.replace("Some(A)", "Some(B) => { return 2 }, Some(A)") },
        { name: "prior-missing", code: "E2S25", start: both.indexOf("match q"),
            reason: "non-exhaustive enum `F` match; missing constructors `B`",
            source: both.replace(" A => { return 1 },", "") },
        { name: "lexical", source: types + helper + main, code: "" },
        { name: "many-flat-arms", source: types + many + main, code: "" },
    ];
}

// With n different integer literals under Value and a final catch-all,
// each new literal costs 3(j+1) after j literals. The two wildcard queries
// cost 4n+3 and 3n+6. For n=206 this is 65,414 visits. A guarded Empty
// after 60 rows costs 122 more. A guarded Value(500) after 40 costs 123.
// Both are far below the cell limit, with 27 or 28 groups of literals.
function visits(over) {
    const cut = over ? 40 : 60;
    const patterns = [];
    function range(start, end) {
        for (let i = start; i < end; i += 8) {
            const values = Array.from({ length: Math.min(8, end - i) }, (_, j) => i + j);
            patterns.push("Value(" + values.join(" | ") + ")");
        }
    }
    range(0, cut);
    patterns.push((over ? "Value(500)" : "Empty") + " if true");
    range(cut, 206);
    patterns.push("_");
    const source = `type Choice = | Value(value: Int) | Empty
fn inspect(v: Choice) -> Int {
    match v {
        ${patterns.map(p => p + " => { return 1 },").join("\n        ")}
    }
    return 0
}
fn main() {}
`;
    if (!over) return { name: "visits-65536", source, checks: [
        ["inspect(Value(59))", 1], ["inspect(Empty)", 1], ["inspect(Value(60))", 1],
        ["inspect(Value(205))", 1], ["inspect(Value(206))", 1],
    ] };
    return { name: "visits-65537", source, code: "E2S235", start: source.indexOf("match v"),
        reason: "usefulness analysis exceeds 65536 operations" };
}

export function limits() {
    let wrapped = "79";
    for (let i = 1; i <= 15; i++) wrapped = `Wrap${i}(${wrapped})`;
    const alternatives = [["classify(Choice3)", 0], ["classify(Choice2)", 0], ["classify(Some(81))", 81]];
    const checks = {
        "constructors-64": [["classify(Some(73))", 73], ["classify(C64)", 0], ["classify(None)", 0]],
        "arms-64": [["classify(Some(61))", 0], ["classify(Some(62))", 62]],
        "alternatives-flat-8": alternatives,
        "alternatives-grouped-8": alternatives,
        "alternatives-inner-8": [["classify(None)", 0], ["classify(Some(Choice3))", 1], ["classify(Some(Choice2))", 1]],
        "alternatives-split-8": alternatives,
        "nodes-512": [["classify(Some(49))", 0], ["classify(Some(50))", 50]],
        "depth-16": [[`classify(${wrapped})`, 79], ["classify(Empty15)", 0]],
        "nodes-two-matches": [["classify(Some(29))", 0], ["classify(Some(30))", 30],
            ["classifyAgain(Some(29))", 0], ["classifyAgain(Some(34))", 34]],
    };
    const cases = limitCases().map(({ name, source, limit, at }) => {
        // Keep the unchanged flat E2S31 boundary separate.
        if (name.startsWith("constructors-")) source = source.replace("None =>", "(None) =>");
        if (limit) return { name, source, code: "E2S235", output: budget(limit, at) };
        return { name, source, checks: checks[name] };
    });
    return [...cases, visits(false), visits(true)];
}

export function cellBoundary() {
    const three = sourceOf(zero);
    const four = sourceOf(one);
    return [
        missing("cells-3", three, "Outer[Inner]", "Some(One(_))"),
        { name: "cells-4", source: four, code: "E2S235", output: budget("cells", four.indexOf("match v")) },
    ];
}
