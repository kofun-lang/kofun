import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { encodeTypeRef } from "../../../../spec/generic-record-hir-v1/model.mjs";
import { invalid, limits, unrelated } from "./invalid.mjs";
import { external, nominal, packageVariants, parameter, primitive, profile, queries, request } from "./fixtures.mjs";

const [work, producer] = process.argv.slice(2).map(s => path.resolve(s));
const local = file => path.join(work, file);
const roots = ["original", "relocated"].map(local);
for (const dir of roots) fs.mkdirSync(dir, { recursive: true });
const input = local("provider.kif"), output = local("answer");
const readers = ["reader-O0", "reader-O2"].map(local);
const read = file => fs.existsSync(file) ? fs.readFileSync(file) : null;
const sourceFree = () => {
    for (const dir of roots) assert.deepEqual(fs.readdirSync(dir), []);
};
let programs = 0;
function produce(p, logical, slot) {
    const file = path.join(roots[slot], "provider.kofun");
    fs.writeFileSync(file, p.source);
    fs.rmSync(input, { force: true });
    const r = spawnSync(producer, ["--generics-v3", file, logical, input, "2026"],
        { cwd: work, encoding: "utf8" });
    assert.equal(r.status, 0, logical + " " + r.stderr + r.stdout);
    assert.equal(r.stderr, "");
    fs.unlinkSync(file);
    sourceFree();
    assert.deepEqual(read(input), p.bytes);
    programs++;
}

let answers = 0, refusals = 0;
function check(exe, query, failure, label) {
    sourceFree();
    const before = read(output);
    const prior = read(input);
    const r = spawnSync(exe, [input, output, ...query.argv], { cwd: work, encoding: "utf8" });
    if (r.error) throw r.error;
    assert.equal(r.stderr, "", label + " " + r.stderr);
    assert.equal(r.status, failure ? 1 : 0, label + " " + r.stdout);
    assert.equal(r.stdout, (failure ?? "ok") + "\n", label);
    assert.deepEqual(read(input), prior);
    if (failure) {
        assert.deepEqual(read(output), before, label);
        refusals++;
    } else {
        assert.deepEqual(read(output), query.bytes, label);
        if (readers.includes(exe)) answers++;
    }
    assert.deepEqual(fs.readdirSync(work).filter(file => file.startsWith("answer.")), []);
}

function refuse(label, query, reason, bytes) {
    if (bytes) fs.writeFileSync(input, bytes);
    for (const exe of readers) {
        fs.rmSync(output, { force: true });
        check(exe, query, reason, label);
        fs.writeFileSync(output, Buffer.from([0, 0xff, 2, 0, 9]));
        check(exe, query, reason, label);
    }
}

function change(q, index, value) {
    const argv = q.argv.slice();
    argv[index] = value;
    return { argv };
}

const main = "provider.kofun";
for (const logical of [main, "lib/型.kofun"]) {
    const p = profile(logical);
    for (const example of [...p.examples, { ...p, name: "simple" }]) {
        const cases = queries(p, example.name);
        for (const slot of [0, 1]) {
            produce(example, logical, slot);
            for (const exe of readers) {
                fs.rmSync(output, { force: true });
                for (const q of cases) check(exe, q, null, example.name + " " + q.argv[5]);
                const foreign = change(cases.at(-1), 2, external);
                check(exe, foreign, "visibility", example.name + " cross-package");
                check(exe, cases[0], null, example.name + " recover");
            }
        }
    }
}

const p = profile(main);
const variants = packageVariants(p);
assert.deepEqual(variants[0].publicDigest, variants[1].publicDigest);
assert.notDeepEqual(variants[0].internalDigest, variants[1].internalDigest);
for (const variant of variants) {
    produce(variant, main, 0);
    for (const exe of readers)
        for (const q of variant.cases) check(exe, q, null, "internal application count");
}
const simple = queries(p, "simple");
const box = simple[0];
const int = primitive("Int"), bool = primitive("Bool");
const ref = arg => encodeTypeRef(arg).toString("hex");
const wrongId = "b".repeat(64);
fs.writeFileSync(input, p.bytes);
for (const [label, q, reason] of [
    ["provider package", change(box, 0, wrongId), "provider"],
    ["provider module", change(box, 1, wrongId), "provider"],
    ["declaration kind", change(box, 3, "adt"), "not-found"],
    ["invalid kind", change(box, 3, "trait"), "argument"],
    ["no member", change(box, 5, "lost"), "not-found"],
    ["no declaration", change(box, 4, "Lost"), "not-found"],
    ["foreign internal", change(simple.at(-1), 2, external), "visibility"],
    ["private in package", change(change(box, 2, p.simple.packageId), 4, "Private"), "not-found"],
    ["missing argument", { argv: box.argv.slice(0, 6) }, "argument"],
    ["extra argument", change(box, 7, ref(int)), "argument"],
    ["unknown primitive", change(box, 6, "01" + wrongId), "argument"],
    ["parameter as argument", change(box, 6, ref(parameter(p.pick))), "argument"],
    ["missing nominal", change(box, 6, ref(nominal(wrongId, int))), "reference"],
    ["wrong nested arity", change(box, 6, ref(nominal(p.pick, int, bool))), "reference"],
    ["hidden argument", change(box, 6, ref(nominal(p.hidden, bool))), "visibility"],
    ["argument trailing bytes", change(box, 6, ref(bool) + "ff"), "argument"],
    ["unsupported argument", change(box, 6, "05" + wrongId), "argument"],
    ["empty argument", change(box, 6, ""), "argument"],
    ["truncated argument", change(box, 6, "03"), "malformed"],
    ["untrusted requester", change(box, 2, "0".repeat(64)), "argument"],
    ["wrong logical path", queries(profile("lib/型.kofun"), "simple")[0], "provider"],
]) refuse(label, q, reason);

const inside = nominal(p.hidden, bool);
const localBox = request(p, "Box", "record", "value", [inside], 0, inside);
localBox.argv[2] = p.simple.packageId;
for (const exe of readers) check(exe, localBox, null, "same package type argument");

// A receiver must be visible even when the requested constructor
// never reads its argument. Its result alone cannot prove that.
const nestedInternal = nominal(p.box, inside);
for (const [name, slot, payload] of [["Empty", 0, null], ["Marker", 2, primitive("Unit")]]) {
    const unused = request(p, "Pick", "adt", name, [nestedInternal], slot, payload);
    refuse(name + " with hidden receiver argument", unused, "visibility");
    unused.argv[2] = p.simple.packageId;
    for (const exe of readers) check(exe, unused, null, name + " in the declaring package");
}

invalid(p, (label, reason, bytes) => refuse(label, box, reason, bytes));
limits(p, (label, q, bytes) => {
    fs.writeFileSync(input, bytes);
    for (const exe of readers) check(exe, q, null, label);
}, (label, q, bytes) => refuse(label, q, "limit", bytes));
// A controlled implementation error must reach the intended wrong
// result. Re-run the same input with both real readers and demand the
// independent answer, including preservation after a rejected query.
const nested = queries(p, "base")[2];
const wrong = request(p, "Choice", "adt", "Nested", [int, bool], 2,
    nominal(p.box, nominal(p.box, int)));
assert.notDeepEqual(wrong.bytes, nested.bytes);
fs.writeFileSync(input, p.examples[0].bytes);
check(local("ordinal"), wrong, null, "control substitutes binder zero twice");
for (const exe of readers) check(exe, nested, null, "second binder");

const bad = unrelated(p);
fs.writeFileSync(input, bad);
check(local("partial"), box, null, "control skips unrelated invalid reference");
for (const exe of readers) check(exe, box, "reference", "whole document");

const foreign = change(simple.at(-1), 2, external);
fs.writeFileSync(input, p.bytes);
check(local("package"), { ...foreign, bytes: simple.at(-1).bytes }, null, "control exposes internal record");
for (const exe of readers) check(exe, foreign, "visibility", "requesting package");
console.log("PASS: wrong binder substitution, incomplete validation and cross-package lookup were detected");
console.log("PASS: " + programs + " provider emissions, " + answers +
    " source-free answers and " + refusals + " transactional refusals at O0/O2");
