// #1283. Offsets are byte positions before the marked token in the original
// source. A disagreement between alternatives belongs to the entire arm.
import assert from "node:assert/strict";

const wrap = "type Wrap[A, B] = | Empty | Hold(inner: Choice[B, A])\n" +
    "type Choice[X, Y] = | Left(x: X) | Right(y: Y)";
const opt = "type Opt[T] = | None | Some(value: T)";
const box = "type Box[T] = { value: T }";
const main = "fn main() {}\n";

function example(name, kind, marked) {
    const parts = marked.split("§");
    assert.equal(parts.length, kind ? 2 : 1, name);
    return { name, source: parts.join(""), kind, at: kind ? Buffer.byteLength(parts[0]) : -1 };
}

function inspect(pattern, type = "Wrap[Int, Text]", declarations = wrap) {
    return declarations + "\nfn inspect(value: " + type + ") -> Int {\n" +
        "    match value { " + pattern + " => { return 0 }, _ => { return 1 }, }\n}\n" + main;
}

export function genericRefusals() {
    const cases = [];
    const add = (name, kind, source) => cases.push(example("generic-" + name, kind, source));
    // A right-hand payload has the first argument of Wrap. A left-hand
    // payload has its second. Reusing the previous instance must not work.
    add("left-text", "type", inspect("Hold(Left(§1))"));
    add("changed-instance", "type", inspect("Hold(Right(0))").replace(main,
        "fn second(value: Wrap[Text, Int]) -> Int {\n" +
        "    match value { Hold(Right(§0)) => { return 0 }, _ => { return 1 }, }\n}\n" + main));
    add("nested-subject", "type", inspect("Hold(part)").replace("return 0",
        "let alias = part\n        match alias { Left(§1) => { return 0 }, _ => { return 1 }, }"));
    add("wrong-outer-owner", "owner", inspect("§Left(n)"));
    add("wrong-inner-owner", "owner", inspect("Hold(§Empty)"));
    add("empty-payload", "arity", inspect("§Empty(n)"));
    add("missing-payload", "arity", inspect("Hold(§Right)"));
    add("extra-payload", "arity", inspect("Hold(§Right(x, y))"));
    add("late-unknown", "constructor", inspect("Hold(Right(項目) | Right(y) | §Absent(z))"));
    add("or-name", "role", inspect("§Hold(Right(x) | (Right(y)))"));
    add("or-absent", "role", inspect("§Hold(Right(x)) | (Hold(Right(_)))"));
    add("or-type", "role", inspect("§Hold(Left(x) | Right(x))"));
    add("or-path", "role", inspect("§Hold(Left(x) | Right(x))", "Wrap[Int, Int]"));

    // A wildcard and an unused parameter cannot make a schema concrete.
    add("bare", "type-arity", inspect("None", "§Opt", opt));
    add("overapplied", "type-arity", inspect("None", "Opt[§Int, Text]", opt));
    add("nested-arity", "type-arity", inspect("None", "Opt[Box[§Int, Text]]", box + "\n" + opt));
    add("free-subject", "unbound", inspect("Some(_)", "Opt[§T]", opt));
    add("free-nested", "unbound", inspect("None", "Opt[Box[§T]]", box + "\n" + opt));
    add("phantom", "unbound", inspect("Blank", "Phantom[§T]",
        "type Phantom[T] = | Blank | Tag(value: Int)"));
    add("unknown-applied", "unknown-nominal", inspect("None", "Opt[§Missing[Int]]", opt));
    add("applied-primitive", "applied-primitive", inspect("None", "Opt[§Int[Text]]", opt));
    add("free-payload", "unbound", inspect("Empty", undefined, wrap.replace("Choice[B, A]", "Choice[B, §T]")));
    add("payload-arity", "type-arity", inspect("Empty", undefined, wrap.replace("Choice[B, A]", "§Choice[B]")));

    add("unsupported-argument", "syntax", inspect("None", "Opt[Int,§+]", opt));
    add("doubled-comma", "application", inspect("None", "Opt[Int,§,]", opt));
    add("payload-comma", "declaration", inspect("Empty", "Flat",
        opt + "\ntype Flat = | Empty | Full(value: Opt[Int,§,])"));
    add("payload-free", "unbound", inspect("Empty", "Flat",
        opt + "\ntype Flat = | Empty | Full(value: Opt[§T])"));
    add("payload-unknown", "unknown-nominal", inspect("Empty", "Flat",
        opt + "\ntype Flat = | Empty | Full(value: §Missing[Int])"));
    add("binder-primitive", "primitive", inspect("None", "Opt[Text]",
        "type Opt[§Int] = | None | Some(value: Int)"));

    add("cycle", "cycle", inspect("End", "Loop[Int]", "§type Loop[T] = | End | Step(value: Loop[T])"));
    add("mutual", "mutual", inspect("End", "One[Int]",
        "type One[T] = | End | Step(value: Two[T])\n§type Two[U] = | Stop | Next(value: One[U])"));
    add("mixed", "mixed", inspect("End", "Item[Int]",
        "type Slot[T] = { value: Item[T] }\n§type Item[U] = | End | Step(value: Slot[U])"));
    return cases;
}

// The last Opt[Pn] can be implicit, introduced only by substituting Host's
// payload. A repeated Opt[P0] is never another distinct tuple.
function instances(count, implicit) {
    const rows = [opt, "type Host[U] = | Nil | Pack(value: Opt[U])"];
    for (let i = 0; i < count; i++) rows.push("type P" + i + " = { x: Int }");
    const params = ["repeat: Opt[P0]"];
    for (let i = 0; i < count - 1; i++) params.push("v" + i + ": Opt[P" + i + "]");
    const owner = implicit ? "Host" : "Opt";
    const pattern = implicit ? "Pack(Some(x))" : "Some(x)";
    params.push("last: " + owner + "[P" + (count - 1) + "]");
    return rows.join("\n") + "\nfn inspect(" + params.join(", ") + ") -> Int {\n" +
        "    match last { " + pattern + " => { return 0 }, _ => { return 1 }, }\n}\n" + main;
}

export function genericLimits() {
    const cases = [];
    function pair(name, kind, limit, build, token) {
        const id = "generic-" + name + "-";
        cases.push(example(id + limit, "", build(limit)));
        const source = build(limit + 1);
        cases.push(example(id + (limit + 1), kind, source.replace(token, "§" + token)));
    }
    pair("instances", "instances", 8, n => instances(n, false), "type Opt");
    cases.push(example("generic-trailing-repeat", "",
        instances(8, false).replace("repeat: Opt[P0]", "repeat: Opt[P0,]")));
    pair("implicit", "instances", 8, n => instances(n, true), "type Opt");
    pair("record", "instances", 8, n =>
        "type Box[T] = { item: Opt[T] }\n" +
        instances(n, true).replace("Opt[U]", "Box[U]").replace("Pack(Some(x))", "Pack(x)"), "type Opt");
    pair("nested-argument", "instances", 8, n =>
        "type Box[T] = { item: Int }\n" +
        instances(n, true).replace("Opt[U]", "Box[Opt[U]]").replace("Pack(Some(x))", "Pack(x)"), "type Opt");
    pair("binder-nominal", "instances", 8, n =>
        "type U = { item: Int }\n" + instances(n, true), "type Opt");
    cases.push(example("generic-formal-named-opt", "", inspect("Hold(1)", "Host[Int]",
        opt + "\ntype Host[Opt] = | Nil | Hold(item: Opt)")));
    cases.push(example("generic-flat-name", "", inspect("Full(Some)", "Flat",
        opt + "\ntype Flat = | Empty | Full(value: Int)")));
    cases.push(example("generic-trailing-comma", "", inspect("Some(0)", "Opt[Int,]", opt)));
    pair("type-depth", "type-depth", 8, n => {
        // Alternate record owners to stay below either instantiation limit.
        let type = "T";
        for (let i = 0; i < n; i++) type = (i % 2 ? "Cell[" : "Box[") + type + "]";
        return inspect("Buried(v)", "Deep[Int]", box + "\ntype Cell[X] = { item: X }\n" +
            "type Deep[T] = | Shallow | Buried(value: " + type + ")");
    }, "T]]");
    pair("alternatives", "alternatives", 8, n => {
        const side = count => "Hold((" + Array(count).fill("Right(x)").join(" | ") + "))";
        return inspect(side(4) + " | " + side(n - 4));
    }, "match");
    pair("pattern-depth", "depth", 16, n =>
        inspect("(".repeat(n - 3) + "Hold(Right(x))" + ")".repeat(n - 3)), "match");
    return cases;
}

export function genericDiagnostic({ name, kind, at }) {
    if (!kind) return "";
    const messages = {
        type: "E2S233]: pattern does not match its expected type",
        owner: "E2S233]: constructor belongs to another ADT",
        arity: "E2S233]: wrong constructor payload arity",
        constructor: "E2S233]: unknown pattern constructor",
        role: "E2S234]: alternatives must bind the same name, type, field path and mode",
        unbound: "E2S205]: unbound type parameter `T`",
        "unknown-nominal": "E2S207]: unknown nominal type `Missing`",
        "applied-primitive": "E2S233]: invalid constructed pattern type",
        primitive: "E2S233]: pattern type redeclares a primitive",
        syntax: "E2S213]: unsupported payload or field type",
        application: "E2S182]: empty member in type application",
        declaration: "E2S182]: empty member in type declaration",
        cycle: "E2S210]: `Loop` holds itself by value",
        mutual: "E2S211]: mutual by-value ADT cycle through `Two` and `One`",
        mixed: "E2S212]: mixed record/ADT by-value cycle through `Item` and `Slot`",
        instances: "E2S208]: `Opt` has more than 8 instantiations",
        "type-depth": "E2S209]: constructed TypeRef depth above eight",
        alternatives: "E2S235]: alternative count exceeds 8",
        depth: "E2S235]: pattern depth exceeds 16",
    };
    const arities = {
        "generic-bare": "`Opt` expects 1 arguments, got 0",
        "generic-overapplied": "`Opt` expects 1 arguments, got 2",
        "generic-nested-arity": "`Box` expects 1 arguments, got 2",
        "generic-payload-arity": "`Choice` expects 2 arguments, got 1",
    };
    if (kind === "type-arity") {
        assert.ok(Object.hasOwn(arities, name), name);
        return "error[E2S206]: " + arities[name] + " at byte " + at + "\n";
    }
    assert.ok(Object.hasOwn(messages, kind), name);
    return "error[" + messages[kind] + " at byte " + at + "\n";
}
