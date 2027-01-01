// #1965. The independent profile models supply records and complete answer
// bytes. Only the product reads the provider source and performs lookups.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler, text } from "../../../../bootstrap/stage2/host-driver.mjs";
import {
    computeDigests, decodeDocument, encodeDocument, RECORD_KINDS as kind, sortRecords,
} from "../../../../spec/kif-generics-v1/model.mjs";
import {
    application, constructed, declaration, external, field, parameter, primitive, profile, queries, request,
} from "../kif-generics-nominal-reader/fixtures.mjs";
import { wire } from "../kif-generics-nominal-reader/invalid.mjs";
import { identity, local, many, second, secret, source } from "../kif-generics-function-templates/examples.mjs";
import { call, functionId, provider, result, seal } from "../kif-generics-function-templates/oracle.mjs";

const [work, producer, validator, readers] = process.argv.slice(2).map(p => path.resolve(p));
const file = name => path.join(work, name);
const logical = "provider.kofun", input = file(logical), moved = file("relocated.kofun");
const validation = file("validate.kofun"), kif = file("provider.kif");
const answer = file("answer"), absent = file("absent");
const run = (exe, args, status) => {
    const p = spawnSync(exe, args, { cwd: work, encoding: "utf8", maxBuffer: 4 << 20 });
    if (p.error) throw p.error;
    assert.equal(p.status, status, [exe, ...args, p.stdout, p.stderr].join(" ").slice(-800));
    return p;
};
const host = loadCompiler({
    validate(value) {
        fs.writeFileSync(validation, Buffer.from(value, "latin1"));
        const message = run(validator, ["--validate", validation], 0).stdout;
        fs.unlinkSync(validation);
        return bytes(message.trimEnd());
    },
});
const hosted = (s, entry = "kif_combined_document") => text(host[entry](bytes(s), bytes(logical)));
const p = profile(logical), { packageId, moduleId } = p.simple;
const box = "pub type Box[T] = { value: T }\n";
const direct = "pub fn identity[T](x:T)->T{return x}\n";
const empty = provider(logical, []).document;
const boxOnly = { ...empty, publicRecords: declaration(p.box, 1, {
    tag: "record", fields: [field("value", parameter(p.box))],
}) };
function combine(types, functions) {
    const { document: f } = provider(logical, functions);
    assert.equal(types.packageId, f.packageId);
    assert.equal(types.moduleId, f.moduleId);
    const merge = view => sortRecords([...types[view], ...f[view]]);
    return { ...f, publicRecords: merge("publicRecords"), internalRecords: merge("internalRecords") };
}

function publish(s, doc, label = "combined", src = input) {
    const expected = encodeDocument(doc);
    assert.deepEqual(encodeDocument(decodeDocument(expected)), expected);
    fs.writeFileSync(src, s);
    const emitted = run(producer, ["--generics-v3", src, logical, kif, "2026"], 0);
    assert.equal(emitted.stderr, "");
    assert.equal(emitted.stdout, "ok: " + src + " (" + label + " KIF v3)\n");
    const actual = fs.readFileSync(kif);
    assert.deepEqual(actual, expected);
    assert.equal(run(validator, ["--combined", src, logical], 0).stdout, expected.toString("hex") + "\n");
    assert.equal(hosted(s), expected.toString("hex"));
    fs.unlinkSync(src);
    return actual;
}

// A single-profile check must never succeed by ignoring the other kind.
const five = combine(boxOnly, [identity]);
for (const s of [box + direct, direct + box]) {
    for (const name of ["nominal", "function"]) {
        assert.match(hosted(s, "kif_" + name + "_document"), /^error\[/);
        fs.writeFileSync(input, s);
        assert.equal(run(validator, ["--" + name, input, logical], 3).stdout, "");
    }
    assert.equal(publish(s, five).length, 856);
}
const privateType = "private type Scratch[T] = { item: T }\n";
publish(privateType, empty, "nominal");
publish(source([secret]), empty, "function");
publish(privateType + source([secret]), empty);

// A type and a function can share the spelling Box. A constructor and a
// function cannot. Keep a two-binder function in the unqueried internal view.
const hidden = { ...second, view: "internal" };
const sameName = { ...identity, name: "Box" };
const funcs = [identity, sameName, hidden, local, secret];
// Nominal binders must not consume slots from the 256 function binders.
const maximum = many(128, 4);
const atLimit = publish(box + source(maximum), combine(boxOnly, maximum));
const history = p.examples.find(example => example.name === "base");
const withHistory = publish(history.source + source(funcs), combine(decodeDocument(history.bytes), funcs));
const doc = combine(p.simple, funcs);
const mixed = p.source + source(funcs);
const good = publish(mixed, doc);
const reordered = source(funcs.toReversed(), true) + "# type declarations\n" + p.source;
assert.deepEqual(publish(reordered, doc, "combined", moved), good);
assert.deepEqual(publish(direct + p.source + source(funcs.slice(1)), doc), good);

const exactSource = mixed + "#" + "x".repeat(65535 - Buffer.byteLength(mixed));
assert.deepEqual(publish(exactSource, doc), good);

const baseline = computeDigests(doc);
function changed(s, expected, isPublic) {
    const d = computeDigests(decodeDocument(publish(s, expected)));
    if (isPublic) assert.notDeepEqual(d.publicDigest, baseline.publicDigest);
    else assert.deepEqual(d.publicDigest, baseline.publicDigest);
    assert.notDeepEqual(d.internalDigest, baseline.internalDigest);
}
const taking = [{ ...identity, modes: [3] }, ...funcs.slice(1)];
changed(p.source + source(taking), combine(p.simple, taking), true);
const otherSlot = funcs.map(d => d === local ? { ...d, slot: 0 } : d);
changed(p.source + source(otherSlot), combine(p.simple, otherSlot), false);
const layout = structuredClone(p.simple);
layout.publicRecords.find(r => r.id === p.box).shape.fields[0].name = "stored";
changed(mixed.replace("value: T", "stored: T"), combine(layout, funcs), true);
assert.deepEqual(publish(mixed.replace("private type Private", "private type Renamed"), doc), good);

function preserve(pathname, operation) {
    const prior = fs.readFileSync(pathname);
    for (const destination of [absent, pathname]) {
        operation(destination);
        assert(!fs.existsSync(absent));
        assert.deepEqual(fs.readFileSync(pathname), prior);
        assert(!fs.readdirSync(work).some(n => n.includes(".tmp.")));
    }
}

const bad = [
    box + "let LIMIT = 42\n" + direct,
    box + "pub fn visible(x: Int) -> Int { return x }\n",
    direct + "private type Broken[T] = { item: Missing[T] }",
    direct + "pub type Loop[T] = { item: Loop[T] }",
    direct + "internal type Hidden[T] = { value:T }\npub type Leak[T] = { v: Hidden[T] }",
    box + direct + "private fn identity[A](x:A)->A{return x}",
    direct + box + box,
    box + direct + "private fn invalid[T](x:T)->T{return 1}",
    box + "pub fn invalid[T](x:Box[T])->T{return x}",
    box + source(many(129, 2)),
    direct + Array.from({ length: 65 }, (_, i) => "pub type D" + i + "[T] = { v: T }").join("\n"),
    exactSource + "x",
];
for (const [adt, fn] of [
    ["pub type Pick[T] = | Empty | Full(item:T)\n", "private fn Full[T](x:T)->T{return x}\n"],
    ["private type Option[T] = | None | Some(item:T)\n", "pub fn None[T](x:T)->T{return x}\n"],
]) bad.push(adt + fn, fn + adt);
for (const s of bad) {
    assert.match(hosted(s), /^error\[/, s.slice(0, 120));
    fs.writeFileSync(input, s);
    assert.equal(run(validator, ["--combined", input, logical], 3).stdout, "");
    preserve(kif, dest => {
        const err = run(producer, ["--generics-v3", input, logical, dest, "2026"], 3);
        assert.equal(err.stdout, "");
        assert.match(err.stderr, /^EKI02:/);
    });
    fs.unlinkSync(input);
}
assert.deepEqual(fs.readFileSync(kif), good);
for (const src of [input, validation, moved]) assert(!fs.existsSync(src));
console.log("PASS: mixed KIF bytes, labels, private checks, digest views and transactional producer refusals");

function query(reader, q, reason = "ok", dest = answer) {
    const prior = fs.readFileSync(kif);
    const proc = run(path.join(readers, reader), [kif, dest, ...q.argv], reason === "ok" ? 0 : 1);
    assert.equal(proc.stderr, "");
    assert.equal(proc.stdout, reason + "\n", reader + " " + q.argv.slice(3, 5).join(" "));
    assert.deepEqual(fs.readFileSync(kif), prior);
    if (reason !== "ok") return;
    const data = fs.readFileSync(dest);
    assert.deepEqual(data, q.bytes);
    return data;
}
function invoke(d, names, caller, actual) {
    const expected = result(logical, d, names);
    return {
        argv: [packageId, moduleId, caller, "function", d.name, actual ?? expected.input],
        bytes: expected.answer,
    };
}

const boxInt = request(p, "Box", "record", "value", [primitive("Int")], 0, primitive("Int"));
const identityInt = invoke(identity, ["Int"], external);
const both = ["reader-O0", "reader-O2"];
const memberQueries = queries(p, "simple");
const internal = memberQueries.at(-1);
function asCaller(q, caller) {
    const argv = q.argv.slice();
    argv[2] = caller;
    return { ...q, argv };
}
for (const reader of both) {
    fs.writeFileSync(kif, atLimit);
    query(reader, boxInt);
    query(reader, invoke(maximum.at(-1), ["Int", "Text"], external));
    fs.writeFileSync(kif, withHistory);
    for (const q of queries(p, history.name)) query(reader, q);
    fs.writeFileSync(kif, good);
    for (const caller of [external, packageId, external]) {
        for (const name of ["Int", "Bool", "Text"]) {
            const type = primitive(name);
            const q = request(p, "Box", "record", "value", [type], 0, type);
            const fieldAnswer = query(reader, asCaller(q, caller));
            // The answer ends with the resolved primitive TypeRef. Use its
            // actual bytes as both T and the argument to identity[T].
            const ref = fieldAnswer.subarray(-33);
            const f = invoke(identity, [name], caller, call([ref], [ref]));
            query(reader, f);
            assert.deepEqual(query(reader, asCaller(q, caller)), fieldAnswer);
        }
        query(reader, invoke(sameName, ["Bool"], caller));
        for (const q of memberQueries.slice(1, -1)) query(reader, asCaller(q, caller));
    }
    for (const q of [internal, invoke(hidden, ["Bool", "Text"], packageId)]) {
        query(reader, q);
        preserve(answer, dest => query(reader, asCaller(q, external), "visibility", dest));
        query(reader, q);
    }
    for (const q of [{ argv: [packageId, moduleId, packageId, "function", secret.name, identityInt.argv.at(-1)] },
        request(p, "Private", "record", "value", [primitive("Int")], 0, primitive("Int"), true)]) {
        preserve(answer, dest => query(reader, q, "not-found", dest));
    }
}
console.log("PASS: exact O0/O2 answers for records, ADTs and functions, actual Box field TypeRefs passed to identity");

// Reject bad records in either view for both lookup kinds. Recompute the
// envelope digests so referential and typed-body errors reach the readers.
function refuse(data, reason) {
    assert.notDeepEqual(data, good);
    fs.writeFileSync(kif, data);
    for (const reader of both) {
        for (const q of [boxInt, identityInt]) {
            preserve(answer, dest => query(reader, q, reason, dest));
        }
    }
}
function mutation(reason, edit) {
    const document = structuredClone(doc);
    edit(document);
    refuse(wire(document), reason);
}
const stale = Buffer.from(good);
stale[stale.length - 1] ^= 1;
refuse(stale, "digest");
const owner = functionId(logical, hidden.name);
const find = (d, id) => [...d.publicRecords, ...d.internalRecords].find(r => r.id === id);
const template = d => d.internalRecords.find(r => r.declaration === owner);
mutation("reference", d => d.internalRecords.splice(d.internalRecords.indexOf(template(d)), 1));
mutation("digest", d => template(d).bodyDigest = "ab".repeat(32));
mutation("reference", d => find(d, owner).binders[0] = parameter(p.box).id);
mutation("noncanonical", d => find(d, p.pick).shape.constructors[0].name = hidden.name);
mutation("visibility", d => {
    const app = application(p.hidden, primitive("Int"));
    d.publicRecords.push(app);
    find(d, p.box).shape.fields[0].type = constructed(app);
});
mutation("cycle", d => {
    const app = application(p.box, parameter(p.box));
    d.publicRecords.push(app);
    find(d, p.box).shape.fields[0].type = constructed(app);
});
refuse(wire(doc, { rows(rows, section) {
    if (section !== 1) return;
    const i = rows.findIndex(r => r.readUInt16BE(0) === kind.GenericBodyTemplate);
    assert(i >= 0);
    rows[i] = Buffer.concat([rows[i], Buffer.alloc(524288)]);
    rows[i].writeUInt32BE(rows[i].length - 6, 2);
} }), "limit");

// Each changed reader must give the otherwise correct answer when it
// skips exactly the unrelated check. A failed build cannot pass a control.
mutation("reference", d => find(d, p.hidden).shape.fields[0].type = parameter(p.box));
query("partial", identityInt);
mutation("reference", d => {
    const b = template(d);
    b.typedCore[3] = 0;
    b.typedCore[4] = 2;
    seal(find(d, owner), b);
});
query("open-slot", boxInt);
console.log("PASS: resealed defects in either profile block both lookups and preserve absent and existing answers");
