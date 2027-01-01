import assert from "node:assert/strict";
import { encodeTypeRef } from "../../../../spec/generic-record-hir-v1/model.mjs";
import {
    DOMAINS, MAGIC, RECORD_KINDS as kind, VISIBILITY, decodeDocument,
    encodeDocument, encodeRecordPayload, framedHash, sortRecords,
} from "../../../../spec/kif-generics-v1/model.mjs";
import {
    application, constructed, declaration, field, nominal, parameter, primitive, request, variant,
} from "./fixtures.mjs";

const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const join = (...parts) => Buffer.concat(parts);
const frame = (tag, data) => join(u16(tag), u32(data.length), data);
const hex = id => Buffer.from(id, "hex");

// Keep the envelope and digests internally consistent even when the
// reference graph, record order or declared lengths violate the profile.
export function wire(doc, edit = {}) {
    function records(list, section) {
        const rows = sortRecords(list).map(r => frame(r.kind, encodeRecordPayload(r)));
        if (edit.rows) edit.rows(rows, section);
        return join(u32(section === 0 && edit.count !== undefined ? edit.count : rows.length), ...rows);
    }
    const published = join(
        frame(0x8001, Buffer.from("kofun.kif/generics-v3")),
        frame(0x8002, Buffer.from(edit.edition ?? doc.edition)),
        frame(0x8003, Buffer.from(edit.compatibility ?? "semantic-compatibility-3")),
        frame(0x8004, hex(doc.packageId)), frame(0x8005, hex(doc.moduleId)),
        frame(0x8006, records(doc.publicRecords, 0)),
    );
    const combined = join(published, frame(0x8007, records(doc.internalRecords, 1)));
    const payload = join(combined,
        frame(0x8008, framedHash(DOMAINS.publicSemantic, published)),
        frame(0x8009, framedHash(DOMAINS.packageInternal, combined)));
    return join(MAGIC, u16(3), u16(0), u32(payload.length), payload);
}

const other = "c".repeat(64);
const int = primitive("Int"), bool = primitive("Bool");
function record(id, fields, arity = 1) {
    return declaration(id, arity, { tag: "record", fields });
}
function adt(id, constructors) {
    return declaration(id, 1, { tag: "adt", constructors });
}
const find = (doc, id) => [...doc.publicRecords, ...doc.internalRecords].find(r => r.id === id);

export function invalid(p, reject) {
    const { box, pick, hidden, simple, bytes } = p;
    assert.deepEqual(wire(simple), bytes);
    function mutation(label, reason, change, base = simple) {
        const document = structuredClone(base);
        change(document);
        const updated = wire(document);
        assert.notDeepEqual(updated, wire(base), label);
        reject(label, reason, updated);
    }
    function raw(label, reason, change) {
        const b = Buffer.from(bytes);
        change(b);
        reject(label, reason, b);
    }
    for (const n of [0, 3, 11, 12, 17, 128, bytes.length - 1])
        reject("truncated-" + n, "malformed", bytes.subarray(0, n));
    raw("magic", "malformed", b => { b[0] = 0; });
    for (const version of [1, 2, 4]) raw("version-" + version, "schema", b => b.writeUInt16BE(version, 4));
    raw("minor", "schema", b => b.writeUInt16BE(1, 6));
    raw("length", "malformed", b => b.writeUInt32BE(0xffffffff, 8));
    raw("field order", "noncanonical", b => b.writeUInt16BE(0x8002, 12));
    raw("field length", "malformed", b => b.writeUInt32BE(0xffffffff, 14));
    raw("public digest", "digest", b => { b[b.length - 39] ^= 1; });
    raw("internal digest", "digest", b => { b[b.length - 1] ^= 1; });
    reject("edition", "schema", wire(simple, { edition: "kofun-2025" }));
    reject("compatibility", "schema", wire(simple, { compatibility: "semantic-compatibility-2" }));
    reject("vector count", "limit", wire(simple, { count: 65537 }));
    reject("vector short", "malformed", wire(simple, { count: 65536 }));
    reject("oversized envelope", "limit", join(bytes.subarray(0, 8), u32(16777217), Buffer.alloc(16777217)));
    for (const view of [0, 1]) {
        const rows = fn => wire(simple, { rows: (r, section) => { if (section === view) fn(r); } });
        reject("order-" + view, "noncanonical", rows(r => r.reverse()));
        reject("duplicate-" + view, "noncanonical", rows(r => r.push(r.at(-1))));
        reject("unsupported-" + view, "schema", rows(r => r[0].writeUInt16BE(0x105)));
        // Functions are now supported, but changing only the kind cannot
        // supply the checked body required by a function declaration.
        reject("retagged function-" + view, "reference", rows(r => r[0].writeUInt16BE(0x104)));
        reject("bad record length-" + view, "malformed", rows(r => r[0].writeUInt32BE(0xffffffff, 2)));
    }
    const unpublished = doc => find(doc, hidden).shape.fields[0];
    const payload = doc => find(doc, pick).shape.constructors[1].payload[0];
    reject("unrelated bad binder", "reference", unrelated(p));
    mutation("unknown primitive", "reference", doc => { unpublished(doc).type = { tag: "primitive", id: other }; });
    mutation("missing application", "reference", doc => { payload(doc).type.id = other; });
    mutation("wrong record kind", "reference", doc => { payload(doc).type.id = box; });
    mutation("binder ID", "reference", doc => { find(doc, parameter(hidden).id).ordinal = 1; });
    mutation("binder kind", "reference", doc => { find(doc, parameter(box).id).binderKind = 2; });
    mutation("wrong owner", "reference", doc => { find(doc, hidden).binders = [parameter(box).id]; });
    mutation("cross-view duplicate", "noncanonical", doc => { doc.internalRecords.push(find(doc, box)); });
    mutation("visibility", "visibility", doc => { find(doc, hidden).visibility = VISIBILITY.public; });
    mutation("availability", "visibility", doc => { find(doc, hidden).bodyAvailability = 1; });
    mutation("indirection", "schema", doc => { unpublished(doc).byValue = false; });
    mutation("duplicate field", "noncanonical", doc => { find(doc, hidden).shape.fields.push(unpublished(doc)); });
    mutation("invalid field", "noncanonical", doc => { unpublished(doc).name = "1x"; });
    mutation("reserved field", "noncanonical", doc => { unpublished(doc).name = "fn"; });
    mutation("reserved constructor", "noncanonical", doc => { find(doc, pick).shape.constructors[0].name = "_"; });
    mutation("duplicate constructor", "noncanonical", doc => {
        doc.publicRecords.push(...adt(p.adt("Other"), [variant("Full"), variant("End")]));
    });
    mutation("payload count", "limit", doc => { find(doc, pick).shape.constructors[1].payload.push(payload(doc)); });
    mutation("binder missing", "reference", doc => {
        doc.internalRecords = doc.internalRecords.filter(r => r.kind !== kind.TypeBinder);
    });
    mutation("empty field vector", "limit", doc => { find(doc, hidden).shape.fields = []; });
    mutation("empty binder vector", "limit", doc => { find(doc, hidden).binders = []; });
    mutation("three binders", "limit", doc => { find(doc, box).binders.push(other, parameter(pick).id); });
    mutation("one constructor", "limit", doc => { find(doc, pick).shape.constructors.length = 1; });
    mutation("application ID", "reference", doc => {
        find(doc, payload(doc).type.id).arguments = [int];
    });
    mutation("orphan application", "noncanonical", doc => {
        doc.publicRecords.push(application(box, bool));
    });
    mutation("orphan binder", "noncanonical", doc => {
        doc.publicRecords.push(record(other, [field("value", int)])[1]);
    });
    mutation("nested nominal outside application", "noncanonical", doc => {
        unpublished(doc).type = nominal(box, int);
    });
    function changedApplication(label, reason, app) {
        mutation(label, reason, doc => {
            const slot = doc.publicRecords.findIndex(r => r.kind === kind.ConstructedTypeRef);
            doc.publicRecords[slot] = app;
            payload(doc).type = constructed(app);
        });
    }
    changedApplication("type argument owner", "reference", application(box, parameter(box)));
    changedApplication("arity", "reference", application(box, int, bool));
    changedApplication("undeclared type", "reference", application(other, int));
    changedApplication("wrong target kind", "reference", application(parameter(box).id, int));
    changedApplication("hidden direct", "visibility", application(hidden, int));
    changedApplication("hidden nested", "visibility", application(box, nominal(hidden, int)));
    changedApplication("direct cycle", "cycle", application(pick, parameter(pick)));
    changedApplication("nested cycle", "cycle", application(box, nominal(pick, parameter(pick))));
    changedApplication("unexpanded nested", "schema", application(box, { tag: "constructed", id: other }));
    mutation("mutual cycle", "cycle", doc => {
        const cycle = application(pick, parameter(box));
        doc.publicRecords.push(cycle);
        find(doc, box).shape.fields[0].type = constructed(cycle);
    });
    mutation("internal application in public", "visibility", doc => {
        const app = find(doc, payload(doc).type.id);
        doc.publicRecords = doc.publicRecords.filter(r => r !== app);
        doc.internalRecords.push(app);
    });
    for (const name of ["Int", "List", "RootAuthority", "fn", "return", "par"]) {
        mutation("reserved record " + name, "noncanonical", doc => {
            doc.publicRecords.push(...record(p.record(name), [field("data", int)]));
        });
        mutation("reserved enum " + name, "noncanonical", doc => {
            doc.publicRecords.push(...adt(p.adt(name), [variant("A"), variant("B")]));
        });
    }
    mutation("two shapes for Box", "noncanonical", doc => {
        doc.publicRecords.push(...adt(p.adt("Box"), [variant("A"), variant("B")]));
    });
    mutation("unnecessary public application", "noncanonical", doc => {
        const app = application(box, int);
        doc.publicRecords.push(app);
        unpublished(doc).type = constructed(app);
    });
    const full = decodeDocument(p.examples[0].bytes);
    mutation("binder order", "reference", doc => find(doc, p.adt("Choice")).binders.reverse(), full);
    mutation("hidden wrong owner", "reference", doc => {
        const slot = find(doc, p.record("Entry")).shape.fields[0];
        const app = application(p.adt("Choice"), parameter(box), bool);
        doc.internalRecords = doc.internalRecords.filter(r => r.id !== slot.type.id);
        doc.internalRecords.push(app);
        slot.type = constructed(app);
    }, full);
}

export function unrelated(p) {
    const doc = structuredClone(p.simple);
    find(doc, p.hidden).shape.fields[0].type = parameter(p.box);
    return wire(doc);
}

export function limits(p, accept, reject) {
    const owner = p.record("Wide");
    const result = p.adt("ResultType");
    const table = rows => ({ ...p.simple, publicRecords: rows, internalRecords: [] });
    const many = (count, make) => Array.from({ length: count }, (_, i) => make(i));
    const single = id => record(id, [field("data", parameter(id))]);
    function boundary(label, q, n, generate) {
        const allowed = table(generate(n));
        assert.deepEqual(encodeDocument(allowed), wire(allowed));
        accept(label + "-" + n, q, wire(allowed));
        reject(label + "-" + (n + 1), q, wire(table(generate(n + 1))));
    }
    boundary("declarations", request(p, "R63", "record", "data", [int], 0, int), 64,
        n => many(n, i => single(p.record("R" + i))).flat());
    boundary("fields", request(p, "Wide", "record", "f255", [bool], 255, bool), 256,
        n => record(owner, many(n, i => field("f" + i, parameter(owner)))));
    boundary("constructors", request(p, "ResultType", "adt", "C63", [int], 63, int), 64,
        n => adt(result, many(n, i => variant("C" + i, parameter(result)))));
    function wrap(n, leaf = int) {
        let value = leaf;
        for (let i = 0; i < n; ++i) value = nominal(p.box, value);
        return value;
    }
    const deep = request(p, "Wide", "record", "deep", [bool], 0, wrap(8));
    boundary("depth", deep, 8, n => {
        const app = application(p.box, wrap(n - 1));
        return [...single(p.box), app, ...record(owner, [field("deep", constructed(app))])];
    });
    const pair = p.record("Pair");
    // A binary tree saturates the output buffer at depth eight. Repeated
    // subtrees identify the same concrete instance at each level.
    const pairRef = arg => nominal(pair, arg, arg);
    let tree = bool;
    for (let i = 0; i < 7; ++i) tree = pairRef(tree);
    const full = pairRef(tree);
    assert.equal(encodeTypeRef(full).length, 255 * 35 + 256 * 33);
    const branch = application(pair, parameter(owner), parameter(owner));
    const binary = encodeDocument(table([
        ...record(pair, [field("a", parameter(pair)), field("b", parameter(pair, 1))], 2),
        ...record(owner, [field("deep", constructed(branch))]), branch,
    ]));
    const q = request(p, "Wide", "record", "deep", [tree], 0, full);
    accept("binary result at depth eight", q, binary);
    reject("binary argument at depth nine",
        { ...q, argv: [...q.argv.slice(0, 6), encodeTypeRef(full).toString("hex")] }, binary);
    const types = ["Int", "Bool", "Text", "Unit"].map(primitive);
    const pairs = i => [types[i >> 2], types[i % 4]];
    function instances(n, nested) {
        const apps = many(n, i => nested
            ? application(pair, parameter(owner), nominal(pair, ...pairs(i)))
            : application(pair, ...pairs(i)));
        const fields = apps.map((app, i) => field("p" + i, constructed(app)));
        return [...apps, ...record(owner, fields), ...record(pair,
            [field("a", parameter(pair)), field("b", parameter(pair, 1))], 2)];
    }
    // Ask a different declaration to prove that all applications count.
    const choice = request(p, "Pair", "record", "b", pairs(0), 1, int);
    boundary("applications", choice, 8, n => instances(n, false));
    boundary("nested applications", choice, 8, n => instances(n, true));
    const shared = application(p.box, int);
    const wide = many(16, i => record(p.record("Many" + i), many(256, j =>
        field("f" + j, constructed(shared))))).flat();
    reject("repeated row budget", request(p, "Box", "record", "data", [int], 0, int),
        wire(table([...single(p.box), shared, ...wide])));
    // The receiver fits but substitution in a nested member exceeds depth.
    const deepArg = request(p, "Choice", "adt", "Nested", [int, bool], 2, bool);
    deepArg.argv[7] = encodeTypeRef(wrap(7, bool)).toString("hex");
    reject("substitution depth", deepArg, p.examples[0].bytes);
    deepArg.argv[5] = "Empty";
    reject("unrequested member exceeds depth", deepArg, p.examples[0].bytes);
}
