// Published diagnostics are pinned in the input coordinates. Explicit
// patterns in the fixtures keep the occurrence under test unambiguous.
import assert from "node:assert/strict";

const maybe = "type Maybe = | Missing | Present(value: Int)";
const result = "type Result = | Ready(point: Point) | Failed(number: Int)";
const point = "type Point = { x: Int }";

function program(pattern, value = "0", declarations = maybe, type = "Maybe", prefix = "") {
    return `${declarations}

fn inspect(value: ${type}) -> Int {
    match ${prefix}value {
        ${pattern} => { return ${value} },
    }
}

fn main() {}
`;
}

export function budget(limit, at) {
    const reasons = {
        constructors: "constructor count exceeds 64",
        arms: "arm count exceeds 64",
        alternatives: "alternative count exceeds 8",
        nodes: "pattern node count exceeds 512",
        depth: "pattern depth exceeds 16",
        cells: "pattern matrix cell budget exhausted",
    };
    assert.ok(reasons[limit]);
    return "error[E2S235]: " + reasons[limit] + " at byte " + at + "\n";
}

export function refusals() {
    const cases = [];
    function at(name, source, token, message) {
        const start = Buffer.from(source).lastIndexOf(token);
        assert.notEqual(start, -1, name);
        cases.push({ name, source, diagnostic: message + " at byte " + start + "\n" });
    }
    function invalid(name, pattern, token, reason, source = program(pattern)) {
        at(name, source, token, "error[E2S233]: " + reason);
    }
    const owner = "constructor belongs to another ADT";
    invalid("unknown-call", "Present(v) if absent(v) > 0", "absent", "unbound name in match arm");
    invalid("leaked-role", "", "x", "unbound name in match arm",
        program("Present(x) => { return x }, Missing", "x"));
    invalid("escaped-role", "", "item", "pattern binding outside its arm",
        program("Present(item)", "item").replace("return item", "print(item)")
            .replace("    }\n}", "    }\n    return item\n}"));
    invalid("unknown-subject", "", "absent", "unbound match scrutinee",
        program("_").replace("match value", "match absent"));
    invalid("scalar-subject", "", "value {", "match scrutinee must have an ADT type",
        program("_", "0", maybe, "Int"));
    invalid("generic-subject", "", "value {", "generic ADT patterns require substitution",
        program("Present(x)", "x", "type Opt[T] = | Missing | Present(n: T)", "Opt[Int]"));
    invalid("empty-match", "", "match", "empty match", program("_").replace("_ => { return 0 },", ""));
    invalid("empty-guard", "Present(x) if", "if", "malformed match guard");
    invalid("unknown-mode", "", "read", "unsupported match access mode", program("_", "0", maybe, "Maybe", "read "));
    const arity = "wrong constructor payload arity";
    const type = "pattern does not match its expected type";
    const other = maybe + "\ntype Other = | Foreign | Unknown";
    for (const head of ["Int", "Other"]) {
        const declarations = other.replace("value: Int", "value: " + head + "[Int]");
        invalid("applied-" + head, "", "x)", "generic ADT patterns require substitution",
            program("Present(x)", "x", declarations));
    }
    const unresolved = maybe.replace("value: Int", "value: NeverDeclared");
    invalid("unknown-payload", "", "NeverDeclared", "unknown pattern type", program("Present(x)", "x", unresolved));
    invalid("unused-payload", "", "NeverDeclared", "unknown pattern type", program("Missing", "0", unresolved));
    invalid("redeclared-primitive", "", "type Int", "pattern type redeclares a primitive",
        program("Red", "0", "type Int = | Red | Blue", "Int"));
    const repeated = program("Present(x)", "x");
    const part = repeated.slice(repeated.indexOf("fn inspect"), repeated.indexOf("fn main"));
    cases.push({ name: "duplicate-owner", source: repeated.replace("fn main", part + "fn main"),
        diagnostic: "error[E2S233]: duplicate match owner at byte " + repeated.indexOf("fn inspect") + "\n" });
    invalid("unknown-after-role", "Present(x) | Present(y) | Absent", "Absent", "unknown pattern constructor");
    invalid("value-guard-name", "", "absent", "unbound name in match arm",
        program("Present(x) if absent").replace("{ return 0 }", "x"));
    invalid("owner", "Foreign", "Foreign", owner, program("Foreign", "0", other));
    invalid("unknown-constructor", "Absent(n)", "Absent", "unknown pattern constructor");
    invalid("unknown-bare", "ABSENT", "ABSENT", "unknown pattern constructor");
    invalid("int-overflow", "Present(9223372036854775808)", "9223372036854775808",
        "pattern literal exceeds the Int range");
    invalid("arity-zero", "Present", "Present", arity);
    invalid("arity-one", "Missing(v)", "Missing", arity);
    invalid("arity-two", "Present(a, b)", "Present", arity);
    invalid("bad-type", "Present(Missing)", "Missing", type);
    invalid("literal-on-enum", "42", "42", type);
    invalid("bool-literal", "Present(true)", "true", type);
    for (const value of ["absent", "absent(v)"]) {
        invalid("unresolved-initializer-" + value.length, "", "absent", "unbound name in match arm",
            program("Present(v)").replace("return 0", "let y: Maybe = " + value + "\n        return 0"));
    }
    invalid("read-wildcard", "Present(_)", "_", "unbound name in match arm", program("Present(_)", "_"));
    invalid("guard-wildcard", "Present(_) if _ > 0", "_", "unbound name in match arm");
    invalid("unknown-use", "Present(v)", "absent", "unbound name in match arm", program("Present(v)", "absent"));
    invalid("unknown-guard", "Present(v) if absent > 0", "absent", "unbound name in match arm");
    invalid("unknown-guard-utf8", "Present(項目) if absent > 0", "absent", "unbound name in match arm");
    invalid("borrow-mode", "_", "edit", "unsupported match access mode", program("_", "0", maybe, "Maybe", "edit "));
    const role = "error[E2S234]: alternatives must bind the same name, type, field path and mode";
    at("pattern-before-use", program("Present(v)", "absent").replace("fn main()", `fn later(v: Maybe) -> Int {
    match v { Present(x) | Present(y) => { return 0 }, }
}

fn main()`), "Present(x) | Present(y)", role);
    invalid("shadow-initializer", "", "alias {", "match scrutinee must have an ADT type",
        program("Present(value)").replace("return 0", `let alias = value
            match alias { Present(inner) => { return inner }, _ => { return 0 }, }`));
    const sibling = "type Maybe = | Present(value: Int) | Retry(value: Int)";
    for (const [name, pattern, declarations, type] of [
        ["name", "Present(x) | Present(y)", maybe, "Maybe"],
        ["binding-missing", "Present(x) | Missing", maybe, "Maybe"],
        ["different-type", "Ready(p) | Failed(p)", point + "\n" + result, "Result"],
        ["different-path", "Present(v) | Retry(v)", sibling, "Maybe"],
        ["inner-path", "Outer(Present(v) | Retry(v))",
            sibling + "\ntype Box = | Empty | Outer(inner: Maybe)", "Box"],
    ]) {
        at(name, program(pattern, "0", declarations, type), pattern, role);
    }
    for (const [name, pattern, token, reason] of [
        ["range", "Present(1..3)", "1..3", "unsupported-range-pattern"],
        ["record", "Present(Point { x })", "Point { x }", "unsupported-record-pattern"],
        ["mode", "Present(read x)", "Present(read x)", "missing-comma"],
    ]) {
        const source = program(pattern);
        const start = Buffer.from(source).indexOf(token);
        assert.notEqual(start, -1, name);
        cases.push({ name, source, diagnostic: "error[E2S58]: invalid pattern (" + reason +
            ") at bytes " + start + ".." + (start + Buffer.byteLength(token)) + "\n" });
    }
    const loop = "type Loop = | Nil | Step(value: Loop)\nfn main() {}\n";
    at("cycle", loop, "type Loop", "error[E2S210]: `Loop` holds itself by value");
    const mutual = "type One = | A | B(value: Two)\ntype Two = | C | D(value: One)\nfn main() {}\n";
    at("mutual", mutual, "type Two", "error[E2S211]: mutual by-value ADT cycle through `Two` and `One`");
    return cases;
}
