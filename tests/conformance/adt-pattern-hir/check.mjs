import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";
import { expected, ownerId } from "./expected.mjs";
import { checkOutput, withCalls } from "./execute.mjs";
import { budget, genericSubject, refusals } from "./refusals.mjs";
import { genericCases, checkGeneric } from "./generic.mjs";
import { genericDiagnostic, genericLimits, genericRefusals } from "./generic-refusals.mjs";
import { constructedTypeId, declarationTypeId, primitiveTypeId } from "../../../spec/generic-adt-hir-v1/model.mjs";
import { limitCases } from "./limits.mjs";

const directory = process.argv[2];
const seeds = ["seed-O0", "seed-O2"];
const local = name => path.join(directory, name);
const logical = "src/arms.kofun";
const nested = fs.readFileSync(new URL("./nested.kofun", import.meta.url), "utf8");
let printed = "";
const host = loadCompiler({
    print(value) { printed += text(value) + "\n"; },
    validate(source) {
        const file = local("validate.kofun");
        fs.writeFileSync(file, Buffer.from(source, "latin1"));
        return bytes(run("seed-O0", ["--validate", file], 0).trimEnd());
    },
});
const read = file => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
function run(seed, args, status) {
    const result = spawnSync(local(seed), args, { encoding: "utf8", maxBuffer: 4 << 20 });
    if (result.error) throw result.error;
    assert.equal(result.status, status, [seed, ...args, result.stdout, result.stderr].join("\n"));
    assert.equal(result.stderr, "");
    return result.stdout;
}

let checked = 0;
function compare({ name, source, diagnostic = "", file = logical, small = false }) {
    const input = local(name + ".kofun");
    const out = local(name + ".hir");
    fs.writeFileSync(input, source);
    let baseline;
    for (const seed of small ? ["small"] : seeds) {
        fs.rmSync(out, { force: true });
        const args = ["--emit-adt-pattern-hir", input, out, file];
        assert.equal(run(seed, args, diagnostic ? 1 : 0), diagnostic, name);
        const actual = read(out);
        if (diagnostic) assert.equal(actual, null, name + " published a partial document");
        else assert.ok(actual?.startsWith("kofun-adt-pattern-hir/v1\n"), name);
        if (baseline !== undefined) assert.equal(actual, baseline, name + " O0/O2");
        baseline = actual;
    }
    fs.rmSync(out, { force: true });
    if (small) {
        const result = text(host.adt_pattern_document(bytes(source), bytes(file), 3n));
        assert.equal(diagnostic || baseline, diagnostic ? result + "\n" : result, name);
    } else {
        printed = "";
        const ok = host.emit_adt_pattern_hir_file(...[input, out, file].map(bytes));
        assert.equal(printed, diagnostic, name + " hosted diagnostic");
        assert.equal(Boolean(ok), !diagnostic, name);
        assert.equal(read(out), baseline, name + " hosted HIR");
    }
    assert.equal(read(input), source, name + " overwrote its source");
    assert.equal(read(local(name + ".c")), null, name + " emitted C");
    ++checked;
    return baseline;
}

function exact(name, source, file = logical, item = "item", present = "Present") {
    const document = compare({ name, source, file });
    assert.equal(document, expected(source, file, item, present), name + " nominal IDs, roles and spans");
    return document;
}

const positive = exact("nested", nested);
// Existing syntax tree node numbers are compilation-wide. The production
// numbers restart at each arm and must still identify the same byte spans.
const tree = local("nested.patterns");
assert.equal(run("seed-O2", ["--parse-patterns", local("nested.kofun"), tree], 0), "");
const records = document => document.trimEnd().split("\n").map(line => line.split("|"));
const syntax = records(read(tree)).filter(row => row[0] === "node");
let base = 0, total = 0;
const ordinal = id => Number(id.split(".p").at(-1));
for (const row of records(positive)) {
    if (row[0] === "arm") {
        base = total;
        total += 1 + ordinal(row[2]);
    }
    if (row[0] === "node") {
        const old = syntax.find(node => Number(node[1]) === base + ordinal(row[1]));
        assert.deepEqual(old.slice(3, 5), row.slice(10, 12), "syntax span of " + row[1]);
    }
}
assert.equal(total, syntax.length);
assert.equal(exact("relocated", nested), positive);
// Change only the parameter modes. Access comes from each match expression.
exact("access", nested.replace("read value", "take value").replace("take value: Maybe", "value: Maybe"));
const remapped = exact("remapped", nested, "another/path.kofun");
assert.deepEqual(remapped.split("\n").slice(2), positive.split("\n").slice(2));
const blocks = nested.trimEnd().split("\n\n");
assert.equal(blocks.length, 5);
exact("forward", [blocks[2], blocks[1], blocks[0], blocks[3], blocks[4]].join("\n\n") + "\n");
exact("renamed", nested.replaceAll("item", "current").replaceAll("Present", "Has")
    .replaceAll("value", "arg"), logical, "current", "Has");
exact("unicode", nested.replaceAll("item", "項目"), logical, "項目");
// The outer parameter and the inner Int binding can both start with an
// uppercase letter. The guard and the first arm must use only the latter.
exact("upper-payload", nested.replaceAll("item", "LIMIT"), logical, "LIMIT");

for (const [name, spelling, value] of [
    ["maximum", "9223372036854775807", "9223372036854775807"],
    ["separators", "1_000", "1000"],
]) {
    const source = nested.replace("Present(0)", "Present(" + spelling + ")");
    const rows = records(compare({ name, source }));
    const literal = rows.find(row => row[3] === "int-literal");
    assert.equal(literal[9], value);
    assert.equal(source.slice(Number(literal[10]), Number(literal[11])), spelling);
}

// A leading comment containing "match" must not claim the first lambda arrow.
fs.writeFileSync(local("comment.kofun"), `# match
type Signal = | First | Second
fn main() -> Int {
    let next = value => value + 1
    let signal: Signal = First
    match signal {
        First => { return next(1) },
        Second => { return 0 },
    }
    return 0
}
`);
function ordinary(name, status, error = "") {
    const args = [".kofun", ".c", ".ir", ".tokens"].map(ext => local(name + ext));
    const message = error || args[1] + "\n";
    let baseline;
    for (const seed of [...seeds, "hosted"]) {
        for (const output of args.slice(1)) fs.rmSync(output, { force: true });
        if (seed === "hosted") {
            printed = "";
            assert.equal(Number(host.compile_file(...args.map(bytes))), status);
            assert.equal(printed, message);
        } else {
            assert.equal(run(seed, ["--compile-outcome", ...args], status), message);
        }
        const outputs = args.slice(1).map(read);
        if (status) assert.equal(outputs[0], null);
        else assert.ok(outputs.every(Boolean));
        if (baseline) assert.deepEqual(outputs, baseline, name + " " + seed);
        baseline = outputs;
    }
}
ordinary("comment", 0);
// Projection retains both alternatives. Ordinary checking now rejects the
// second one even when the arm has a guard.
function duplicate(name, source, alternative) {
    const start = source.indexOf(alternative);
    assert.ok(start >= 0);
    ordinary(name, 1, "error[E2S26]: unreachable match alternative at bytes " +
        start + ".." + (start + alternative.length) + "\n");
}
duplicate("nested", nested, "(Wrap(Present(item)))");

// The original generic scrutinee now resolves to a concrete instance.
const simple = records(compare({ name: "generic-subject", source: genericSubject() }));
const opt = declarationTypeId("unit.kofun", "Opt", "adt");
const int = primitiveTypeId("Int");
const optInt = constructedTypeId(opt, [{ tag: "primitive", id: int }]);
assert.equal(simple.find(r => r[0] === "match")[2], optInt);
assert.deepEqual(simple.find(r => r[0] === "binding").slice(2, 6), ["x", int, opt + ".c1:0", "read"]);

// #1995. Both owner tags are zero. Each step still belongs to its own declaration.
const singleSource = `type Inner = | One(item: Int)
type Outer = | Wrap(item: Inner)
fn get(v: Outer) -> Int {
    match v { Wrap(One(x)) => { return x }, }
}
fn main() {}
`;
const single = records(compare({ name: "single-nested", source: singleSource }));
const wrap = declarationTypeId("unit.kofun", "Outer", "adt") + ".c0";
const one = declarationTypeId("unit.kofun", "Inner", "adt") + ".c0";
assert.deepEqual(single.filter(r => r[0] === "node" && r[3] === "constructor").map(r => r[5]), [wrap, one]);
assert.deepEqual(single.find(r => r[0] === "binding").slice(2, 6), ["x", int, wrap + ":0," + one + ":0", "read"]);
compare({ name: "single-malformed", source: singleSource.replace("item: Int", "item:"),
    diagnostic: "error[E2S216]: payload field needs a type at byte 23\n" });
compare({ name: "single-generic",
    source: singleSource.replace("Inner = | One(item: Int)", "Inner[T] = | One(item: T)")
        .replace("item: Inner", "item: Inner[Int]"),
    diagnostic: "error[E2S216]: `Inner` must declare at least two constructors at byte 0\n" });

// Remapping the pattern document changes its file record. Its nominal
// identities still belong to the anonymous unit.
function genericDocument(name) {
    const path = local(name + ".json");
    const args = [local(name + ".kofun"), path, "unit.kofun"];
    assert.equal(run("seed-O2", ["--emit-generic-adt-hir", ...args], 0), "");
    const generic = read(path);
    fs.unlinkSync(path);
    printed = "";
    assert.ok(host.emit_generic_adt_hir_file(...args.map(bytes)));
    assert.equal(printed, "");
    assert.equal(read(path), generic, name);
    return JSON.parse(generic);
}

for (const sample of genericCases()) {
    const { name, source } = sample;
    const document = compare(sample);
    checkGeneric(sample, document, genericDocument(name));
    if (name === "generic-swap") {
        duplicate(name, source, "(Hold(Right(n)))");
        const complete = source.replace(" | (Hold(Right(n)))", "");
        const checks = [
            ["read_one(Hold(Right(13)))", 13], ["read_one(Hold(Right(0)))", 0],
            ["swapped(Hold(Left(29)))", 29], ["swapped(Empty)", 0],
        ];
        fs.writeFileSync(local("general.kofun"), withCalls(complete, checks));
        ordinary("general", 0);
        checkOutput(local("general.c"), checks);
    }
}
// Generic HIR lists written closed terms. Pattern resolution also counts
// the Opt[P7] introduced only by substituting Host[P7]'s payload.
const applications = new Map([
    ["generic-formal-named-opt", 0],
    ["generic-binder-nominal-8", 7],
    ["generic-trailing-repeat", 8],
]);
for (const sample of [...genericRefusals(), ...genericLimits()]) {
    const document = compare({ ...sample, diagnostic: genericDiagnostic(sample) });
    if (applications.has(sample.name)) {
        const { declarations } = genericDocument(sample.name);
        const seen = declarations.find(d => d.name === "Opt").applications;
        const expected = Array.from({ length: applications.get(sample.name) }, (_, i) =>
            constructedTypeId(opt, [{ tag: "nominal", arguments: [],
                id: declarationTypeId("unit.kofun", "P" + i, "record") }]));
        assert.deepEqual(seen.map(a => a.id), expected, sample.name);
        applications.delete(sample.name);
    }
    if (sample.name === "generic-trailing-comma") {
        assert.equal(records(document).find(r => r[0] === "match")[2], optInt);
    }
}
assert.equal(applications.size, 0);

// Compare lexical references, including outer roles used in an inner arm.
// Mark the expected reads in the source so identical spellings cannot hide
// a capture. Each marker gives the owning match and arm in source order.
function scope(name, body, subjects) {
    let source = "";
    let start = 0;
    const owner = ownerId("inspect");
    const uses = [];
    const marked = `type Maybe = | Missing | Present(n: Int)
type Box = | Empty | Wrap(value: Maybe)
fn show(x: Int) -> Int { return x }
fn inspect(left: Maybe, right: Maybe, box: Box) -> Int {
    ${body}
}
fn main() {}
`;
    for (const mark of marked.matchAll(/@(\d+)\.(\d+):(\w+)/g)) {
        source += marked.slice(start, mark.index);
        const at = Buffer.byteLength(source);
        source += mark[3];
        uses.push([owner + ".m" + mark[1] + ".a" + mark[2] + ".b0", at, Buffer.byteLength(source)]);
        start = mark.index + mark[0].length;
    }
    source += marked.slice(start);
    const rows = records(compare({ name, source }));
    const matches = rows.filter(row => row[0] === "match");
    assert.deepEqual(matches.map(row => [row[1], row[4]]),
        subjects.map((binding, i) => [owner + ".m" + i, owner + "." + binding]), name);
    const actual = rows.filter(row => row[0] === "use")
        .map(([, id, from, to]) => [id, Number(from), Number(to)]);
    assert.deepEqual(actual.sort((a, b) => a[1] - b[1]), uses, name);
}
// Only a builtin rounding slot reserves these words. In the guard and
// return they must still resolve to the lexical binding.
for (const word of ["Floor", "HalfUp", "HalfEven", "Ceiling", "TowardZero"]) {
    scope("rounding-" + word, `match left {
        Present(${word}) if @0.0:${word} > 0 => {
            let d: Fixed[2] = Fixed.from_decimal(1.5, ${word})?
            return @0.0:${word}
        },
        _ => { return 0 },
    }`, ["l0"]);
}
for (const word of ["read", "edit"]) {
    scope("local-" + word, `let ${word}: Maybe = left
    match ${word} {
        Present(LIMIT) if @0.0:LIMIT > 0 => { return @0.0:LIMIT },
        _ => { return 0 },
    }`, ["l3"]);
}
scope("enum-initializer", `match box {
        Wrap(x) => {
            let y: Maybe = @0.0:x
            match y { Present(inner) => { return @1.0:inner }, Missing => { return 0 }, }
        },
        Empty => { let y: Maybe = Missing
                   return 0 },
    }`, ["l2", "l3"]);
scope("inferred-initializer", `match box {
        Wrap(x) => {
            let intermediate = @0.0:x
            let alias = (intermediate)
            match alias { Present(n) => { return @1.0:n }, Missing => { return 0 }, }
        },
        Empty => { return 0 },
    }`, ["l2", "l4"]);
scope("inner-subject", `match box {
        Wrap(inner) => {
            match @0.0:inner { Missing => { return 0 },
                Present(x) if show(@1.1:x) > 0 => { return show(@1.1:x) }, }
        },
        Empty => { return 0 },
    }`, ["l2", "m0.a0.b0"]);
scope("shadow", `match left {
        Present(x) => {
            match right { Present(x) if @1.0:x > 0 => { print(@1.0:x) },
                Missing => { print(@0.0:x) }, }
            return @0.0:x
        },
        Missing => { return 0 },
    }`, ["l0", "l1"]);
scope("sequential", `match left { Present(x) => { print(@0.0:x) }, Missing => { print(0) }, }
    match left { Present(x) => { return @1.0:x }, Missing => { return 0 }, }`, ["l0", "l0"]);
scope("local-shadow", `match left { Present(x) => {
        let x: Int = @0.0:x
        return x
    }, _ => { return 0 }, }`, ["l0"]);
scope("lambda", `match left { Present(x) => {
        let next = (x) => x + 1
        let add = fn(y: Int) => y + @0.0:x
        return add(next(@0.0:x))
    }, _ => { return 0 }, }`, ["l0"]);
scope("grouped-value", "return match left { ((Present(x))) => @0.0:x, Missing => 0, }", ["l0"]);
scope("grouped-alternative", "return match left { Present(x) | ((Present(x))) => @0.0:x, _ => 0, }", ["l0"]);

scope("value-guard", "return match left { Present(x) if 1 == @0.0:x => @0.0:x, _ => 0, }", ["l0"]);
scope("parenthesized-guard",
    "return match left { Present(x) if (@0.0:x == @0.0:x) => @0.0:x, _ => 0, }", ["l0"]);
scope("nested-value-shadow", `match left {
        Present(x) => { return match right { Missing => 0, Present(x) => @1.1:x, } },
        Missing => { return 0 },
    }`, ["l0", "l1"]);

for (const sample of refusals()) compare(sample);
compare({ name: "embedded-nul", source: "fn main() {}\0\n",
    diagnostic: "error[EUNICODE002] at line 1, column 13 (byte 12): NUL is forbidden in source\n" });

// A rejected file entry must preserve both its input and a previous HIR,
// even when two different paths name the same physical file.
const original = local("nested.kofun");
const alias = local("alias.kofun");
fs.linkSync(original, alias);
const saved = local("previous.hir");
fs.writeFileSync(saved, positive);
const missing = refusals().find(item => item.name === "unknown-call");
for (const [input, output, file, diagnostic] of [
    [original, original, logical, "error[E2S235]: ADT pattern HIR input and output must be distinct\n"],
    [original, alias, logical, "error[E2S235]: ADT pattern HIR input and output must be distinct\n"],
    [original, saved, "../escape.kofun",
        "error[E2S235]: ADT pattern HIR logical path must be canonical relative UTF-8 (1..4096 bytes)\n"],
    [local(missing.name + ".kofun"), saved, logical, missing.diagnostic],
]) {
    const args = [input, output, file];
    for (const seed of [...seeds, "hosted"]) {
        if (seed === "hosted") {
            printed = "";
            assert.equal(Boolean(host.emit_adt_pattern_hir_file(...args.map(bytes))), false);
            assert.equal(printed, diagnostic);
        } else {
            assert.equal(run(seed, ["--emit-adt-pattern-hir", ...args], 1), diagnostic);
        }
        assert.equal(read(original), nested);
        assert.equal(read(alias), nested);
        assert.equal(read(saved), positive);
        assert.equal(read(local(missing.name + ".kofun")), missing.source);
    }
}

// A real constructor path fixes its payload type, and an arm has just one
// mode. Vary one fact at a time here to catch a key that ignores either.
const bindings = records(positive).filter(row => row[0] === "binding");
const role = name => bindings.find(row => row[2] === name).slice(2, 6);
const key = fields => text(host.adt_pattern_role_key(...fields.map(bytes)));
const item = role("item");
const originalKey = key(item);
for (const [index, replacement] of ["other", role("rest")[1], role("n")[2], "take"].entries()) {
    const changed = [...item];
    changed[index] = replacement;
    assert.notEqual(key(changed), originalKey, "binding key ignored " + ["name", "type", "path", "mode"][index]);
}

// A checker comparing only normalized spellings accepts the same name on
// distinct payload paths. Run that mutation in the actual hosted resolver.
const compiler = fs.readFileSync(new URL("../../../bootstrap/stage2/compiler.kofun", import.meta.url), "utf8");
const nameOnly = compiler.replace(/(fn adt_pattern_role_key\(\s*name: Text,[^{]+\{)[^}]*\}/,
    "$1\n    return name\n}");
assert.notEqual(nameOnly, compiler, "the role-key mutation no longer reaches its target");
const mutant = loadCompiler({ source: nameOnly, validate: () => "" });
for (const name of ["different-path", "different-type"]) {
    const sample = refusals().find(row => row.name === name);
    const mutated = text(mutant.adt_pattern_document(bytes(sample.source), bytes(logical), 65536n));
    assert.ok(mutated.startsWith("kofun-adt-pattern-hir/v1\n"), name + " did not distinguish name-only binding equality");
}

function checkAlternatives(name, document) {
    const rows = records(document);
    const inner = name === "alternatives-inner-8";
    const arm = ownerId("classify") + ".m0.a" + (inner ? 1 : 2);
    const nodes = new Map(rows.filter(row => row[0] === "node").map(row => [row[1], row]));
    const alternatives = rows.filter(row => row[0] === "alternative");
    assert.equal(alternatives.length, inner ? 9 : 10, name + " alternatives in all arms");
    const choices = alternatives.filter(row => row[1].startsWith(arm + ".o"));
    assert.equal(choices.length, 8, name + " alternatives in the or-pattern");
    const order = [3, 4, 5, 6, 7, 0, 1, 2];
    for (const [i, [, id, terminal, binding]] of choices.entries()) {
        assert.equal(id, arm + ".o" + i, name);
        assert.equal(binding, "-", name);
        const node = nodes.get(terminal);
        assert.ok(terminal.startsWith(arm + ".p") && node, name + " missing arm-local terminal");
        assert.equal(node[3], "constructor", name);
        assert.equal(node[5], node[4] + ".c" + (order[i] + (inner ? 0 : 2)), name);
        assert.equal(node[9], "Choice" + order[i], name + " written alternative order");
    }
}

for (const sample of limitCases()) {
    const diagnostic = sample.limit ? budget(sample.limit, sample.at) : "";
    const result = compare({ ...sample, diagnostic });
    if (diagnostic) continue;
    const count = kind => result.split("\n").filter(row => row.startsWith(kind + "|")).length;
    if (sample.name.startsWith("alternatives-")) checkAlternatives(sample.name, result);
    if (sample.name.startsWith("nodes-")) assert.equal(count("node"), sample.name === "nodes-512" ? 512 : 624);
    if (sample.name === "arms-64") assert.equal(count("arm"), 64);
    if (sample.name === "depth-16") assert.equal(count("node"), 17);
}

// Parentheses add a node but no cell. Each alternative contributes its
// own scrutinee column even when the constructor prefix is shared.
for (const [name, arms, cells] of [
    ["three-cells", "None => { return 0 }, Some((x)) => { return x },", 3],
    ["four-cells", "None => { return 0 }, Some(x) => { return x }, _ => { return 1 },", 4],
    ["shared-prefix", "Some(0 | 1) => { return 0 },", 4],
]) {
    const source = "type M = | None | Some(n: Int)\nfn test(v: M) -> Int {\n" +
        "    match v { " + arms + " }\n}\nfn main() {}\n";
    compare({ name, source, small: true,
        diagnostic: cells > 3 ? budget("cells", source.indexOf("match")) : "" });
}
console.log("PASS: " + checked + " pattern HIR sources, original diagnostics, spans, lexical IDs and profile limits");
