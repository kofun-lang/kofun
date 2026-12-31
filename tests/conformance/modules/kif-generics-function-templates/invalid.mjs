// Recompute both envelope digests for every semantic mutation. Where
// possible also rebuild the body digest and template ID. A reader that
// trusts the codec alone must not accept a contradiction inside Core.
import assert from "node:assert/strict";
import { RECORD_KINDS as kind, decodeDocument, encodeDocument, encodeRecordPayload } from "../../../../spec/kif-generics-v1/model.mjs";
import { wire } from "../kif-generics-nominal-reader/invalid.mjs";
import { identity, second, local, many } from "./examples.mjs";
import { functionId, provider, seal } from "./oracle.mjs";

// The encoder always writes exact counts and no trailing bytes. Edit
// framed public rows before wire() recomputes both envelope digests.
function framing(doc, cases) {
    const signature = kind.GenericFunctionDeclaration;
    const template = kind.GenericBodyTemplate;
    function edit(label, reason, type, mutate) {
        const data = wire(doc, { rows(rows, section) {
            if (section !== 0) return;
            const i = rows.findIndex(row => row.readUInt16BE() === type);
            assert(i >= 0);
            const row = mutate(rows[i]);
            row.writeUInt32BE(row.length - 6, 2);
            rows[i] = row;
        } });
        cases.push({ label, reason, data });
    }
    const pad = n => row => Buffer.concat([row, Buffer.alloc(n)]);
    edit("trailing declaration", "malformed", signature, pad(1));
    edit("trailing template", "malformed", template, pad(1));
    edit("bounds", "schema", signature, row => {
        row.writeUInt16BE(1, row.length - 3); // before availability
        return row;
    });
    edit("map count", "reference", template, row => {
        const length = 6 + 32 + 32; // frame, template ID and owner
        row.writeUInt16BE(0, length + 4 + row.readUInt32BE(length));
        return row; // leave all entries in place
    });
    // The reader charges both sections before decoding signatures. At
    // exactly 1 MiB the extra bytes fail decoding, one byte later they
    // exhaust the budget instead. Each wire byte costs two bytes.
    const rows = [...doc.publicRecords, ...doc.internalRecords];
    const cost = rows.reduce((sum, r) => sum + 73 + 2 * (6 + encodeRecordPayload(r).length), 0);
    const extra = (1048576 - cost) / 2;
    assert(Number.isInteger(extra) && extra > 0);
    edit("row budget exact", "malformed", signature, pad(extra));
    edit("row budget exceeded", "limit", signature, pad(extra + 1));
    const unknown = wire(doc, { rows(rows, section) {
        if (section === 0) rows.push(Buffer.concat([Buffer.of(0x7f, 0xfe, 0, 0, 0, 32), Buffer.alloc(32, 0xff)]));
    } });
    cases.push({ label: "unknown record kind", reason: "schema", data: unknown });
}

export function corrupt(logical) {
    const base = provider(logical, [identity, second, local]);
    const cases = [];
    const missing = "ab".repeat(32);
    function change(label, reason, edit, { name = second.name, reseal = true, codec = false } = {}) {
        const doc = structuredClone(base.document);
        const rows = name === local.name ? doc.internalRecords : doc.publicRecords;
        const owner = functionId(logical, name);
        const decl = rows.find(r => r.id === owner);
        const body = rows.find(r => r.declaration === owner);
        const binders = decl.binders.map(b => rows.find(r => r.id === b));
        edit(body, decl, rows, binders, doc);
        if (reseal) seal(decl, body);
        const data = wire(doc);
        assert.notDeepEqual(data, base.bytes, label);
        if (codec) assert.deepEqual(encodeDocument(decodeDocument(data)), data);
        cases.push({ label, reason, data });
    }
    framing(base.document, cases);
    change("zero arity", "limit", (b, d) => d.binders = []);
    change("zero mode", "schema", (b, d) => d.modes[0] = 0);
    change("unknown concrete parameter", "reference", (b, d) => {
        d.parameters.push({ tag: "primitive", id: missing });
        d.modes.push(1);
    }, { name: identity.name });
    const inside = { codec: true };
    change("version", "schema", b => b.typedCore[0]++, inside);
    change("opcode", "schema", b => b.typedCore[1]++, inside);
    change("out of range", "reference", b => b.typedCore[3] = 2, inside);
    // At count, the adjacent bytes are the result type and zero effects.
    // Match both and clear the result bits so only the slot guard fires.
    change("slot at count", "reference", b => {
        b.typedCore[3] = 2;
        b.typedCore[4] = 0;
        b.layoutInputs &= 255;
        b.cleanupInputs &= 255;
    }, inside);
    change("open slot", "reference", b => {
        b.typedCore[3] = 0;
        b.typedCore[4] = 2;
    }, inside);
    change("return mode", "reference", b => b.typedCore[4] = 1, inside);
    change("return tag", "reference", b => b.typedCore[5] = 1, inside);
    change("return id", "reference", b => b.typedCore[6] ^= 1, inside);
    change("untyped", "schema", b => b.typedCore = Buffer.from("return x"), inside);
    change("short core", "schema", b => b.typedCore = b.typedCore.slice(0, -1), inside);
    change("trailing core", "schema", b => b.typedCore = Buffer.concat([b.typedCore, Buffer.alloc(1)]), inside);
    change("result", "reference", (b, d) => d.result = d.parameters[0], inside);
    change("parameter", "reference", (b, d) => d.parameters[0] = d.parameters[1], inside);
    change("too many arguments", "limit", (b, d) => {
        d.parameters = Array(9).fill(d.parameters[0]);
        d.modes = Array(9).fill(1);
    });
    change("missing mode", "noncanonical", (b, d) => d.modes.pop());
    change("unknown mode", "schema", (b, d) => d.modes[0] = 4);
    change("effects", "schema", (b, d) => d.effects = 1, inside);
    change("layout", "reference", b => b.layoutInputs ^= 256, inside);
    change("cleanup", "reference", b => b.cleanupInputs ^= 1, inside);
    change("effect inputs", "reference", b => b.effectInputs = 1, inside);
    change("map size", "reference", b => b.binderMap.pop());
    change("map binder", "reference", b => b.binderMap[0].binder = b.binderMap[1].binder);
    change("map slot", "reference", b => b.binderMap[0].slot = 1);
    change("map order", "reference", b => b.binderMap.reverse());
    change("unavailable", "visibility", (b, d) => d.bodyAvailability = 0);
    change("package access", "visibility", (b, d) => d.bodyAvailability = 2);
    change("package leak", "visibility", (b, d) => d.bodyAvailability = 1, { name: local.name });
    change("view", "visibility", (b, d) => d.visibility = 1);
    change("missing body", "reference", (b, d, rows) => rows.splice(rows.indexOf(b), 1));
    change("missing decl", "reference", (b, d, rows) => rows.splice(rows.indexOf(d), 1));
    change("wrong owner", "reference", b => b.declaration = missing);
    change("non-function owner", "reference", (b, d, rows, bs) => {
        rows.push({ ...b, declaration: bs[0].id, id: missing });
    });
    for (const [order, id] of [["before", "0".repeat(63) + "1"], ["after", "ff".repeat(32)]]) {
        change("duplicate template " + order, "reference", (b, d, rows) => {
            assert(order === "before" ? id < b.id : id > b.id);
            rows.push({ ...b, id });
        });
    }
    // No orphan binder to mask a skipped declaration.
    change("bare internal declaration", "reference", (b, d, rows) => {
        rows.splice(0, rows.length, d);
    }, { name: local.name });
    change("hidden template", "visibility", (b, d, rows, bs, doc) => {
        doc.internalRecords.push(...rows.splice(rows.indexOf(b), 1));
    });
    change("hidden binder", "visibility", (b, d, rows, bs, doc) => {
        doc.internalRecords.push(...rows.splice(rows.indexOf(bs[0]), 1));
    });
    change("binder ordinal", "reference", (b, d, rows, bs) => bs[0].ordinal++);
    change("binder order", "reference", (b, d) => d.binders.reverse());
    change("binder kind", "reference", (b, d, rows, bs) => bs[0].binderKind++);
    change("different scope", "reference", (b, d, rows) => {
        d.parameters[0].id = rows.find(r => r.id === functionId(logical, identity.name)).binders[0];
    });
    change("stale signature", "digest", (b, d) => d.modes[0] = 1, { reseal: false });
    change("stale digest", "digest", b => b.bodyDigest = missing, { reseal: false });
    change("stale template", "reference", b => b.id = missing, { reseal: false });
    change("unrelated hidden body", "reference", b => b.typedCore[3] = 4, { name: local.name });
    change("duplicate id", "noncanonical", (b, d, rows) => rows.push(d));
    const spare = provider(logical, [{ ...identity, name: "spare" }]).document.publicRecords
        .find(r => r.kind === kind.TypeBinder);
    change("orphan binder", "reference", (b, d, rows) => rows.push(spare));
    // A 257th binder cannot be used by 128 binary functions. Charge
    // it before resolving references, keeping both other totals legal.
    const at = provider(logical, many(128, 2)).document;
    at.publicRecords.push(spare);
    cases.push({ label: "binder count", reason: "limit", data: wire(at) });
    const unary = Array.from({ length: 129 }, (_, i) => ({ ...identity, name: "d" + i }));
    for (const [label, ds] of [["function count", unary],
        ["all parameters", [...many(64, 8), identity]]]) {
        cases.push({ label, reason: "limit", data: provider(logical, ds).bytes });
    }
    for (const name of ["fn", "let", "mut", "return", "if", "else", "while", "for", "in",
        "break", "continue", "true", "false", "match", "type", "par"]) {
        const { bytes } = provider(logical, [second, { ...local, name }]);
        cases.push({ label: "hidden keyword " + name, reason: "noncanonical", data: bytes });
    }
    return cases;
}
