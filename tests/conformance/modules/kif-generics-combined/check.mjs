import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler, text } from "../../../../bootstrap/stage2/host-driver.mjs";
import {
    decodeDocument, encodeDocument, sortRecords,
    VISIBILITY, AVAILABILITY, BINDER_KIND, RECORD_KINDS as kind, framedHash,
} from "../../../../spec/kif-generics-v1/model.mjs";
import { declarationTypeId, primitiveTypeId, typeParameterId } from "../../../../spec/generic-record-hir-v1/model.mjs";
import { records, call } from "../../../../tests/conformance/modules/kif-generics-function-templates/oracle.mjs";

const [work, producer, reader] = process.argv.slice(2).map(p => path.resolve(p));
const local = f => path.join(work, f);
const logical = "provider.kofun";
const input = local(logical), kif = local("provider.kif"), answer = local("answer");
const external = "b".repeat(64);

const run = (command, args, expected) => {
    const proc = spawnSync(command, args, { cwd: work, encoding: "utf8", maxBuffer: 4 << 20 });
    if (proc.error) throw proc.error;
    assert.equal(proc.status, expected, [command, ...args, proc.stderr, proc.stdout].join(" "));
    return proc;
};

const primitive = name => ({ tag: "primitive", id: primitiveTypeId(name) });
const parameter = (decl, i = 0) => ({ tag: "parameter", id: typeParameterId(decl, i) });
const field = (name, type) => ({ name, type, byValue: true });
const int = primitive("Int"), bool = primitive("Bool"), textPrim = primitive("Text");

const box = declarationTypeId(logical, "Box", "record");
const boxBinder = typeParameterId(box, 0);
const boxRecords = [
    { kind: kind.GenericTypeDeclaration, id: box, visibility: VISIBILITY.public,
      binders: [boxBinder],
      shape: { tag: "record", fields: [field("value", parameter(box))] },
      bodyAvailability: AVAILABILITY.sourceFree },
    { kind: kind.TypeBinder, id: boxBinder, owner: box, ordinal: 0, binderKind: BINDER_KIND.type },
];
const identityRecs = records(logical, { name: "identity", view: "public", arity: 1,
    parameters: [0], modes: [1], slot: 0 });
const publicRecords = sortRecords([...boxRecords, ...identityRecs]);

const pkg = "kofun.package-id/v1\nkind=anonymous-single-file\nlogical-source=" + logical + "\n";
const modulePayload = "kofun.module-id-input/v1\npackage-payload-begin\n" + pkg + "package-payload-end\nkind=synthetic-root\n";
const packageId = framedHash("kofun.id.package/v1", Buffer.from(pkg));
const moduleId = framedHash("kofun.id.module/v1", Buffer.from(modulePayload));
const recordsFor = (lp) => {
    const box = declarationTypeId(lp, "Box", "record");
    const boxBinder = typeParameterId(box, 0);
    const boxRecords = [
        { kind: kind.GenericTypeDeclaration, id: box, visibility: VISIBILITY.public,
          binders: [boxBinder],
          shape: { tag: "record", fields: [field("value", parameter(box))] },
          bodyAvailability: AVAILABILITY.sourceFree },
        { kind: kind.TypeBinder, id: boxBinder, owner: box, ordinal: 0, binderKind: BINDER_KIND.type },
    ];
    return sortRecords([...boxRecords, ...records(lp, { name: "identity", view: "public", arity: 1,
        parameters: [0], modes: [1], slot: 0 })]);
};
const expectedDocument = (lp) => {
    const pkg = "kofun.package-id/v1\nkind=anonymous-single-file\nlogical-source=" + lp + "\n";
    const modulePayload = "kofun.module-id-input/v1\npackage-payload-begin\n" + pkg + "package-payload-end\nkind=synthetic-root\n";
    const packageId = framedHash("kofun.id.package/v1", Buffer.from(pkg));
    const moduleId = framedHash("kofun.id.module/v1", Buffer.from(modulePayload));
    return encodeDocument({
        edition: "kofun-2026", packageId, moduleId,
        publicRecords: recordsFor(lp), internalRecords: [],
    });
};
const expectedBytes = expectedDocument(logical);
assert.deepEqual(encodeDocument(decodeDocument(expectedBytes)), expectedBytes);

const host = loadCompiler({ validate: () => "" });
const hosted = (source, lp = logical) => text(host.kif_combined_document(bytes(source), bytes(lp)));

const mixed = [
    "pub type Box[T] = { value: T }",
    "pub fn identity[T](x: T) -> T { return x }",
].join("\n") + "\n";

function publish(source, name = logical) {
    fs.writeFileSync(input, source);
    run(producer, ["--generics-v3", input, name, kif, "2026"], 0);
    fs.unlinkSync(input);
    const data = fs.readFileSync(kif);
    assert.deepEqual(data, expectedFor(name), "producer bytes " + name);
    assert.deepEqual(data, Buffer.from(hosted(source, name), "hex"), "hosted bytes " + name);
    return data;
}

const expectedFor = (lp) => expectedDocument(lp);

const good = publish(mixed);

// Reordering declarations and adding comments does not change the bytes.
const reordered = publish([
    "pub fn identity[T](x: T) -> T { return x }",
    "# a comment between declarations",
    "pub type Box[T] = { value: T }",
].join("\n") + "\n");
assert.deepEqual(reordered, good);
const remapped = publish(mixed, "other/" + logical);
const expectedRemapped = expectedFor("other/" + logical);
assert.deepEqual(remapped, expectedRemapped, "remapped bytes");
assert.notDeepEqual(remapped, good, "path changes the package id");
assert.deepEqual(publish(mixed), good, "republish is stable");

// Source-free reads: the provider source is gone, only the KIF document remains.
assert.equal(fs.existsSync(input), false);
const packageHex = packageId.toString("hex");
const moduleHex = moduleId.toString("hex");
const intRef = Buffer.from("01" + int.id, "hex").toString("hex");

function query(kind, name, ...args) {
    fs.writeFileSync(kif, good);
    const proc = spawnSync(reader, [kif, answer, packageHex, moduleHex, external,
        kind, name, ...args], { cwd: work, encoding: "utf8" });
    if (proc.error) throw proc.error;
    return proc;
}

// Resolve Box[T].value for Int, Bool and Text from the same document.
for (const type of [int, bool, textPrim]) {
    const ref = Buffer.from("01" + type.id, "hex").toString("hex");
    const proc = query("record", "Box", "value", ref);
    assert.equal(proc.status, 0, proc.stderr + proc.stdout);
    assert.equal(proc.stdout.trim(), "ok");
    assert.deepEqual(fs.readFileSync(kif), good);
}

// identity[T] for Int, Bool and Text from the same document.
for (const type of ["Int", "Bool", "Text"]) {
    const callHex = call([type], [type], 0);
    const proc = query("function", "identity", callHex);
    assert.equal(proc.status, 0, proc.stderr + proc.stdout);
    assert.equal(proc.stdout.trim(), "ok");
    assert.deepEqual(fs.readFileSync(kif), good);
}

// A bad declaration fails before publication and preserves the prior output.
const bad = mixed.replace("return x", "return 1");
fs.writeFileSync(input, bad);
const refused = run(producer, ["--generics-v3", input, logical, kif, "2026"], 3);
assert.match(refused.stderr, /^EKI02:/);
assert.deepEqual(fs.readFileSync(kif), good);

// A source-free invalid document is rejected by both views of the reader.
const corrupted = Buffer.from(good);
corrupted[corrupted.length - 1] ^= 1;
fs.writeFileSync(kif, corrupted);
const refusedQuery = spawnSync(reader, [kif, answer, packageHex, moduleHex, external,
    "record", "Box", "value", intRef], { cwd: work, encoding: "utf8" });
assert.equal(refusedQuery.status, 1);
assert.deepEqual(fs.readFileSync(kif), corrupted);

console.log("PASS: mixed nominal and function provider publishes one combined KIF v3 document");
console.log("PASS: C producer, hosted compiler and the independent codec agree on the bytes");
console.log("PASS: declaration order, comments and physical paths leave bytes unchanged");
console.log("PASS: source-free nominal and function reads succeed from one document");
console.log("PASS: bad declaration fails before publication and preserves prior output");
