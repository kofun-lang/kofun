// Recompute both envelope digests for every semantic mutation. Where
// possible also rebuild the body digest and template ID. A reader that
// trusts the codec alone must not accept a contradiction inside Core.
import assert from "node:assert/strict";
import { RECORD_KINDS as kind, decodeDocument, encodeDocument } from "../../../../spec/kif-generics-v1/model.mjs";
import { wire } from "../kif-generics-nominal-reader/invalid.mjs";
import { identity, second, local, many } from "./examples.mjs";
import { functionId, provider, seal } from "./oracle.mjs";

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
    const inside = { codec: true };
    change("version", "schema", b => b.typedCore[0]++, inside);
    change("opcode", "schema", b => b.typedCore[1]++, inside);
    change("out of range", "reference", b => b.typedCore[3] = 2, inside);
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
    change("two templates", "reference", (b, d, rows) => rows.push({ ...b, id: missing }));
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
    for (const [label, ds] of [["function count", many(129, 2)],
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
