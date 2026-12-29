// #1878. Prepare the same oracle inputs for a checkout or a target machine.
import { closureCases } from "./closure.mjs";
import { modeCases } from "./modes.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const reference = path.resolve(here, "../generics");
const [work, oracleBinary] = process.argv.slice(2);
assert.ok(work && oracleBinary, "usage: node cases.mjs WORK ORACLE");
const corpus = [];
const read = file => fs.readFileSync(file, "utf8");
const local = name => path.join(work, name);
const stem = file => path.basename(file, ".kofun");
function variant(name, source) {
    const file = local(name + ".kofun");
    fs.writeFileSync(file, source);
    return file;
}

function oracle(file, rejection = false) {
    const ir = local(stem(file) + ".oracle.ir");
    const { error, status, stdout: output, stderr } = spawnSync(oracleBinary, [file, ir, ir + ".tokens"], { encoding: "utf8" });
    if (error) throw error;
    assert.equal(status, rejection ? 1 : 0, file + "\n" + output + stderr);
    assert.equal(stderr, "", file);
    if (rejection) return output;
    assert.equal(output, "", file);
    return read(ir);
}

function accepted(file, expected, golden) {
    const ir = oracle(file);
    if (golden) assert.equal(ir, read(golden), "the standalone oracle changed");
    corpus.push({ name: stem(file), source: read(file), ir, expected });
}

function refused(file, diagnostic) {
    assert.match(diagnostic, /^error\[E2S8[0-4]\]: .* at bytes \d+\.\.\d+\n$/);
    // The sidecar's fallback text has 160 bytes including the NUL. Omit
    // the oracle's trailing advice, retaining the type facts and all ranges.
    const compact = diagnostic.replace(
        /; (?:pass exactly \d+ before the value arguments|change the explicit type argument or value|change the annotation or explicit type argument|recursive generic calls are unsupported in this frontend slice)(?= at bytes \d+\.\.\d+\n$)/, "");
    assert.ok(Buffer.byteLength(compact) <= 160, file);
    assert.deepEqual(compact.match(/E2S\d+|\d+\.\.\d+/g), diagnostic.match(/E2S\d+|\d+\.\.\d+/g));
    corpus.push({ name: stem(file), source: read(file), diagnostic: compact });
}

const original = path.join(reference, "positive.kofun");
const source = read(original);
const expected = "42\ntrue\nready\n7\n";
accepted(original, expected, path.join(reference, "positive.ir"));
const declarations = source.trimEnd().split(/\n\n(?=fn )/);
assert.equal(declarations.length, 4);
accepted(variant("reordered", declarations.reverse().join("\n\n") + "\n"), expected);
const reuse = source.replace("    print(answer)", "    let again: Int = identity[Int](91)\n    print(again)\n    print(answer)");
accepted(variant("reuse", reuse), "91\n" + expected);
accepted(path.join(here, "tuples.kofun"), "9\nfalse\ntrue\nsame prefix\nend\n");

// Reserve the ordinary spelling twice. Generated names must avoid both
// user declarations, including the one with the first escape suffix.
const collision = `fn identity[T](value: T) -> T { return value }
fn gf_8_identity_Int(value: Int) -> Int { return 73 }
fn gf_8_identity_Intx(value: Int) -> Int { return 89 }
fn main() {
    # gf_8_identity_Intxx in trivia or a literal does not reserve a symbol.
    let example: Text = "identity[Int](6) gf_8_identity_Intxx"
    let plain: Int = gf_8_identity_Int(1)
    let escaped: Int = gf_8_identity_Intx(2)
    let concrete: Int = identity[Int](4)
    print(plain)
    print(escaped)
    print(concrete)
    print(example)
}
`;
accepted(variant("collision", collision), "73\n89\n4\nidentity[Int](6) gf_8_identity_Intxx\n");

// A call inside an ordinary caller's value argument needs no discovery in
// a generic body. The value named T must survive substitution of its type.
const nestedArgument = `fn id[T](value: T) -> T { return value }
fn inner[T](T: T) -> T { let result: T = T;return result }
fn main() {
    let nested: Bool = id[Bool](inner[Bool](true));print(nested);print(false);print(true)
}
`;
accepted(variant("nested-argument", nestedArgument), "true\nfalse\ntrue\n");

// Explicit and implicit Void are interchangeable. A checked, uncalled
// helper may also contain an application and must never run at startup.
const unit = `fn id[T](value: T) -> T { return value }
fn plain(x: Int) { print(id[Int](x)) }
fn annotated(x: Bool) -> Void { print(id[Bool](x)) }
fn main() -> Void { print(id[Text]("only main")) }
`;
accepted(variant("void-callers", unit), "only main\n");

// There are 13 committed refusals in the oracle directory. Derive a further
// one from the positive program to exercise substitution at argument two.
const refusals = fs.readdirSync(reference).filter(name => name.endsWith(".stderr")).sort();
assert.ok(refusals.length >= 13, "standalone refusal fixtures disappeared");
for (const name of refusals) {
    const file = path.join(reference, name.replace(/\.stderr$/, ".kofun"));
    const diagnostic = read(path.join(reference, name));
    assert.equal(oracle(file, true), diagnostic, name + " standalone oracle");
    refused(file, diagnostic);
    const shifted = variant("shifted-" + stem(file), "# shift both use and declaration spans\n" + read(file));
    refused(shifted, oracle(shifted, true));
}
const second = variant("second-argument", source.replace("7, false", "7, 19"));
const mismatch = oracle(second, true);
assert.match(mismatch, /^error\[E2S82\]: argument 2 /);
refused(second, mismatch);
const unused = variant("unused-invalid", "fn invalid[T](value: T) -> T { return 7 }\nfn main() { print(42) }\n");
const invalid = oracle(unused, true);
assert.match(invalid, /^error\[E2S82\]: returned expression /);
refused(unused, invalid);

const nested = path.join(here, "nested.kofun");
assert.match(oracle(nested), /^call\|caller=function:outer\|callee=function:inner\|/m);
accepted(nested, "42\n");
closureCases({ accepted, refused, variant, oracle });
modeCases({ corpus, variant, oracle });
const moved = corpus.find(row => row.name === "mode-reuse");
assert.equal(moved.source, read(path.join(here, "moved.kofun")));
assert.equal(moved.diagnostic, read(path.join(here, "moved.stderr")));
const edit = path.resolve(here, "../../diagnostics/stage2/e2s175_generic_function_binder");
corpus.push({ name: "mode-edit", source: read(edit + ".kofun"), diagnostic: read(edit + ".stderr") });

// Statement calls resolve in the original lexical scope. A previous
// specialization changes the length of the generated program, while an
// unused template has no emitted body to diagnose at all.
function boundPrint(name, source, golden) {
    const at = source.indexOf("print(");
    assert.ok(at >= 0);
    const byte = Buffer.byteLength(source.slice(0, at));
    const diagnostic = "error[E2S16]: `print` is a local binding that is not callable at byte " + byte + "\n";
    if (golden) assert.equal(diagnostic, read(golden));
    corpus.push({ name, source, diagnostic });
}
boundPrint("bound_print", read(path.join(here, "bound_print.kofun")), path.join(here, "bound_print.stderr"));
boundPrint("bound-print-local",
    "fn id[T](x: T) -> T { return x }\nfn main() { let print: Int = id[Int](1); print(2) }\n");
boundPrint("bound-print-unused",
    "fn unused[T](print: T) { print(1) }\nfn main() { print(2) }\n");
const ordinary = "fn id[T](x: T) -> T { return x }\nfn main() { while true {} }\n";
const at = ordinary.indexOf("while");
refused(variant("ordinary-statement", ordinary),
    "error[E2S84]: unsupported statement `while` in function `main` at bytes " + at + ".." + (at + 5) + "\n");

fs.writeFileSync(local("cases.json"), JSON.stringify(corpus) + "\n");
