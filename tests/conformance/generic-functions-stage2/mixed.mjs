// #1931. Mixed units extend the compiler's single-file grammar. The
// standalone generic oracle still only accepts its original function grammar.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const event = "type Event[T,E] = | Next(value: T) | Error(problem: E) | Complete";
const box = "type Box[T] = { v: T }";
const pass = "fn pass[T](take item: T) -> T { return item }";
const main = "fn main() { print(pass[Int](1)) }";
const helper = "fn number() -> Int { let value: Event[Int,Bool] = Next(42) match value { " +
    "Next(v) => { return v }, Error(e) => { return 2 }, Complete => { return 3 }, } return 0 }";
const field = "fn number() -> Int { let b: Box[Int] = Box[Int](v:42) return b.v }";
const call = main.replace("(1)", "(number())");
const point = "type Point = { x: Int }";
const flat = "type Flag = | On | Off";
const identity = "fn Box(x: Int) -> Int { return x }";
const pointField = "fn number() -> Int { let p: Point = Point(x: 42) return p.x }";
const flagMatch = "fn number() -> Int { let f: Flag = On match f { " +
    "On => { return 42 }, Off => { return 0 }, } return 0 }";
const project = "fn number(value: Int) -> Int { let p: Box[Int] = Box[Int](v: value) return p.v }";
const extract = helper.replace("number()", "number(item: Int)").replace("Next(42)", "Next(item)");
const intArg = call.replace("number()", "number(42)");
const word = "fn number(take value: Text) -> Text { let b: Box[Text] = Box[Text](v: value) return b.v }";
const wordArg = 'fn main() { print(pass[Text](number("go"))) }';
const boolArg = intArg.replace("pass[Int]", "pass[Bool]");
const compareField = project.replace("-> Int", "-> Bool").replace("p.v", "p.v > 0");
const compareArm = extract.replace("-> Int", "-> Bool").replace("return v", "return v > 0")
    .replace(/return [023]/g, "return false");
const occupied = "type Marker = | gf_4_pass_Int | gf_4_pass_Intx";
const file = rows => rows.join("\n") + "\n";

function* orders(rows) {
    if (!rows.length) yield [];
    for (const head of rows) {
        for (const suffix of orders(rows.filter(r => r !== head))) yield [head, ...suffix];
    }
}

// Non-integer helpers exercise the concrete result ABI as well as the
// nominal payload. Keep the declared type fixed for the mismatched return.
function* scalarHelpers() {
    for (const [type, value, fallback, out] of [["Bool", "true", "false", "true"], ["Text", '"hi"', '""', "hi"]]) {
        const suffix = type.toLowerCase();
        const head = "fn helper_" + suffix + "() -> " + type + " { ";
        const main = "fn main() { print(pass[" + type + "](helper_" + suffix + "())) }";
        const record = head + "let b: Box[" + type + "] = Box[" + type + "](v: " + value + ") return b.v }";
        // Read Text through the arm borrow and return a fresh value.
        const expression = type === "Text" ? 'x + "!"' : "x";
        const match = head + "let v: Opt[" + type + "] = Some(" + value + ") match v { Some(x) => { return " +
            expression + " }, None => { return " + fallback + " }, } return " + fallback + " }";
        for (const [kind, decl, body, result] of [
            ["box", box, record, "b.v"], ["opt", "type Opt[T] = | None | Some(value: T)", match, fallback],
        ]) {
            const name = kind + "-" + suffix;
            const rows = [decl, "", pass, "", body, "", main];
            const invalid = file(rows).replace("return " + result + " }\n\nfn main", "return 42 }\n\nfn main");
            const at = invalid.indexOf("42");
            assert.ok(at > 0);
            const expected = kind === "opt" && type === "Text" ? out + "!" : out;
            yield { name, rows, out: expected, invalid, at };
        }
    }
}

function positives() {
    const cases = [
        ["event", [event, pass, main], 1],
        ["after", [pass, main, event], 1],
        ["between", [pass, event, main], 1],
        ["record", ["type Box[T] = { value: T }", pass, main], 1],
        ["flat", ["type Flag = | On | Off", pass, main], 1],
        ["field", [pass, box, field, call], 42],
        ["plain-point", [point, pass, pointField, call], 42],
        ["plain-flag", [pass, flagMatch, flat, call], 42],
        ["shared-name", [box, identity, pass, field, call], 42],
        ["record-parameter", [project, pass, box, intArg], 42],
        ["adt-parameter", [pass, event, extract, intArg], 42],
        ["text-parameter", [box, pass, word, wordArg], "go"],
        ["grouped-field", [box, pass, field.replace("b.v", "(b.v)"), call], 42],
        ["field-sum", [box, pass, field.replace("b.v", "b.v + 1"), call], 43],
        ["signed-arm", [event, pass, helper.replace("Next(42)", "Complete").replace("return 3", "return -1"), call], -1],
        ["compare-field", [pass, box, compareField, boolArg], "true"],
        ["compare-payload", [event, pass, compareArm, boolArg.replace("42", "0")], "false"],
        ["occupied", [pass, occupied, box, field, call], 42],
        ["shared-template", [box, occupied, pass, field,
            "fn flag() -> Bool { let b: Box[Bool] = Box[Bool](v: true) return b.v }",
            'fn word() -> Text { let b: Box[Text] = Box[Text](v: "hi") return b.v }',
            "fn main() { print(pass[Int](number())) print(pass[Bool](flag())) " +
            "print(pass[Text](word())) print(pass[Int](9)) }"], "42\ntrue\nhi\n9"],
        ["forward-record", ["type Parent[T] = { v: Box[T] }", pass, box, main], 1],
        ["forward-adt", ["type Parent = | Start | End(v: Box[Int])", pass, box, main], 1],
        ["trivia", ["# 宣言", event, "# type Unused[A] = | No | Yes", pass, helper, call], 42],
        ["label", [pass, box.replace("v:", "print:"), field.replace("v:", "print:").replace("b.v", "b.print"), call], 42],
        ["binding", [pass, event, helper.replace("Next(v)", "Next(print)").replace("return v", "return print"), call], 42],
        ["shadow", [pass, event, helper.replace("Next(v)", "Next(pass)").replace("return v", "return pass"), call], 42],
    ];
    for (const { name, rows, out } of scalarHelpers()) cases.push([name, rows, out]);
    let order = 0;
    for (const rows of orders([event, helper, pass, call])) cases.push(["order-" + order++, rows, 42]);
    assert.equal(order, 24);
    return cases;
}

function refusals(corpus) {
    const notScalar = "E2S82]: nominal helper result does not match its signature at bytes ";
    const cases = [
        ["record-parameter-type", [box, pass, project.replace("value: Int", "value: Text"), intArg.replace("42", '"x"')],
            "E2S32]: record field `v` expects Int, got Text at byte 131"],
        ["adt-parameter-type", [event, pass, extract.replace("item: Int", "item: Text"), intArg.replace("42", '"x"')],
            "E2S32]: concrete enum payload must be one Int expression at byte 177"],
        ["bad-helper-argument", [pass, point, box, project, intArg.replace("42", "true")],
            "E2S82]: argument 1 to `number` has type `Bool`; expected `Int` after substitution `-`; " +
            "declaration at bytes 93..173 at bytes 209..213"],
        ["nested-call", [box, pass, project.replace("v: value", "v: pass[Int](value)"), intArg],
            "E2S84]: a nominal helper cannot call another function at bytes 130..134"],
        ["named-call", [box, pass, identity, field.replace("v:42", "v:Box(42)"), call],
            "E2S84]: a nominal helper cannot call another function at bytes 154..157"],
        ["argument-moved", [box, pass, word,
            "fn duplicate(take s: Text) -> Text { let t: Text = number(s) return s }", wordArg],
            "E2S123]: `s` was moved by `take` and cannot be used again at bytes 227..228; moved by `take` at bytes 217..218"],
        ["invalid-sum", [box, pass, field.replace("b.v", "b.v + true"), call],
            "E2S84]: expected a scalar, payload or field in a nominal helper at bytes 130..131"],
        ["invalid-field", [point, pass, pointField.replace("p.x", "p.y"), call], notScalar + "126..129"],
        ["unknown-flat", [flat, pass, flagMatch.replace("= On", "= Unknown"), call],
            "E2S32]: constructor `Unknown` does not belong to enum `Flag` at byte 104"],
        ["compare-wrong-type", [pass, box, compareField.replace("-> Bool", "-> Int"), intArg],
            notScalar + "144..151"],
        ["compare-invalid", [event, pass, compareArm.replace("> 0", "> true"), boolArg],
            "E2S84]: expected a scalar, payload or field in a nominal helper at bytes 217..218"],
        ["argument", [event, pass, main.replace("(1)", "(true)")],
            "E2S82]: argument 1 to `pass` has type `Bool`; expected `Int` after substitution `T -> Int`; " +
            "declaration at bytes 66..111 at bytes 140..144"],
        ["idle", [pass, event, "fn idle[T](v:T)->T { return 1 }", main],
            "E2S82]: returned expression has type `Int`; expected `T` after explicit generic substitution at bytes 133..141"],
        ["duplicate-adt", [pass, event, event, main], "E2S215]: duplicate type declaration `Event` at byte 112"],
        ["duplicate-record", [pass, box, box, main], "E2S32]: duplicate nominal aggregate type `Box` at byte 69"],
        ["binder", [pass, event.replace("T,E", "T,T"), main], "E2S204]: duplicate type parameter `T` at byte 59"],
        ["free", [pass, event.replace("value: T", "value: V"), main], "E2S205]: unbound type parameter `V` at byte 78"],
        ["field-type", [pass, box.replace("v: T", "v: Missing"), main],
            "E2S194]: unbound type parameter `Missing` at byte 65"],
        ["ctor", [pass, event.replace("Next", "Error"), main], "E2S216]: duplicate constructor `Error` at byte 84"],
        ["apply-type", [pass, event.replace("value: T", "value: Int[Bool]"), main],
            "E2S213]: type does not take arguments at byte 78"],
        ["apply-binder", ["type Event[T,E] = | First | Second(v: T[Int])", pass, main],
            "E2S213]: type does not take arguments at byte 38"],
        ["malformed", [pass, "type X[T] = ", main], "E2S84]: malformed type declaration at bytes 46..50"],
        ["cycle", [pass, "type Box[T] = { v: Box[T] }", main], "E2S199]: `Box` holds itself by value at byte 46"],
        ["mutual", [pass, "type Box[T] = { v: Back[T] } type Back[T] = { v: Box[T] }", main],
            "E2S200]: mutual by-value cycle through `Back` and `Box` at byte 75"],
        ["payload", [pass, event, helper.replace("Next(42)", "Next(true)"), call],
            "E2S32]: concrete enum payload must be one Int expression at byte 167"],
        ["result", [helper.replace("return v", "return true"), pass, event, call], notScalar + "93..97"],
        ["unused-helper", [pass, event, helper.replace("return v", "return true"), main], notScalar + "205..209"],
        ["field", [pass, box, field.replace("b.v", "b.missing"), call], notScalar + "130..139"],
        ["aggregate", [pass, event, helper.replace("return v", "return value"), call], notScalar + "205..210"],
        ["void", [pass, box, field.replace("return b.v", "return print(0)"), call],
            "E2S84]: expected a scalar, payload or field in a nominal helper at bytes 130..135"],
        ["scope", [pass, event, helper.replace("return 0", "return v"), call],
            "E2S35]: binding `v` is outside its lexical scope at byte 271; declaration at byte 190"],
        ["missing", [pass, event, helper.replace(", Complete => { return 3 }", ""), call],
            "E2S25]: non-exhaustive enum `Event[Int,Bool]` match; missing constructors `Complete` at byte 171"],
        ["hidden", [pass, event, helper.replace("Next(42)", "Next(pass[Int](42))"), call],
            "E2S84]: a nominal helper cannot call another function at bytes 167..171"],
        ["unknown", [pass, box, field.replace("v:42", "v:other()"), call], "E2S16]: unknown Core function `other` at byte 119"],
        ["unused", [pass, box, field.replace("b.v", "10"), call],
            "E2S84]: expected a field read or match on the nominal local at bytes 94..95"],
    ].map(([name, rows, diagnostic]) => [name, file(rows), "error[" + diagnostic + "\n"]);
    for (const { name, invalid, at } of scalarHelpers()) {
        cases.push([name, invalid, "error[" + notScalar + at + ".." + (at + 2) + "\n"]);
    }
    // Appending a declaration must preserve both use and declaration offsets.
    for (const name of ["mode-reuse", "mode-borrow-label", "mode-edit", "missing_type_arguments",
        "mixed-cycle", "nine-tuples", "nine-deep", "expression-65"]) {
        const row = corpus.find(r => r.name === name);
        assert.ok(row?.diagnostic, name);
        cases.push([name, row.source + "\n" + event + "\n", row.diagnostic]);
    }
    return cases;
}

function checkDeclarations(rows, artifacts) {
    const [c, ir, tokens] = artifacts.map(bytes => bytes.toString());
    const types = new Set(Array.from(file(rows).matchAll(/print\(pass\[(Int|Bool|Text)\]/g), m => m[1]));
    const abi = { Int: "int64_t", Bool: "bool", Text: "const char \\*" };
    assert.ok(types.size > 0);
    const expected = [];
    for (const type of types) {
        const name = "gf_4_pass_" + type + (type === "Int" && rows.includes(occupied) ? "xx" : "");
        expected.push("function|" + name + "|");
        const definition = new RegExp("^static " + abi[type] + " kofun_fn_" + name + "\\([^)]*\\) \\{", "gm");
        assert.equal(c.match(definition)?.length, 1, name);
    }
    assert.deepEqual(ir.match(/^function\|gf_4_pass_\w+\|/gm)?.sort(), expected.sort());
    for (const row of rows.filter(line => line.startsWith("type "))) {
        const type = row.match(/^type (\w+)/)[1];
        const kind = row.includes("{") ? "record" : "type";
        const declarations = ir.split("\n").filter(line => line.startsWith(kind + "|" + type + "|"));
        assert.equal(declarations.length, 1, row);
        const [, , , start, end] = declarations[0].split("|").map(Number);
        assert.equal(end - start, Buffer.byteLength(row), row);
        assert.ok(tokens.includes("\nkeyword|" + start + "|" + (start + 4) + "|"), row);
        assert.ok(tokens.includes("\nidentifier|" + (start + 5) + "|" + (start + 5 + type.length) + "|"), row);
    }
}

export function checkMixed({ corpus, local, run, execute, tools, compileHosted, scopeHosted }) {
    const accepted = positives(), rejected = refusals(corpus);
    const roots = [local("original"), local("remapped")];
    for (const root of roots) fs.mkdirSync(root);
    const prior = Buffer.from("prior output\n");
    function check(name, source, diagnostic, rows, expected) {
        let baseline;
        for (const root of roots) {
            const base = path.join(root, name);
            const input = base + ".kofun";
            const outputs = [".c", ".ir", ".tokens"].map(ext => base + ext);
            const args = [input, ...outputs];
            fs.writeFileSync(input, source);
            const status = diagnostic ? 1 : 0;
            for (const tool of tools) {
                const label = name + " " + tool;
                for (const output of outputs) {
                    if (root === roots[1]) fs.writeFileSync(output, prior);
                    else fs.rmSync(output, { force: true });
                }
                const message = tool === "--hosted" ? compileHosted(args, status)
                    : run(tool, ["--compile-outcome", ...args], status);
                assert.equal(message, diagnostic || outputs[0] + "\n", label);
                const artifacts = outputs.map(output => fs.existsSync(output) ? fs.readFileSync(output) : null);
                if (diagnostic) {
                    assert.deepEqual(artifacts[0], root === roots[1] ? prior : null, label + " rejected C");
                } else {
                    assert.ok(artifacts.every(bytes => bytes?.length && !bytes.equals(prior)), label);
                    if (!baseline) checkDeclarations(rows, artifacts);
                    const binder = Buffer.byteLength(source.slice(0, source.indexOf(pass) + "fn pass".length));
                    const scope = [input, base + ".scope"];
                    fs.writeFileSync(scope[1], prior);
                    const refusal = tool === "--hosted" ? scopeHosted(scope, 1) :
                        run(tool, ["--emit-scope-hir", ...scope], 1);
                    assert.equal(refusal, "error[E2S175]: scope HIR cannot project generic function declarations at byte " +
                        binder + "\n", label);
                    assert.deepEqual(fs.readFileSync(scope[1]), prior);
                }
                assert.equal(fs.readFileSync(input, "utf8"), source);
                // Compare all checkpoints across implementations. Old output
                // slots differ between the two roots for a failed transaction.
                if (baseline) assert.deepEqual(artifacts, baseline, label + " C, IR and tokens");
                baseline = artifacts;
            }
            if (diagnostic) baseline = undefined;
        }
        if (!diagnostic) execute(path.join(roots[0], name + ".c"), expected + "\n");
    }

    for (const [name, rows, expected] of accepted) check("ok-" + name, file(rows), "", rows, expected);
    for (const [name, source, diagnostic] of rejected) check("bad-" + name, source, diagnostic);
    console.log("PASS: mixed type declarations and generic calls, " + accepted.length +
        " strict C11 programs and " + rejected.length + " exact refusals, repeated at two paths");
}
