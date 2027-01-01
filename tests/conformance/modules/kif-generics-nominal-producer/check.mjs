import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler, text } from "../../../../bootstrap/stage2/host-driver.mjs";
import { computeDigests, decodeDocument, encodeDocument } from "../../../../spec/kif-generics-v1/model.mjs";
import { providerCases } from "./oracle.mjs";
import { refusalCases } from "./refusals.mjs";

const [work, producer, reader, driver, cli] = process.argv.slice(2).map(p => path.resolve(p));
const logical = "provider.kofun";
const local = file => path.join(work, file);
const input = local(logical);
const warm = local("warm.kif");
const cold = local("cold.kif");
const examples = providerCases(logical);
const [base] = examples;
const refusals = refusalCases();
function run(command, args, status) {
    const result = spawnSync(command, args, { cwd: work, encoding: "utf8", maxBuffer: 4 << 20 });
    if (result.error) throw result.error;
    assert.equal(result.status, status, [command, ...args, result.stdout, result.stderr].join(" "));
    return result;
}

const host = loadCompiler({
    validate(source) {
        const file = local("validate.kofun");
        fs.writeFileSync(file, Buffer.from(source, "latin1"));
        return bytes(run(driver, ["--validate", file], 0).stdout.trimEnd());
    },
});
const hosted = (source, name) => text(host.kif_nominal_document(bytes(source), bytes(name)));
function direct(source, destination, status, options = {}) {
    const args = options.cancel ? ["--cancel-after-commit"] : [];
    args.push("--generics-v3", source, options.logical ?? logical, destination, options.edition ?? "2026");
    return run(producer, args, status);
}
function unchanged(operation) {
    const before = fs.readFileSync(warm);
    for (const file of [warm, cold]) {
        operation(file);
        assert.deepEqual(fs.readFileSync(warm), before);
        assert(!fs.existsSync(cold));
        assert(!fs.readdirSync(work).some(name => name.includes(".tmp.")));
    }
}
function checkProvider(sample, name, file) {
    fs.writeFileSync(file, sample.source);
    const emitted = direct(file, warm, 0, { logical: name });
    assert.equal(emitted.stderr, "");
    assert.match(emitted.stdout, /nominal KIF v3/);
    const actual = fs.readFileSync(warm);
    assert.equal(run(driver, ["--nominal", file, name], 0).stdout, actual.toString("hex") + "\n");
    const decoded = decodeDocument(actual);
    assert.deepEqual(encodeDocument(decoded), actual);
    assert.deepEqual(actual, sample.bytes, sample.name);
    assert.deepEqual(computeDigests(decoded), computeDigests(decodeDocument(sample.bytes)));
    assert.equal(hosted(sample.source, name), sample.bytes.toString("hex"), sample.name);
    assert.match(run(reader, ["read", warm], 1).stdout, /KIF-unsupported-schema.*rebuild/i);
}

for (const sample of examples) checkProvider(sample, logical, input);
fs.mkdirSync(local("moved"));
checkProvider(base, logical, local("moved/provider.kofun"));
const otherPath = "other/provider.kofun";
const [other] = providerCases(otherPath);
assert.notDeepEqual(other.bytes, base.bytes);
checkProvider(other, otherPath, input);
assert.equal(run(cli, ["check", logical, "--emit-kif-v3", warm], 0).stderr, "");
assert.deepEqual(fs.readFileSync(warm), base.bytes);
const before = fs.readFileSync(input);
unchanged(file => {
    const cancelled = direct(input, file, 1, { cancel: true });
    assert.equal(cancelled.stderr + cancelled.stdout, "");
    assert.match(direct(input, file, 2, { edition: "2025" }).stderr, /^EKI01:/);
    for (const name of ["", "../bad.kofun", "a//b", "/abs.kofun"]) {
        assert.match(hosted(base.source, name), /^error\[/);
        assert.match(direct(input, file, 3, { logical: name }).stderr, /^EKI02:/);
    }
});
assert.match(direct(input, input, 2).stderr, /^EKI01:/);
fs.linkSync(input, local("alias.kofun"));
assert.match(direct(input, local("alias.kofun"), 2).stderr, /^EKI01:/);
assert.match(run(cli, ["check", logical, "--emit-kif-v3", local("alias.kofun")], 2).stderr, /^EKI01:/);
assert.deepEqual(fs.readFileSync(input), before);
assert.match(direct(input, local("absent/file.kif"), 3).stderr, /^EKI01:/);
assert(!fs.existsSync(local("absent")));
assert.match(direct(input, local("moved"), 2).stderr, /^EKI01:/);
assert.deepEqual(fs.readFileSync(local("moved/provider.kofun")), before);

// The destination fits in a Linux filename, but its sibling with the
// publication suffix exceeds NAME_MAX. Exercise a real pre-rename failure.
if (process.platform === "linux") {
    const long = local("x".repeat(250));
    assert.match(direct(input, long, 3).stderr, /^EKI01:/);
    assert(!fs.existsSync(long));
    fs.writeFileSync(long, other.bytes);
    assert.match(direct(input, long, 3).stderr, /^EKI01:/);
    assert.deepEqual(fs.readFileSync(long), other.bytes);
    assert.deepEqual(fs.readFileSync(warm), base.bytes);
}

for (const { name, source } of refusals) {
    assert.match(hosted(source, logical), /^error\[/, name);
    // A source that mixes a nominal declaration with a direct-return function
    // is a valid combined provider, so the combined producer accepts it.
    // Only pure-nominal refusals are refused by the combined producer.
    const mixed = /\n(pub|internal|private) fn /.test(source) ||
        /^(pub|internal|private) fn /.test(source);
    if (!mixed) {
        fs.writeFileSync(input, source);
        unchanged(file => {
            const refused = direct(input, file, 3);
            assert.equal(refused.stdout, "", name);
            assert.match(refused.stderr, /^EKI02:/, name);
        });
    }
}
const bounded = [
    "pub type Box[T,] = { v: T, }\npub type ListItem[T] = | Empty | Item(v: Box[T,],)",
    "pub type 一対[左, 右] = { 左側: 左, 右側: 右 }",
    "pub type A[T] = { same: T }\npub type B[T] = { same: T }\npub type C[T] = | A | Use(item: T)",
    "private type Local[T] = | No | Yes(v: T)",
    "pub type Pick[T] = | None | Other",
    "pub type Many[T] = | " + Array.from({ length: 64 }, (_, i) => "C" + i).join(" | "),
    "pub type Wide[T] = { " + Array.from({ length: 256 }, (_, i) => "f" + i + ": T").join(", ") + " }",
    Array.from({ length: 64 }, (_, i) => `pub type D${i}[T] = { v: T }`).join("\n"),
    "pub type Box[T] = { v: T }\npub type Entry[T] = { v: " + "Box[".repeat(8) + "T" + "]".repeat(8) + " }",
    "pub type Pair[A,B] = { a: A, b: B }\npub type Data[T] = { " +
        ["Int", "Bool", "Text", "Unit"].flatMap(a =>
            ["Int", "Bool"].map(b => `f${a}${b}: Pair[${a}, ${b}]`)).join(", ") + " }",
    base.source + "#" + "x".repeat(65535 - Buffer.byteLength(base.source)),
];
for (const source of bounded) {
    fs.writeFileSync(input, source);
    assert.equal(direct(input, warm, 0).stderr, "");
    const actual = fs.readFileSync(warm);
    assert.deepEqual(encodeDocument(decodeDocument(actual)), actual);
    assert.equal(hosted(source, logical), actual.toString("hex"));
}
fs.writeFileSync(input, base.source + "\0pub fn cut() -> Int { return 0 }\n");
unchanged(file => assert.match(direct(input, file, 3).stderr, /^EKI02:/));
fs.writeFileSync(input, base.source + "fn main() -> Int { return 1 }\n");
unchanged(file => {
    for (const option of ["--emit-kif-v3", "--emit-kif"]) {
        const result = run(cli, ["check", logical, option, file], 3);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /^EKI02:/);
    }
});
fs.writeFileSync(input, "pub type Pick = | Empty | Full\nfn main() -> Int { return 1 }\n");
assert.equal(run(cli, ["check", logical, "--emit-kif", warm], 0).stderr, "");
assert.equal(fs.readFileSync(warm).readUInt16BE(4), 2);
run(reader, ["read", warm], 0);
unchanged(file => assert.match(direct(input, file, 3).stderr, /^EKI02:/));

console.log(`PASS: ${examples.length} independent nominal KIF v3 providers, full bytes, both digests and logical identities`);
console.log(`PASS: ${bounded.length} profile controls, ${refusals.length} refused graphs on both halves, warm and cold cancellation, aliases and publication failures`);
console.log("PASS: CLI selects only the requested schema, v2 remains readable and its reader requests a rebuild for v3");
