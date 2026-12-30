// Derive nominal identities and byte spans directly from the fixture.
// These expressions have no nested calls. The erroneous RFC example is
// checked separately, including the outer call and not the trailing '?'.
import assert from "node:assert/strict";
import { bytes } from "../../../bootstrap/stage2/host-driver.mjs";
import { DOMAINS, framedHash } from "../../../spec/generic-record-hir-v1/model.mjs";

const profile = "kofun.environment-authority/compiler-v1";
const primitive = name => framedHash(DOMAINS.primitive, Buffer.from(name));
const signatures = {
    "EnvironmentKey.parse": ["read", "Text", "-", "-", "EnvironmentKey", "InvalidEnvironmentKey"],
    "Environment.authorize": ["edit", "RootAuthority", "read", "List[EnvironmentKey]",
        "EnvironmentAuthority", "EnvironmentGrantError"],
    "Environment.partition": ["take", "EnvironmentAuthority", "read", "List[EnvironmentKey]",
        "EnvironmentPartition", "EnvironmentAttenuationFailure"],
    "Environment.restrict": ["take", "EnvironmentAuthority", "read", "List[EnvironmentKey]",
        "EnvironmentAuthority", "EnvironmentAttenuationFailure"],
    "Environment.get": ["read", "EnvironmentAuthority", "read", "EnvironmentKey",
        "Option[Text]", "EnvironmentReadError"],
};

function operationId(qualified) {
    return framedHash("kofun.environment-authority/operation-v1",
        Buffer.from(profile + [qualified, ...signatures[qualified]].join("|")));
}

export function readOrigin({ owner, span }) {
    const ownerId = framedHash("kofun.stage2.authority-owner/v1", Buffer.from(owner));
    return ["io", operationId("Environment.get"), ownerId, ...span].join("|");
}

function binding(doc, at, name) {
    const before = doc.slice(0, at);
    const positions = ["Ok(", "Err(", "A(", "take ", "read ", "edit ", "read of ", "read key "].map(token => {
        const at = before.lastIndexOf(token + name + (token.endsWith("(") ? ")" : ":"));
        return at < 0 ? -1 : at + token.length;
    });
    const start = Math.max(...positions);
    assert.ok(start >= 0, name + " declaration");
    return start;
}

export function checkFacts({ name, source, owner, facts }, value) {
    const lines = value.split("\n");
    const rows = tag => lines.filter(line => line.startsWith(tag + "|"));
    if (!facts) {
        assert.deepEqual(rows("io"), [], name + " losing call");
        assert.equal(value, "", name + " failed transaction");
        return;
    }
    assert.deepEqual(rows("profile"), ["profile|" + profile], name);
    const doc = bytes(source);
    const calls = [...doc.matchAll(/(Environment(?:Key)?\.[A-Za-z]+)\(([^()]*)\)/g)];
    assert.equal(calls.length, facts.length, name);
    if (Array.isArray(owner)) assert.equal(owner.length, calls.length, name);
    const operations = [], operands = [], keys = [], reads = [], actions = [];
    for (const [index, call] of calls.entries()) {
        const ownerId = framedHash("kofun.stage2.authority-owner/v1",
            Buffer.from(Array.isArray(owner) ? owner[index] : owner));
        const at = call.index;
        const end = at + call[0].length;
        const [, qualified, raw] = call;
        const sig = signatures[qualified];
        const op = qualified.split(".")[1];
        const id = operationId(qualified);
        const [first, firstType, second, secondType, ok, err] = sig;
        const [expected, ...outcome] = facts[index].split("|");
        assert.equal(op, expected, name);
        operations.push(["operation", at, end, id, ownerId, op, primitive("Result[" + ok + "," + err + "]"),
            primitive(ok), primitive(err), ...outcome].join("|"));
        const args = [raw];
        if (second !== "-") {
            const comma = raw.indexOf(",");
            assert.ok(comma > 0);
            args.splice(0, 1, raw.slice(0, comma), raw.slice(comma + 1).trimStart());
        }
        let cursor = at + qualified.length + 1;
        for (const [i, arg] of args.entries()) {
            const mode = i === 0 ? first : second;
            const type = i === 0 ? firstType : secondType;
            const start = doc.indexOf(arg, cursor);
            const stop = start + arg.length;
            assert.ok(start >= cursor && stop <= end, name);
            const base = arg.replace(/^(take|edit|read) /, "").split(".")[0];
            const decl = (arg.startsWith('"') || arg.startsWith("[")) ? "-" : binding(doc, at, base);
            operands.push(["operand", at, i, mode, primitive(type), start, stop, decl].join("|"));
            if (i === 0 && op !== "parse") {
                actions.push(mode === "take" ? `move|0|${start}|${stop}` : `borrow|0|${mode}|${start}|${stop}|${end}`);
            }
            if (arg.startsWith("[")) {
                const items = [...arg.matchAll(/[a-z]+/g)];
                for (const [n, key] of items.entries()) {
                    const pos = start + key.index;
                    keys.push(["key-use", at, n, pos, pos + key[0].length, binding(doc, at, key[0])].join("|"));
                }
            }
            cursor = stop;
        }
        if (op === "get") reads.push(["io", id, ownerId, at, end].join("|"));
    }
    assert.deepEqual(rows("operation"), operations, name);
    assert.deepEqual(rows("operand"), operands, name);
    assert.deepEqual(rows("key-use"), keys, name);
    assert.deepEqual(rows("io"), reads, name);
    for (const line of actions) assert.ok(lines.includes(line), name + " expected " + line);
    assert.equal(rows("transfer").length, Number(/^fn main\(take root: RootAuthority\)/m.test(source)), name);
    assert.equal(rows("carrier").length, 1, name);
}

export function proveChecks(item, value) {
    const change = (test, candidate) => {
        assert.notEqual(candidate, value, item.name);
        assert.throws(() => checkFacts(test, candidate), assert.AssertionError, item.name);
    };
    if (item.name === "two-reads") {
        change(item, value.replace(/^(operation\|\d+\|\d+\|)[a-f0-9]+/m, "$1"));
        change(item, value.replace(/^io\|.*\n/m, ""));
        change(item, value.replace(/^move\|.*\n/m, ""));
        change(item, value.replace(/^key-use\|.*\n/m, ""));
    }
    if (item.name === "read-unknown") {
        change(item, value.replace("|?|?|dynamic|", "||?|dynamic|"));
    }
    if (item.name === "outside-pure") change(item, "io|unapproved\n");
}
