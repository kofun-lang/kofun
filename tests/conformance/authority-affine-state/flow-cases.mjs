import assert from "node:assert/strict";

// Mark the exact token or transfer in the fixture, independently of the
// compiler's token tape. All offsets refer to the unmarked UTF-8 source.
function unmark(marked) {
    const spans = new Map();
    let source = "";
    let last = 0;
    for (const marker of marked.matchAll(/@(\w+)\(([^()\n]+)\)/g)) {
        const [, key, token] = marker;
        assert.ok(!spans.has(key), "duplicate source marker " + key);
        source += marked.slice(last, marker.index);
        const start = Buffer.byteLength(source);
        source += token;
        spans.set(key, [start, Buffer.byteLength(source)]);
        last = marker.index + marker[0].length;
    }
    source += marked.slice(last);
    assert.ok(!source.includes("@"), "unresolved source marker");
    function span(key) {
        assert.ok(spans.has(key), "missing source marker " + key);
        return spans.get(key);
    }
    return { source, span };
}

const functions = [
    ["consume", "take into item: RootAuthority"],
    ["plain", "take item: RootAuthority"],
    ["inspect", "read item: RootAuthority"],
    ["transfer", "take into item: RootAuthority, check n: Int"],
    ["peek", "read of item: RootAuthority"],
    ["change", "edit target item: RootAuthority"],
    ["conflict", "read from first: RootAuthority, take into second: RootAuthority"],
];
const root = "take @root(root): RootAuthority";
const event = root + ", event: Event";
const pair = root + ", take @env(env): EnvironmentAuthority, n: Int";

// Each cleanup tuple names one reachable exit of probe and the declarations
// still owned there, in release order. Distinct incoming states may reach the
// same exit. An empty tail is an assertion of zero obligations on that path.
function sample(name, body, options = {}) {
    const {
        args = root + ", n: Int", result = "Int", code = "E2S10",
        cleanup, related = "cause", after = false, pure = false,
    } = options;
    const types = args.includes(": Event") ? "type Event = | Stop | Go(value: Int)\n" : "";
    const helpers = functions.filter(([fn]) => body.includes(fn + "("))
        .map(([fn, params]) => `fn ${fn}(${params}) -> Int { return 0 }\n`).join("");
    const probe = (pure ? "pure " : "") + `fn probe(${args}) -> ${result} {\n    ${body.replaceAll("\n", "\n    ")}\n@end(})\n`;
    const { source, span } = unmark(types + (after ? probe + helpers : helpers + probe) +
        "fn main() -> Int { return 0 }\n");
    const entry = { name, source, code };
    if (cleanup) {
        assert.ok(cleanup?.length, name + " needs an exit expectation");
        entry.cleanup = cleanup.map(([exit, ...live]) => ({
            at: span(exit)[0], live: live.map(binding => span(binding)[0]),
        }));
    }
    if (code !== "E2S10") {
        entry.primary = span("site");
        if (code === "E354" || code === "E355") entry.related = span(related);
    }
    return entry;
}

export function flowCases() {
    const cases = [];
    const add = (...args) => cases.push(sample(...args));

    // Neither sibling nor terminated paths can feed a move into another arm.
    add("if-return-both", `if n > 0 { @yes(return) consume(into: root) }
else { @no(return) consume(into: root) }
return 0`, { cleanup: [["yes"], ["no"]] });
    const assignBoth = `let mut total = 0
if n > 0 { total = consume(into: root) }
else { total = consume(into: root) }
@out(return) total`;
    add("if-both", assignBoth, { cleanup: [["out"]] });
    add("if-both-forward", assignBoth, { cleanup: [["out"]], after: true });
    add("if-early", `if n > 0 { @yes(return) consume(into: root) }
@out(return) consume(into: root)`, { cleanup: [["yes"], ["out"]] });
    add("if-maybe-moved", `let mut total = 0
if n > 0 { total = consume(into: root) }
@out(return) total`, { cleanup: [["out"], ["out", "root"]] });
    for (const [name, left, right] of [
        ["if-reuse", "consume(into: @cause(root))", "peek(of: root)"],
        ["if-reuse-reversed", "peek(of: root)", "consume(into: @cause(root))"],
    ]) {
        add(name, `let mut total = 0
if n > 0 { total = ${left} } else { total = ${right} }
return total + consume(into: @site(root))`, { code: "E354" });
    }
    add("if-reuse-joined", `if n > 0 { @cause(take root) }
else { take root }
return peek(of: @site(root))`, { code: "E354" });
    add("if-return-not-cause", `if n > 0 { return consume(into: root) }
if n < 0 { @cause(take root) }
return consume(into: @site(root))`, { code: "E354" });
    add("else-if-both", `let mut total = 0
if n > 0 { total = consume(into: root) }
else if n == 0 { take root }
else { total = consume(into: root) }
@out(return) total`, { cleanup: [["out"]] });
    add("else-if-reuse", `let mut total = 0
if n > 0 { total = peek(of: root) }
else if n == 0 { total = consume(into: @cause(root)) }
return total + peek(of: @site(root))`, { code: "E354" });
    add("else-if-early", `if n > 0 { print(n) }
else if n == 0 { @early(return) consume(into: root) }
@out(return) consume(into: root)`, { cleanup: [["early"], ["out"]] });

    // A logical chain retains the condition lowerer's transfer refusal.
    // The fallback of ?? has two paths, even in a direct return.
    add("if-short-circuit", `if n > 0 && consume(into: @site(root)) > 0 { return 1 }
return 0`, { code: "E2S123" });
    add("or-left-take", `if (consume(into: @site(root)) > 0 || n > 0) { return 1 }
return 0`, { code: "E2S123" });
    add("while-short-circuit", `while n == 0 || consume(into: @site(root)) > 0 { return 1 }
return 0`, { code: "E2S123" });
    add("short-circuit-borrow", `if n > 0 && peek(of: root) > 0 { @yes(return) 1 }
@out(return) consume(into: root)`, { cleanup: [["yes", "root"], ["out"]] });
    add("optional-exit", `@out(return) value ?? consume(into: root)`, {
        args: root + ", value: Int?", cleanup: [["out"], ["out", "root"]],
    });
    add("optional-reuse", `let x = value ?? consume(into: @cause(root))
return x + peek(of: @site(root))`, { args: root + ", value: Int?", code: "E354" });
    for (const jump of ["break", "continue"]) {
        add("unsupported-" + jump, `while n > 0 { take root
@site(${jump}) }
return 0`, { code: "E2S236" });
    }

    // Zero iterations preserve the entry state. A returning path does not
    // reach the back edge. A repeated transfer can fail at the very same
    // source span as its cause, even with no second textual occurrence.
    add("while-zero-or-return", `while n > 0 { @once(return) consume(into: root) }
@zero(return) 0`, { cleanup: [["once"], ["zero", "root"]] });
    add("while-return-then-take", `let mut i = 0
while i < n {
    if i > 0 { @once(return) consume(into: root) }
    i = i + 1
}
@out(return) consume(into: root)`, { cleanup: [["once"], ["out"]] });
    add("while-borrow", `let mut i = 0
while i < n {
    let seen = peek(of: root)
    let edited = change(target: root)
    i = i + seen + edited + 1
}
@out(return) consume(into: root)`, { cleanup: [["out"]] });
    add("while-labelled", `let mut i = 0
while i < n {
    i = i + consume(into: @site(root)) + 1
}
return i`, { code: "E354", related: "site" });
    add("while-standalone", `let mut i = 0
while i < n {
    @site(take root)
    i = i + 1
}
return i`, { code: "E354", related: "site" });
    add("while-back-edge", `let mut i = 0
while i < n {
    let seen = peek(of: @site(root))
    if i > 0 { @cause(take root) }
    i = i + seen + 1
}
return i`, { code: "E354" });
    add("while-conditional-return", `let mut i = 0
while i < n {
    if i > 1 { return 0 }
    @site(take root)
    i = i + 1
}
return i`, { code: "E354", related: "site" });
    add("while-split", `let mut i = 0
while i < n {
    if i > 0 {
        take env
        @early(return) 0
    }
    i = i + peek(of: root) + 1
}
@out(return) consume(into: root)`, { args: pair, cleanup: [["early", "root"], ["out", "env"]] });

    // Use a comparison for a Bool scrutinee. Bare identifiers also name
    // concrete enums in the statement grammar.
    add("bool-both", `let mut total = 0
match n > 0 {
    true => { total = consume(into: root) },
    false => { total = consume(into: root) },
}
@out(return) total`, { cleanup: [["out"]] });
    add("bool-early", `match n > 0 {
    true => { @yes(return) consume(into: root) },
    _ => { print(n) },
}
@out(return) consume(into: root)`, { cleanup: [["yes"], ["out"]] });
    add("bool-reuse", `match n > 0 {
    true => { print(n) },
    false => { @cause(take root) },
}
@site(take root)
return 0`, { code: "E354" });
    add("enum-both", `let mut total = 0
match event {
    Stop => { total = consume(into: root) },
    Go(x) => { total = x + consume(into: root) },
}
@out(return) total`, { args: event, cleanup: [["out"]] });
    add("enum-early", `match event {
    Go(x) => { @go(return) x + consume(into: root) },
    _ => { print(0) },
}
@out(return) consume(into: root)`, { args: event, cleanup: [["go"], ["out"]] });
    add("enum-named", `match event {
    Stop => { take root },
    other => { @other(return) 0 },
}
@out(return) 1`, { args: event, cleanup: [["other", "root"], ["out"]] });
    add("enum-shadow-named", `match event {
    Go(v) => { take root },
    root => { match root { Go(x) => { print(x) }, Stop => { print(0) }, } },
}
@out(return) 1`, { args: event, cleanup: [["out"], ["out", "root"]] });
    add("enum-named-reuse", `match event {
    Go(v) => { print(v) },
    rest => { @cause(take root) },
}
return peek(of: @site(root))`, { args: event, code: "E354" });
    for (const [name, arms] of [
        ["extra-fallback", "Go(v) => { take root }, Stop => { print(1) }, _ => { print(0) }"],
        ["wrong-owner", "true => { take root }, false => { print(0) }"],
        ["missing-payload", "Go => { take root }, Stop => { print(0) }"],
        ["unexpected-payload", "Go(v) => { take root }, Stop(v) => { print(0) }"],
    ]) {
        add("enum-" + name, `@site(match) event { ${arms}, }
return 1`, { args: event, code: "E2S236" });
    }
    add("bool-named", `@site(match) n > 0 { true => { take root }, other => { print(0) }, }
return 1`, { code: "E2S236" });
    const go = "Go(x) => { print(x) }";
    const stop = "Stop => { @cause(take root) }";
    for (const [name, arms] of [["enum-reuse", [go, stop]], ["enum-reuse-reversed", [stop, go]]]) {
        add(name, `match event {
    ${arms.join(",\n    ")},
}
return peek(of: @site(root))`, { args: event, code: "E354" });
    }

    // The shape refusal covers the entire match, even when only the body
    // touches an authority and the guard itself is ordinary arithmetic.
    add("bool-guarded", `@site(match) n > 0 {
    true if n == 1 => { take root },
    _ => { print(n) },
}
return 0`, { code: "E2S236" });
    add("enum-guarded", `let mut total = 0
@site(match) event {
    Go(x) if x > 0 => { total = consume(into: root) },
    _ => { total = 1 },
}
return total`, { args: event, code: "E2S236" });
    add("guard-borrow", `@site(match) event {
    Go(x) if peek(of: root) > 0 => { print(x) },
    _ => { print(0) },
}
return 0`, { args: event, code: "E2S236" });
    add("bool-value", `let picked: Int = @site(match) n > 0 {
    true => { consume(into: root) },
    _ => { 0 },
}
return picked`, { code: "E2S236" });
    add("enum-value", `return @site(match) event {
    Go(x) => { peek(of: root) },
    _ => { 0 },
}`, { args: event, code: "E2S236" });
    add("guard-value-control", `match event {
    Go(x) if x > 0 => { print(x) },
    _ => { print(0) },
}
let picked: Int = match event { Go(x) => { x }, _ => { 0 }, }
@out(return) picked + consume(into: root)`, { args: event, cleanup: [["out"]] });
    add("conflicting-call", "return conflict(from: root, into: @site(root))", { code: "E2S236" });

    // The first function ends in a tail expression, without a return token.
    // The borrowed parameters in the next function never require cleanup.
    add("fallthrough", `if n > 0 { take root }
n`, {
        args: pair, cleanup: [["end", "env"], ["end", "env", "root"]],
    });
    add("reverse-cleanup", `if n > 0 { @early(return) 1 }
take env
@out(return) 0`, {
        args: root + ", read seen: EnvironmentAuthority, take @env(env): EnvironmentAuthority, " +
            "edit changed: RootAuthority, take @last(last): RootAuthority, n: Int",
        cleanup: [["early", "last", "env", "root"], ["out", "last", "root"]],
    });
    add("split-cleanup", `if n > 0 { take root } else { take env }
@out(return) 0`, { args: pair, cleanup: [["out", "env"], ["out", "root"]] });
    add("whole-return", `if n > 0 { @yes(return) root }
@out(return) root`, { args: pair, result: "RootAuthority", cleanup: [["yes", "env"], ["out", "env"]] });
    for (const mode of ["read", "edit"]) {
        add(mode + "-escape", `if n > 0 { return @site(env) }
return owned`, {
            args: `${mode} @cause(env): EnvironmentAuthority, take owned: EnvironmentAuthority, n: Int`,
            result: "EnvironmentAuthority", code: "E355",
        });
    }
    add("borrow-shadow", `if n > 0 {
    let root = 3
    @local(return) root
}
@out(return) peek(of: root)`, {
        args: "read @root(root): RootAuthority, n: Int", cleanup: [["local"], ["out"]],
    });
    add("enum-shadow", `take root
match event {
    Go(root) => { @go(return) root },
    _ => { print(0) },
}
@out(return) 0`, { args: event, cleanup: [["go"], ["out"]] });
    add("shadow-ends", `@cause(take root)
if n > 0 {
    let root = 3
    print(root)
}
return peek(of: @site(root))`, { code: "E354" });
    add("after-return", `take root
return 0
@site(take) root`, { code: "E2S14" });
    // An actual unsupported carrier still completes the private query.
    add("pipe-borrows", `let x = @site(root) |> peek()
let y = root |> change()
take root
@out(return) x + y`, { code: "E2S158", cleanup: [["out"]] });
    add("pipe-take", `let x = @site(root) |> consume()
@out(return) x`, { code: "E2S158", cleanup: [["out"]] });
    add("pipe-cause", `let x = @cause(root) |> consume()
return x + peek(of: @site(root))`, { code: "E354" });
    add("pipe-retake", `let x = @cause(root) |> consume()
@site(take root)
return x`, { code: "E354" });
    add("pipe-later-use", `@cause(take root)
return @site(root) |> peek()`, { code: "E354" });
    add("pipe-loop", `while n > 0 { let x = @site(root) |> consume() }
return 0`, { code: "E354", related: "site" });
    add("condition-move", `if consume(into: @cause(root)) > 0 { return 1 }
return peek(of: @site(root))`, { code: "E354" });
    add("condition-borrow", `while peek(of: @site(root)) > 0 { @cause(take root) }
return 0`, { code: "E354" });
    add("borrow-end", `let a = peek(of: root)
let b = change(target: root)
@out(return) a + b + consume(into: root)`, { cleanup: [["out"]] });
    add("copy-shadow", `if n > 0 {
    let root = 3
    let alias = root
    @local(return) alias
}
@out(return) 0`, { cleanup: [["local", "root"], ["out", "root"]] });
    add("before-effects", "@cause(take root)\nprint(1)\nreturn @site(root)", { code: "E354", pure: true });
    add("partial", "@site(take root.field)\nreturn 0", { code: "E2S122" });
    add("copy", "take root\nlet alias = @site(root)\nreturn 0", { code: "E353" });
    add("forge", "let x: RootAuthority = @site(1)\ntake root\nreturn root", { code: "E352" });
    for (const [order, args] of [
        ["forward", "into: root, check: @site(root)"],
        ["reversed", "check: @site(root), into: root"],
    ]) {
        add("label-type-" + order, `let x = transfer(${args})
take root
return x`, { code: "E2S15" });
    }
    add("bad-label", "return consume(@site(wrong): root)", { code: "E2S162" });
    for (const [name, body] of [
        ["positional", "return plain(@site(root))"],
        ["positional-read", "return inspect(@site(root))"],
        ["grouped", "return consume(into: (@site(root)))"],
        ["compound", "return consume(into: @site(root) + 1)"],
        ["indirect", "let consume = 1\nreturn consume(into: @site(root))"],
        ["projection", "return consume(into: @site(root).field)"],
        ["unresolved", "return absent(into: @site(root))"],
        ["pipe-group", "return (@site(root)) |> consume()"],
        ["pipe-unresolved", "return @site(root) |> absent()"],
        ["pipe-conflict", "return root |> conflict(into: @site(root))"],
    ]) add(name, body, { code: "E2S236" });
    // Four independent choices produce sixteen different live sets at a
    // single exit. Cleanup follows declaration order even when the inputs
    // transfer in a different order.
    const keys = ["a", "b", "c", "d"];
    add("independent", `if i > 0 { take c }
if j > 0 { take a }
if k > 0 { take d }
if l > 0 { take b }
@out(return) 0`, {
        args: keys.map(key => "take @" + key + "(" + key + "): RootAuthority").join(", ") +
            ", i: Int, j: Int, k: Int, l: Int",
        cleanup: Array.from({ length: 16 }, (_, bits) =>
            ["out", ...keys.filter((_, i) => bits & (1 << i)).reverse()]),
    });
    add("nested-back-edge", `let mut i = n
while i > 0 {
    while i > 1 {
        if i > 2 { @site(take root) }
        i = i - 1
    }
    i = i - 1
}
return 0`, { code: "E354", related: "site" });
    return cases;
}
