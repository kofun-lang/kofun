// #1272. Independently locate the declarations and calls in positiveCases().
// These fixtures have ASCII identifiers and a single return in each body.
// Latin-1 indexing keeps byte offsets exact even after a UTF-8 comment.
import assert from "node:assert/strict";
import * as ids from "./ids.mjs";
import { sortProjection } from "./oracle.mjs";

function declarations(source) {
    const tokens = [...Buffer.from(source).toString("latin1").matchAll(/#[^\n]*|"[^"]*"|->|\w+|\S/g)]
        .filter(t => t[0][0] !== "#");
    let i = 0;
    const peek = () => tokens[i]?.[0];
    const start = () => tokens[i].index;
    const span = from => [from, tokens[i - 1].index + tokens[i - 1][0].length];
    function take(expected) {
        const word = tokens[i++][0];
        if (expected) assert.equal(word, expected);
        return word;
    }
    function read(kind) {
        const origin = peek() === "foreign" ? take() : "local";
        const at = start();
        const item = { origin, kind: take(kind), name: take() };
        if (item.kind === "impl") {
            take("[");
            item.argument = take();
            take("]");
            take("for");
            item.self = take();
        } else if (peek() === "[") {
            take("[");
            const binder = start();
            item.binder = take();
            item.binderSpan = span(binder);
            if (peek() === ":") {
                const colon = start();
                take(":");
                item.bound = take();
                take("[");
                take(item.binder);
                take("]");
                item.boundSpan = span(colon);
            }
            take("]");
        }
        if (item.kind === "impl" || item.kind === "trait") {
            take("{");
            item.members = [];
            while (peek() !== "}") item.members.push(read("fn"));
            take("}");
        } else if (item.kind === "fn") {
            take("(");
            item.args = new Map();
            while (peek() !== ")") {
                const label = take();
                take(":");
                item.args.set(label, take());
                if (peek() !== ")") take(",");
            }
            take(")");
            take("->");
            item.result = take();
            if (peek() === "{") {
                take("{");
                take("return");
                const use = start();
                item.expr = [];
                while (peek() !== "}") item.expr.push(take());
                item.useSpan = span(use);
                take("}");
            }
        } else {
            assert.equal(item.kind, "type");
        }
        item.span = span(at);
        return item;
    }
    const result = [];
    while (peek()) result.push(read());
    return result;
}

export function productionProjection(data, source, logicalPath) {
    const lines = Buffer.from(data).toString("utf8").split("\n");
    assert.equal(lines.shift(), "kofun-trait-hir/v1");
    assert.equal(lines.pop(), "", "unterminated trait HIR");
    assert.ok(lines.length, "empty trait HIR");
    const tuples = [];
    // Pair each tuple with its complete wire representation, before dropping
    // source coordinates or sorting. Nothing in the HIR is ignored.
    function check(tuple, ...fields) {
        const line = lines[tuples.length];
        assert.ok(line, "missing " + tuple[0]);
        assert.deepEqual(line.split("|"), [tuple[0], ...fields.map(String)]);
        tuples.push(tuple);
    }

    const decls = declarations(source);
    const traits = new Map(), functions = new Map(), implementations = new Map();
    const types = new Map(["Int", "Bool", "Text", "Unit"].map(t => [t, "builtin:" + t]));
    const ref = type => ids.typeRef(logicalPath, type);
    for (const d of decls) {
        const { name, origin } = d;
        if (d.kind === "type") {
            types.set(name, "nominal:" + origin + ":" + name);
        } else if (d.kind !== "impl") {
            const trait = d.kind === "trait";
            (trait ? traits : functions).set(name, d);
            d.key = trait ? "trait:" + origin + ":" + name : "function:" + name;
            d.id = ids.symbol(logicalPath, origin, trait ? "trait" : "function", name);
            d.parameter = d.binder ? ids.parameter(d.id) : "";
            d.variable = "type-parameter:" + d.key + ":0";
            if (trait) d.descriptor = "dictionary-descriptor:abi1/" + d.key;
            else d.dictionary = "dictionary-parameter:" + d.key + ":0";
        }
    }
    function signature(fn, owner, argument = owner?.variable) {
        const resolve = type => type === owner?.binder ? argument : types.get(type);
        return [[...fn.args.values()].map(resolve), resolve(fn.result)];
    }
    function binder(d) {
        check(["type-parameter", d.variable, d.key, d.binder, "0"],
            d.parameter, d.id, d.binder, 0, ...d.binderSpan);
    }
    for (const d of decls) {
        const { name, origin, key, id, parameter } = d;
        if (d.kind === "type") {
            const type = types.get(name);
            check(["type", type, name, origin, "none"], name, origin, name, ref(type));
        } else if (d.kind === "trait") {
            const count = String(d.members.length);
            check(["trait", key, name, origin, "1", count], id, name, origin, parameter, count, ...d.span);
            binder(d);
            for (const [slot, member] of d.members.entries()) {
                const [inputs, result] = signature(member, d);
                member.key = "method:" + key + ":" + slot;
                member.id = ids.method(id, slot, member.name);
                check(["method", member.key, key, member.name, String(slot), String(inputs.length), result, inputs],
                    member.id, id, member.name, slot, inputs.map(ref).join(","), ref(result), ...member.span);
            }
            check(["dictionary-descriptor", d.descriptor, key, "abi1", count, d.members.map(m => m.key).join(",")],
                ids.descriptor(id), id, "abi1", d.members.map(m => m.id).join(","));
        } else if (d.kind === "fn") {
            const [inputs, result] = signature(d, d);
            check(["function", key, name, parameter ? "1" : "0", String(inputs.length), result, inputs],
                id, name, parameter, inputs.map(ref).join(","), ref(result), ...d.span);
            if (parameter) binder(d);
            if (!d.bound) continue;
            const trait = traits.get(d.bound);
            check(["bound", key, d.variable, trait.key, d.variable],
                id, parameter, trait.id, ref(d.variable), ...d.boundSpan);
            check(["dictionary-parameter", d.dictionary, key, "0", trait.descriptor, d.variable, trait.key],
                ids.dictionaryParameter(id), id, 0, ids.descriptor(trait.id), parameter, trait.id);
        }
    }

    for (const d of decls.filter(d => d.kind === "impl")) {
        const trait = traits.get(d.name);
        const arg = types.get(d.argument), self = types.get(d.self);
        const key = "abi1/package:local/" + trait.key + "/args=" + arg + "/self=" + self;
        const id = ids.implementation(logicalPath, trait.id, ref(arg), ref(self));
        assert.ok(!implementations.has(id), "duplicate implementation");
        implementations.set(id, key);
        const names = d.members.map(m => m.name).join(",");
        const count = String(trait.members.length);
        assert.equal(d.members.length, trait.members.length);
        check(["implementation", "impl:" + key, trait.key, arg, self, names],
            id, trait.id, ref(arg), ref(self), names, ...d.span);
        check(["dictionary", "dictionary:" + key, trait.descriptor, "impl:" + key, trait.key, self, count],
            ids.dictionary(id), ids.descriptor(trait.id), id, trait.id, ref(self), count);
        // The preceding implementation lists methods in source order. Entries
        // must instead follow the trait's slots even for a reversed impl.
        for (const [slot, method] of trait.members.entries()) {
            const member = d.members.find(m => m.name === method.name);
            assert.ok(member, method.name);
            const [inputs, result] = signature(member);
            assert.deepEqual([inputs, result], signature(method, trait, arg));
            check(["dictionary-entry", "dictionary:" + key, String(slot), method.key, member.name, inputs, result],
                ids.dictionary(id), slot, method.id, member.name, inputs.map(ref).join(","), ref(result), ...member.span);
        }
    }

    for (const caller of functions.values()) {
        const [name, op, target, ...args] = caller.expr;
        const method = op === ".";
        if (!method) {
            assert.equal(op, "[");
            assert.equal(args.shift(), "]");
        }
        assert.equal(args.shift(), "(");
        assert.equal(args.pop(), ")");
        const [locals, result] = signature(caller, caller);
        const values = new Map([...caller.args.keys()].map((label, i) => [label, locals[i]]));
        const inputs = args.filter(t => t !== ",").map(label => values.get(label));
        const count = String(inputs.length);
        if (method) {
            assert.equal(caller.bound, name);
            const trait = traits.get(name);
            const slot = trait.members.findIndex(m => m.name === target);
            assert.ok(slot >= 0, target);
            const member = trait.members[slot];
            assert.deepEqual([inputs, result], signature(member, trait, caller.variable));
            check(["method-call", caller.key, member.key, caller.variable, caller.dictionary, String(slot), count, result],
                caller.id, member.id, caller.parameter, ids.dictionaryParameter(caller.id), slot,
                count, ref(result), ...caller.useSpan);
        } else {
            const callee = functions.get(name);
            const arg = types.get(target);
            assert.deepEqual([inputs, result], signature(callee, callee, arg));
            const selected = ids.implementation(logicalPath, traits.get(callee.bound).id, ref(arg), ref(arg));
            const key = implementations.get(selected);
            assert.ok(key, "missing implementation for " + target);
            check(["call", caller.key, callee.key, arg, count, result, "impl:" + key, "dictionary:" + key, callee.dictionary],
                caller.id, callee.id, ref(arg), count, ref(result), selected, ids.dictionary(selected),
                ids.dictionaryParameter(callee.id), ...caller.useSpan);
        }
    }
    assert.equal(tuples.length, lines.length, "unexpected trailing trait HIR");
    return sortProjection(tuples);
}
