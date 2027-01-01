// #1949. Derive the provider and instance identities from semantic slots.
// The envelope codec owns record framing and sorting, not body semantics.
import assert from "node:assert/strict";
import { primitiveTypeId, typeParameterId } from "../../../../spec/generic-record-hir-v1/model.mjs";
import {
    AVAILABILITY, BINDER_KIND, DOMAINS, RECORD_KINDS as kind, VISIBILITY,
    encodeDocument, encodeRecordPayload, encodeTypeRef, framedHash, sortRecords,
} from "../../../../spec/kif-generics-v1/model.mjs";

const raw = id => Buffer.from(id, "hex");
const hash = (domain, ...parts) => framedHash(domain, Buffer.concat(parts)).toString("hex");
const profile = Buffer.from("kofun.generics-execution/v1");
const valueNamespace = framedHash("kofun.id.namespace/v1", Buffer.from("kofun.namespace-id/v1\ntag=0\nname=value\n"));

function u16(n) {
    const bytes = Buffer.alloc(2);
    bytes.writeUInt16BE(n);
    return bytes;
}

function field(tag, bytes) {
    const header = Buffer.alloc(6);
    header.writeUInt16BE(tag);
    header.writeUInt32BE(bytes.length, 2);
    return Buffer.concat([header, bytes]);
}

function header(path) {
    const pkg = "kofun.package-id/v1\nkind=anonymous-single-file\nlogical-source=" + path + "\n";
    const module = "kofun.module-id-input/v1\npackage-payload-begin\n" + pkg + "package-payload-end\nkind=synthetic-root\n";
    return {
        edition: "kofun-2026",
        packageId: hash("kofun.id.package/v1", Buffer.from(pkg)),
        moduleId: hash("kofun.id.module/v1", Buffer.from(module)),
    };
}

export function functionId(path, name) {
    return hash("kofun.id.symbol/v1", field(0x8001, raw(header(path).moduleId)),
        field(0x8002, valueNamespace), field(0x8003, Buffer.from("function")), field(0x8004, Buffer.from(name)));
}

function primitive(name) {
    assert(["Int", "Bool", "Text"].includes(name));
    return { tag: "primitive", id: primitiveTypeId(name) };
}

export function instanceId(owner, args) {
    assert(args.length >= 1 && args.length <= 2);
    return hash("kofun.function-instantiation/v1", raw(owner), u16(args.length),
        ...args.map(name => encodeTypeRef(primitive(name))), u16(profile.length), profile);
}

// Re-seal after a targeted mutation without repairing any semantic fields.
export function seal(decl, template) {
    const blank = Buffer.alloc(32);
    const payload = encodeRecordPayload({ ...template, id: blank, bodyDigest: blank });
    // Omit the two leading IDs and trailing digest. Keep the Core length prefix.
    template.bodyDigest = hash("kofun.digest.generic-body/v3", encodeRecordPayload(decl), payload.subarray(64, -32));
    template.id = hash(DOMAINS.bodyTemplate, raw(decl.id), raw(template.bodyDigest));
}

export function records(path, { name, view, arity, parameters, modes, slot }) {
    assert(Number.isInteger(arity) && arity >= 1 && arity <= 2);
    assert(parameters.length >= 1 && parameters.length <= 8);
    assert(Number.isInteger(slot) && slot >= 0 && slot < parameters.length);
    assert(modes.length === parameters.length && modes.every(mode => [1, 2, 3].includes(mode)));
    const id = functionId(path, name);
    const binders = Array.from({ length: arity }, (_, i) => typeParameterId(id, i));
    function ref(type) {
        if (typeof type === "string") return primitive(type);
        assert(Number.isInteger(type) && type >= 0 && type < arity);
        return { tag: "parameter", id: binders[type] };
    }
    const result = ref(parameters[slot]);
    const decl = {
        kind: kind.GenericFunctionDeclaration, id, visibility: VISIBILITY[view], binders,
        parameters: parameters.map(ref), result, modes: [...modes], effects: 0, bounds: [],
        bodyAvailability: view === "public" ? AVAILABILITY.sourceFree : AVAILABILITY.packageOnly,
    };
    // Bits 0..7 track value positions, even for repeated binders. Bit 8 tracks the result.
    const mask = include => parameters.reduce((bits, type, i) => bits | (include(type) ? 1 << i : 0),
        include(parameters[slot]) ? 1 << 8 : 0);
    const template = {
        kind: kind.GenericBodyTemplate, declaration: id,
        typedCore: Buffer.concat([Buffer.from([1, 1]), u16(slot), Buffer.from([modes[slot]]), encodeTypeRef(result)]),
        binderMap: binders.map((binder, slot) => ({ binder, slot })),
        layoutInputs: mask(Number.isInteger), effectInputs: 0,
        cleanupInputs: mask(type => Number.isInteger(type) || type === "Text"),
    };
    seal(decl, template);
    return [decl, template, ...binders.map((binder, ordinal) => ({
        kind: kind.TypeBinder, id: binder, owner: id, binderKind: BINDER_KIND.type, ordinal,
    }))];
}

export function provider(path, declarations) {
    const views = { public: [], internal: [] };
    for (const declaration of declarations) {
        if (declaration.view !== "private") views[declaration.view].push(...records(path, declaration));
    }
    const document = {
        ...header(path), publicRecords: sortRecords(views.public), internalRecords: sortRecords(views.internal),
    };
    return { document, bytes: encodeDocument(document) };
}

// Encode test transport independently of the production reader.
function refBytes(type) {
    return typeof type === "string" ? encodeTypeRef(primitive(type)) : Buffer.from(type);
}

export function call(types, values, borrowed = 0) {
    const fields = [...types, ...values].map(type => {
        const ref = refBytes(type);
        assert(ref.length <= 255);
        return Buffer.concat([Buffer.from([ref.length]), ref]);
    });
    return Buffer.concat([Buffer.from([types.length, values.length]), u16(borrowed), ...fields]).toString("hex");
}

export function result(path, d, types, borrowed = 0) {
    const [decl, template] = records(path, d);
    const values = d.parameters.map(x => typeof x === "string" ? x : types[x]);
    assert.equal(types.length, d.arity);
    const positions = values.map((v, i) => v === "Text" ? 1 << i : 0);
    const bits = xs => xs.reduce((x, y) => x | y, 0);
    const taking = positions.map((bit, i) => d.modes[i] === 3 ? bit : 0);
    assert.equal(borrowed & bits(taking), 0);
    const answer = Buffer.concat([
        Buffer.from([decl.visibility]), raw(decl.id), raw(template.id), raw(template.bodyDigest),
        Buffer.from([d.arity]), ...decl.binders.map(raw), raw(instanceId(decl.id, types)),
        Buffer.from([values.length, d.slot, ...d.modes]), ...values.map(refBytes), refBytes(values[d.slot]),
        u16(template.layoutInputs), u16(template.cleanupInputs),
        u16(bits(positions) + (values[d.slot] === "Text" ? 256 : 0)),
        u16(bits(taking)), u16(bits(taking.filter((_, i) => i !== d.slot))),
    ]);
    return { answer, input: call(types, values, borrowed) };
}
