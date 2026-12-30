import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";
import * as ids from "./ids.mjs";
import { legacyProjection, positiveCases } from "./oracle.mjs";
import { productionProjection } from "./projection.mjs";
import { malformed, malformedLimits } from "./malformed.mjs";
import { purityCases } from "./purity.mjs";

const local = name => path.join(process.argv[2], name);
const read = file => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
const seeds = ["seed-O0", "seed-O2"];
const logical = "unit.kofun";
let printed = "";
const host = loadCompiler({
    print(value) { printed += text(value) + "\n"; },
    validate(source) {
        const file = local("validate.kofun");
        fs.writeFileSync(file, Buffer.from(source, "latin1"));
        return bytes(run("seed-O0", ["--validate", file], 0).trimEnd());
    },
});
function run(seed, args, status) {
    const result = spawnSync(local(seed), args, { encoding: "utf8", maxBuffer: 8 << 20 });
    if (result.error) throw result.error;
    assert.equal(result.status, status, [seed, ...args, result.stdout, result.stderr].join("\n"));
    assert.equal(result.stderr, "");
    return result.stdout;
}

function boundary(source) {
    const head = /^(?:foreign )?(trait|impl) /m.exec(source);
    assert.ok(head);
    const start = Buffer.byteLength(source.slice(0, head.index + head[0].indexOf(head[1])));
    return "error[E2S244]: trait HIR checked. Dictionary lowering to C is unsupported at bytes " +
        start + ".." + (start + head[1].length) + "\n";
}

// Compile these library examples independently. Errors precede E2S244.
// Without an executable entrypoint they must leave all three files absent.
function compile(input, sample, failure) {
    const { source, primary, related, kind } = sample;
    const paths = [".c", ".ir", ".tokens"].map(ext => input + ext);
    const args = [input, ...paths];
    const wanted = failure || boundary(source);
    const status = failure ? 1 : 3;
    for (const seed of seeds) {
        assert.equal(run(seed, ["--compile-outcome", ...args], status), wanted, input);
        for (const file of paths) assert.equal(read(file), null, file);
    }
    printed = "";
    assert.equal(Number(host.compile_file(...args.map(bytes))), status, input);
    assert.equal(printed, wanted, input);

    const api = spawnSync(local("api-driver"), [input], { encoding: "utf8" });
    if (api.error) throw api.error;
    assert.equal(api.status, status, input + "\n" + api.stderr);
    assert.equal(api.stdout, wanted, input);
    const code = /^error\[(\w+)\]/.exec(wanted)[1];
    const span = primary || /at bytes (\d+)\.\.(\d+)/.exec(wanted).slice(1);
    const end = kind === "escape" ? span[0] : span[1];
    let structured = [code, span[0], end].join("|") + "\n";
    if (related) {
        const label = kind === "unsatisfied" ? "required bound" :
            kind === "impure-method" ? "pure requirement declared here" : "declaration";
        structured += ["related", ...related, label].join("|") + "\n";
    }
    assert.equal(api.stderr, structured, input + " diagnostic spans");
    for (const file of paths) assert.equal(read(file), null, file);
}

let compared = 0;
function compare(sample, file = logical) {
    const { name, source, kind } = sample;
    const input = local(name + ".kofun");
    const out = local(name + ".hir");
    const args = [input, out, file];
    fs.writeFileSync(input, source);
    let baseline, failure;
    for (const seed of seeds) {
        fs.rmSync(out, { force: true });
        const diagnostic = run(seed, ["--emit-trait-hir", ...args], kind ? 1 : 0);
        const actual = read(out);
        if (kind) {
            checkDiagnostic(sample, diagnostic, file);
            assert.equal(actual, null, name + " leaked partial HIR");
        } else {
            assert.equal(diagnostic, "", name);
            assert.ok(actual?.startsWith("kofun-trait-hir/v1\n"), name);
        }
        if (failure !== undefined) {
            assert.equal(diagnostic, failure, name + " O0/O2");
            assert.equal(actual, baseline, name + " O0/O2");
        }
        baseline = actual;
        failure = diagnostic;
    }
    fs.rmSync(out, { force: true });
    printed = "";
    const ok = host.emit_trait_hir_file(...args.map(bytes));
    assert.equal(printed, failure, name + " hosted diagnostic");
    assert.equal(Boolean(ok), !kind, name);
    assert.equal(read(out), baseline, name + " hosted HIR");
    if (file === logical) compile(input, sample, failure);
    assert.equal(read(input), source, name + " overwrote its source");
    ++compared;
    return failure || baseline;
}

const groups = new Map();
const cases = positiveCases();
for (const sample of cases) {
    const { name, source, group } = sample;
    const document = compare(sample);
    const ir = local(name + ".legacy");
    assert.equal(run("legacy", [local(name + ".kofun"), ir, local(name + ".legacy.tokens")], 0), "");
    const expected = legacyProjection(read(ir), source);
    const actual = productionProjection(document, source, logical);
    assert.deepEqual(actual, expected, name);
    if (groups.has(group)) assert.deepEqual(actual, groups.get(group), group);
    groups.set(group, actual);
    if (name === "ordered_multi") {
        const path = "src/比較.kofun";
        const remapped = compare({ ...sample, name: "remapped" }, path);
        assert.notEqual(remapped, document);
        assert.deepEqual(productionProjection(remapped, source, path), expected);
        assert.equal(compare({ ...sample, name: "relocated" }), document);
    }
}

const codes = new Map();
function refusals(code, kinds) {
    for (const kind of kinds.split(" ")) codes.set(kind, code);
}
refusals("E2S237", "syntax");
refusals("E2S238", "extra-member call-arity call-argument reserved cyclic-alias return-type body-value");
refusals("E2S239", "unknown-trait missing-bound unknown-method");
refusals("E2S240", "overlap");
refusals("E2S241", "orphan");
refusals("E2S242", "trait-size trait-parameters trait-arity unsupported-impl second-bound recursive-bound explicit-type");
refusals("E2S243", "limit");
refusals("E2S246", "duplicate-trait missing-member duplicate-impl-member wrong-member signature");
refusals("E2S247", "unsatisfied");

function candidate(file, trait, label, request) {
    const [, argument, self] = /^P\[(\w+)\] for (\w+)$/.exec(label);
    const primitive = name => ids.typeRef(file, "builtin:" + name);
    const id = ids.implementation(file, trait, primitive(argument), primitive(self));
    const reason = [];
    if (argument !== request) reason.push("trait argument");
    if (self !== request) reason.push("self type");
    return [id, label + " (" + id + ", mismatched " + reason.join(" and ") + ")"];
}

function checkDiagnostic(sample, diagnostic, file) {
    const { name, kind, rfc, primary, related, requested, source, candidates } = sample;
    const range = primary.join("..");
    if (kind === "impure-method") {
        assert.equal(diagnostic, sample.expected, name);
        return;
    }
    if (kind === "escape") {
        const bad = source.slice(...primary);
        assert.ok(diagnostic.startsWith("error[E2S12]: `" + bad + "` is not a Kofun Text escape"), name);
        assert.ok(diagnostic.endsWith(" at byte " + primary[0] + "\n"), name);
        return;
    }
    if (kind === "empty-parameter" || kind === "empty-argument") {
        const item = kind.split("-")[1];
        assert.equal(diagnostic, "error[E2S182]: " + item + " list has an empty " + item +
            " at this comma at byte " + primary[0] + "\n", name);
        return;
    }
    const code = rfc || codes.get(kind);
    assert.ok(code, kind);
    assert.ok(diagnostic.startsWith("error[" + code + "]: "), name + " " + diagnostic);
    assert.ok(diagnostic.endsWith(" at bytes " + range + "\n"), name + " " + diagnostic);
    assert.equal(diagnostic.split("\n").length, 2, name);
    if (requested) assert.ok(diagnostic.includes("`" + requested + "`"), name);
    const trait = ids.symbol(file, "local", "trait", "P");
    if (rfc === "E370") {
        const method = /fn ([^(]+)\(/u.exec(source)[1];
        const declarations = [related, primary].map((span, i) =>
            ids.method(trait, i, method) + "@" + span.join("..")).sort();
        assert.equal(diagnostic, "error[E370]: duplicate value member `" + method +
            "` of `P` (" + trait + "). Declarations " + declarations.join(", ") +
            ". Rename one member at bytes " + range + "\n", name);
    } else if (related && !candidates) {
        assert.ok(diagnostic.includes(" at bytes " + related.join("..") + " "), name + " " + diagnostic);
    }
    if (kind === "unknown-method") {
        assert.ok(diagnostic.includes("unknown value member `missing` of `P` (" + trait + ")"), name);
    }
    if (kind === "overlap") {
        assert.ok(diagnostic.includes(candidate(file, trait, requested, "Int")[0]), name);
    }
    if (candidates) {
        const target = requested.split(" for ")[1];
        const sorted = candidates.map(label => candidate(file, trait, label, target)).sort();
        const list = sorted.map(([, message]) => message).join(", ") || "none";
        assert.equal(diagnostic, "error[E2S247]: unsatisfied bound `" + requested +
            "` required by `test` at bytes " + related.join("..") +
            ". Candidates " + list + " at bytes " + range + "\n", name);
    }
}

for (const sample of purityCases()) compare(sample);

const failures = new Map();
for (const sample of [...malformed(), ...malformedLimits()]) failures.set(sample.name, compare(sample));
assert.equal(failures.get("candidates"), failures.get("reordered"));

// A value parameter can share a name with a trait. The qualifier uses the
// type namespace, while the argument uses the value namespace.
const predicate = "trait P[T] { fn ok(x: T,) -> Bool }\n";
const bounded = "fn test[X: P[X]](P: X,) -> Bool { return P.ok(P,) }\n";
const definition = (arg, self) =>
    `impl P[${arg}] for ${self} { fn ok(v: ${arg}) -> Bool { return true } }\n`;
const owner = ids.symbol(logical, "local", "trait", "P");
const bool = ids.typeRef(logical, "builtin:Bool");
const chosen = ids.implementation(logical, owner, bool, bool);
const rows = (data, kind) => data.trimEnd().split("\n").map(line => line.split("|")).filter(row => row[0] === kind);
const declarations = [predicate, bounded, definition("Bool", "Int"), definition("Int", "Bool"),
    definition("B", "Flag"), "type Flag = Bool\n", "type B = Flag\n", "type A = B\n"];
const nested = "fn nested(x: A) -> Flag { return " + "test[A](".repeat(16) + "x" + ")".repeat(16) + " }\n";
for (const [name, sequence] of [["ordered", declarations], ["reversed", [...declarations].reverse()]]) {
    const data = compare({ name: "alias-" + name, source: sequence.join("") + nested });
    assert.equal(rows(data, "implementation").length, 3);
    assert.equal(rows(data, "method-call").length, 1);
    const calls = rows(data, "call");
    assert.equal(calls.length, 16);
    for (const call of calls) {
        assert.equal(call[3], bool);
        assert.equal(call[6], chosen);
        assert.equal(call[7], ids.dictionary(chosen));
    }
    for (const row of rows(data, "type")) assert.deepEqual(row.slice(2), ["foreign", "Bool", bool]);
}
const foreign = compare({ name: "foreign-alias", source: predicate + "foreign type F\ntype A = F\n" });
const foreignType = ids.typeRef(logical, "nominal:foreign:F");
assert.deepEqual(rows(foreign, "type")[1], ["type", "A", "foreign", "F", foreignType]);

const largest = "9_223_372_036_854_775_807";
const identity = compare({ name: "int-limit", source:
    "trait P[T] { fn id(x: T) -> T }\n" +
    "impl P[Int] for Int { fn id(x: Int) -> Int { return " + largest + " } }\n" +
    "fn test[T: P[T]](x: T) -> T { return P.id(x) }\n" +
    "fn run() -> Int { return test[Int](" + largest + ") }\n" });
assert.equal(rows(identity, "call").length, 1);

const valid = cases[0].source;
const base = local("preserve.kofun");
const alias = local("alias.kofun");
const saved = local("keep.hir");
fs.writeFileSync(base, valid);
fs.linkSync(base, alias);
fs.writeFileSync(saved, "previous\n");
function protect(input, out, file, expected) {
    const args = [input, out, file];
    for (const seed of seeds) assert.equal(run(seed, ["--emit-trait-hir", ...args], 1), expected);
    printed = "";
    assert.equal(Boolean(host.emit_trait_hir_file(...args.map(bytes))), false);
    assert.equal(printed, expected);
    assert.equal(read(base), valid);
    assert.equal(read(alias), valid);
    assert.equal(read(saved), "previous\n");
}
for (const out of [base, alias]) {
    protect(base, out, logical, "error[E2S245]: trait HIR input and output must be distinct\n");
}
for (const file of ["", "/traits", "src/../traits", "x".repeat(4097)]) {
    protect(base, saved, file, "error[E2S245]: trait HIR logical path must be canonical relative UTF-8 (1..4096 bytes)\n");
}
protect(local("overlap.kofun"), saved, logical, failures.get("overlap"));

// These spellings have long been legal ordinary identifiers. Neither a
// comment nor a generic record application introduces a trait declaration.
const ordinary = local("ordinary.kofun");
fs.writeFileSync(ordinary, [
    "# trait P[T] { }",
    "type impl[T] = { value: T, }",
    "fn trait(read box: impl[Int]) -> Int { return box.value }",
    "fn main() -> Int { let x: impl[Int] = impl[Int](value: 5) return trait(x) }",
    "",
].join("\n"));
const outputs = [".c", ".ir", ".tokens"].map(ext => ordinary + ext);
const plain = [ordinary, ...outputs];
let artifacts;
for (const seed of seeds) {
    assert.equal(run(seed, ["--compile-outcome", ...plain], 0), outputs[0] + "\n");
    const actual = outputs.map(read);
    assert.ok(actual.every(Boolean));
    if (artifacts) assert.deepEqual(actual, artifacts);
    artifacts = actual;
    for (const file of outputs) fs.unlinkSync(file);
}
printed = "";
assert.equal(Number(host.compile_file(...plain.map(bytes))), 0);
assert.deepEqual(outputs.map(read), artifacts);
console.log("PASS: " + compared + " production trait HIR inputs and " + cases.length + " legacy comparisons");
