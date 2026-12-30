// #1272. Compute IDs from logical declarations. All public inputs that
// represent IDs or encoded TypeRefs, and all outputs, are lowercase hex.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

function u16(value) {
    const bytes = Buffer.alloc(2);
    bytes.writeUInt16BE(value);
    return bytes;
}

function u32(value) {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(value);
    return bytes;
}

function raw(id) {
    assert.match(id, /^[0-9a-f]{64}$/);
    return Buffer.from(id, "hex");
}

// The module identity frame (#303), also used by #1674.
function hash(domain, ...parts) {
    const label = Buffer.from("kofun.id." + domain, "ascii");
    const payload = Buffer.concat(parts);
    return createHash("sha256").update("KOFUN\0").update(u16(label.length))
        .update(label).update(u32(payload.length)).update(payload).digest("hex");
}

function packagePayload(path, origin) {
    assert.ok(origin === "local" || origin === "foreign");
    const logical = origin === "foreign" ? "foreign/" + path : path;
    return "kofun.package-id/v1\nkind=anonymous-single-file\nlogical-source=" + logical + "\n";
}

export function packageId(path, origin = "local") {
    return hash("package/v1", Buffer.from(packagePayload(path, origin)));
}

function field(tag, value) {
    return Buffer.concat([u16(tag), u32(value.length), value]);
}

export function symbol(path, origin, kind, name) {
    assert.ok(["function", "trait", "type", "record", "adt"].includes(kind));
    assert.equal(name.normalize("NFC"), name);
    const module = hash("module/v1", Buffer.from(
        "kofun.module-id-input/v1\npackage-payload-begin\n" + packagePayload(path, origin) +
        "package-payload-end\nkind=synthetic-root\n"));
    const ns = kind === "function" ? "0\nname=value" : "1\nname=type";
    const namespace = hash("namespace/v1", Buffer.from("kofun.namespace-id/v1\ntag=" + ns + "\n"));
    return hash("symbol/v1", field(0x8001, raw(module)), field(0x8002, raw(namespace)),
        field(0x8003, Buffer.from(kind)), field(0x8004, Buffer.from(name)));
}

export function primitive(name) {
    assert.ok(["Bool", "Int", "Text", "Unit"].includes(name));
    return hash("primitive/v1", Buffer.from(name, "ascii"));
}

export function parameter(owner, ordinal = 0) {
    return hash("type-parameter/v3", raw(owner), Buffer.of(1), u16(ordinal));
}

// Resolve a legacyProjection type in the bounded profile. KIF sequences use
// u16be counts, including the empty argument list on each nominal leaf.
export function typeRef(path, type) {
    const parts = type.split(":");
    if (parts[0] === "builtin" && parts.length === 2) return "01" + primitive(parts[1]);
    if (parts[0] === "nominal" && parts.length === 3) {
        return "03" + symbol(path, parts[1], "type", parts[2]) + "0000";
    }
    assert.equal(parts[0], "type-parameter");
    assert.equal(parts.at(-1), "0");
    if (parts[1] === "function" && parts.length === 4) {
        return "02" + parameter(symbol(path, "local", "function", parts[2]));
    }
    assert.equal(parts[1], "trait");
    assert.equal(parts.length, 5);
    return "02" + parameter(symbol(path, parts[2], "trait", parts[3]));
}

// This is the HIR coherence key. The KIF implementation record stores the
// resulting ID separately from visibility and method body digests.
export function implementation(path, traitId, argument, receiver) {
    for (const ref of [argument, receiver]) assert.match(ref, /^(?:01[0-9a-f]{64}|03[0-9a-f]{64}0000)$/);
    return hash("implementation/v1", raw(packageId(path)), raw(traitId),
        u16(1), Buffer.from(argument, "hex"), Buffer.from(receiver, "hex"),
        u16(0), u16(0), Buffer.of(1));
}

// The HIR descriptor identifies the trait's ordered slots within ABI 1.
// The exported KIF DictionaryAbi record additionally carries signatures.
export function method(owner, slot, name) {
    assert.equal(name.normalize("NFC"), name);
    return hash("method/v1", raw(owner), u16(slot), Buffer.from(name));
}

export function descriptor(owner) {
    return hash("dictionary-descriptor/v1", raw(owner), u16(1));
}

export function dictionary(impl) {
    return hash("dictionary/v1", raw(impl), u16(1));
}

export function dictionaryParameter(owner) {
    return hash("dictionary-parameter/v1", raw(owner), u16(0));
}
