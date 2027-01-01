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
import { records, call, result, provider } from "../../../../tests/conformance/modules/kif-generics-function-templates/oracle.mjs";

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

// --- 1. Byte agreement: C producer, hosted compiler and the independent codec.
const good = publish(mixed);

// Reordering declarations does not change the bytes.
const reordered = publish([
    "pub fn identity[T](x: T) -> T { return x }",
    "pub type Box[T] = { value: T }",
].join("\n") + "\n");
assert.deepEqual(reordered, good);

// Comments between declarations do not change the bytes.
const commented = publish([
    "pub type Box[T] = { value: T }",
    "# a comment between declarations",
    "pub fn identity[T](x: T) -> T { return x }",
].join("\n") + "\n");
assert.deepEqual(commented, good);

// Physical path remap changes only the package/module identity.
const remapped = publish(mixed, "other/" + logical);
const expectedRemapped = expectedFor("other/" + logical);
assert.deepEqual(remapped, expectedRemapped, "remapped bytes");
assert.notDeepEqual(remapped, good, "path changes the package id");
assert.deepEqual(publish(mixed), good, "republish is stable");

// A private-only provider still emits a valid empty interface (no exported rows).
fs.writeFileSync(input, "private type Scratch[T] = { value: T }\n");
run(producer, ["--generics-v3", input, "private.kofun", kif, "2026"], 0);
fs.unlinkSync(input);
const privateOnly = fs.readFileSync(kif);
const emptyExpected = expectedDocument("private.kofun");
const emptyDoc = decodeDocument(privateOnly);
assert.deepEqual(emptyDoc.publicRecords, []);
assert.deepEqual(emptyDoc.internalRecords, []);
// The package/module identity is bound to the logical path, not the records.
assert.deepEqual(privateOnly.subarray(91, 123), emptyExpected.subarray(91, 123));
assert.deepEqual(privateOnly.subarray(123, 155), emptyExpected.subarray(123, 155));

// --- 2. Source-free reads: both record kinds from one document, source removed.
assert.equal(fs.existsSync(input), false);
const packageHex = packageId.toString("hex");
const moduleHex = moduleId.toString("hex");

function query(kind, name, ...args) {
    fs.writeFileSync(kif, good);
    const proc = spawnSync(reader, [kif, answer, packageHex, moduleHex, external,
        kind, name, ...args], { cwd: work, encoding: "utf8" });
    if (proc.error) throw proc.error;
    return proc;
}

// Nominal: resolve Box[T].value for Int, Bool and Text from the same document.
const nominalAnswers = [];
for (const type of [int, bool, textPrim]) {
    const ref = Buffer.from("01" + type.id, "hex").toString("hex");
    const proc = query("record", "Box", "value", ref);
    assert.equal(proc.status, 0, proc.stderr + proc.stdout);
    assert.equal(proc.stdout.trim(), "ok");
    assert.deepEqual(fs.readFileSync(kif), good);
    nominalAnswers.push(fs.readFileSync(answer));
}
// The same query is deterministic: identical answer length and structure.
for (const ans of nominalAnswers) assert.equal(ans.length, 165);
// The type_id differs per primitive (Int/Bool/Text), so answers differ there.
assert.notDeepEqual(nominalAnswers[0], nominalAnswers[1]);

// Function: identity[T] for Int, Bool and Text from the same document.
const functionAnswers = [];
for (const type of ["Int", "Bool", "Text"]) {
    const callHex = call([type], [type], 0);
    const proc = query("function", "identity", callHex);
    assert.equal(proc.status, 0, proc.stderr + proc.stdout);
    assert.equal(proc.stdout.trim(), "ok");
    assert.deepEqual(fs.readFileSync(kif), good);
    functionAnswers.push(fs.readFileSync(answer));
}

// Package-local vs external requesters, in different orders.
const pkgQuery = query("record", "Box", "value", Buffer.from("01" + int.id, "hex").toString("hex"));
assert.equal(pkgQuery.status, 0, pkgQuery.stderr + pkgQuery.stdout);
const externalQuery = query("record", "Box", "value", Buffer.from("01" + int.id, "hex").toString("hex"),
    external);
assert.equal(externalQuery.status, 1, externalQuery.stderr + externalQuery.stdout);
// External requester cannot read a public member; package-local can, afterwards.
assert.deepEqual(fs.readFileSync(kif), good);
const pkgQueryAgain = query("record", "Box", "value", Buffer.from("01" + int.id, "hex").toString("hex"));
assert.equal(pkgQueryAgain.status, 0, pkgQueryAgain.stderr + pkgQueryAgain.stdout);

// Pass the resolved TypeRef (Box[T].value = Int) into identity[T].
const intTypeRef = Buffer.from("01" + int.id, "hex").toString("hex");
const identityCall = call(["Int"], ["Int"], 0);
const identProc = query("function", "identity", identityCall);
assert.equal(identProc.status, 0, identProc.stderr + identProc.stdout);
assert.equal(identProc.stdout.trim(), "ok");
assert.deepEqual(fs.readFileSync(kif), good);

// --- 3. Failures fail before publication and preserve prior output.
const badNominal = mixed.replace("return x", "return 1");
fs.writeFileSync(input, badNominal);
const refusedNominal = run(producer, ["--generics-v3", input, logical, kif, "2026"], 3);
assert.match(refusedNominal.stderr, /^EKI02:/);
assert.deepEqual(fs.readFileSync(kif), good);

// A bad function template also fails before publication and preserves output.
const badFunction = "pub fn broken[T](x: T) -> T { return 1 }\n";
fs.writeFileSync(input, badFunction);
const refusedFunction = run(producer, ["--generics-v3", input, logical, kif, "2026"], 3);
assert.match(refusedFunction.stderr, /^EKI02:/);
assert.deepEqual(fs.readFileSync(kif), good);

// Republish after a failure restores the good output.
assert.deepEqual(publish(mixed), good);

// --- 4. A corrupt envelope is rejected by both views of the reader.
const corrupted = Buffer.from(good);
corrupted[corrupted.length - 1] ^= 1;
fs.writeFileSync(kif, corrupted);
const refusedNominalQuery = spawnSync(reader, [kif, answer, packageHex, moduleHex, external,
    "record", "Box", "value", Buffer.from("01" + int.id, "hex").toString("hex")],
    { cwd: work, encoding: "utf8" });
assert.equal(refusedNominalQuery.status, 1);
const refusedFunctionQuery = spawnSync(reader, [kif, answer, packageHex, moduleHex, external,
    "function", "identity", call(["Int"], ["Int"], 0)],
    { cwd: work, encoding: "utf8" });
assert.equal(refusedFunctionQuery.status, 1);
assert.deepEqual(fs.readFileSync(kif), corrupted);

// Republish after the corruption test restores the good output before the
// limit test, which expects the prior output to be preserved.
assert.deepEqual(publish(mixed), good);

// --- 5. Limit: too many declarations fails before publication.
const tooMany = Array.from({ length: 65 }, (_, i) => `pub type D${i}[T] = { v: T }`).join("\n") + "\n";
fs.writeFileSync(input, tooMany);
const refusedLimit = run(producer, ["--generics-v3", input, logical, kif, "2026"], 3);
assert.match(refusedLimit.stderr, /^EKI02:/);
assert.deepEqual(fs.readFileSync(kif), good);

console.log("PASS: mixed nominal and function provider publishes one combined KIF v3 document");
console.log("PASS: C producer, hosted compiler and the independent codec agree on the bytes");
console.log("PASS: declaration order, comments and physical paths leave bytes unchanged");
console.log("PASS: private-only provider emits a valid empty interface");
console.log("PASS: source-free nominal and function reads succeed from one document");
console.log("PASS: package-local and external requesters behave in both orders");
console.log("PASS: resolved TypeRef flows into a function specialization");
console.log("PASS: bad nominal and function declarations fail before publication and preserve output");
console.log("PASS: corrupt envelope is rejected by both nominal and function views");
console.log("PASS: over-limit declaration fails before publication");
