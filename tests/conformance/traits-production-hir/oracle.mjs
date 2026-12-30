// #1272. Read the unchanged dictionary fixtures and add concrete calls to
// both slots. Reorder users and implementations, keeping method slots fixed.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function positiveCases(directory = fileURLToPath(new URL("../", import.meta.url))) {
    const read = name => fs.readFileSync(path.join(directory, name + ".kofun"), "utf8");
    const equal = read("trait-dictionary-c11/equal_int");
    const ordered = read("trait-dictionary-c11/ordered_int");
    const parts = ordered.trimEnd().split("\n\n");
    assert.equal(parts.length, 4, "expected the trait, implementation and two bounded functions");
    const [trait, intImpl, same, earlier] = parts;
    const boolImpl = intImpl.replaceAll("Int", "Bool");
    const callers = type => ["same", "earlier"].map(fn =>
        `fn use_${fn}_${type.toLowerCase()}(a: ${type}, b: ${type}) -> Bool {\n` +
        `    return ${fn}[${type}](a, b)\n}`);
    const both = [...callers("Int"), ...callers("Bool")];
    const program = (...decls) => [trait, ...decls].join("\n\n") + "\n";
    const origins = read("traits/positive");
    const [localTrait, money, foreignTrait, duration, ...rest] = origins.split("\n\n");
    const importedFirst = [duration, foreignTrait, money, localTrait, ...rest].join("\n\n");
    return [
        { name: "equal_int", group: "equal", source: equal },
        { name: "ordered_int", group: "ordered", source: ordered },
        { name: "ordered_calls", group: "calls", source: program(intImpl, same, earlier, ...callers("Int")) },
        { name: "ordered_multi", group: "multi", source: program(intImpl, boolImpl, same, earlier, ...both) },
        { name: "ordered_reordered", group: "multi", source: program(boolImpl, intImpl, earlier, same, ...both.reverse()) },
        { name: "positive", group: "origins", source: origins },
        { name: "import_order", group: "origins", source: importedFirst },
        { name: "order_independence", group: "origins", source: read("traits/order_independence") },
        { name: "member_name_distinct_owners", group: "owners", source: read("traits/member_name_distinct_owners") },
        { name: "member_shared_parameter_names", group: "shared", source: read("traits/member_shared_parameter_names") },
    ];
}

// Keep the v2 field order, including references at each use. Only locations
// stay outside the semantic tuples. In particular, do not sort slot-methods.
const columns = {
    trait: "trait-id name package type-parameters methods span",
    type: "type-id name package alias span",
    "type-parameter": "type-parameter-id owner name index span",
    method: "method-id owner name slot parameters result span",
    "dictionary-descriptor": "descriptor-id trait abi slots slot-methods span",
    implementation: "implementation-id trait type-arguments self-type method span",
    dictionary: "dictionary-id descriptor implementation trait self-type slots span",
    "dictionary-entry": "dictionary slot method implementation-method span",
    function: "function-id name type-parameters parameters result span",
    bound: "owner type-parameter trait type-arguments span",
    "dictionary-parameter": "dictionary-parameter-id owner index descriptor discharges-bound trait span",
    "method-call": "caller method via-bound dictionary-parameter method-slot value-arguments result use-span",
    call: "caller callee type-arguments value-arguments result selected-implementation dictionary-arguments dictionary-parameter use-span declaration-span",
};

export function sortProjection(rows) {
    return [...rows].sort((a, b) => {
        const x = JSON.stringify(a);
        const y = JSON.stringify(b);
        return x < y ? -1 : x > y ? 1 : 0;
    });
}

export function legacyProjection(ir, source) {
    const input = Buffer.from(source);
    const lines = ir.toString().split("\n");
    assert.equal(lines.shift(), "kofun-traits-ir/v2");
    assert.equal(lines.pop(), "", "unterminated trait IR");
    assert.ok(lines.length, "empty trait IR");
    const rows = lines.map(line => {
        const [kind, ...fields] = line.split("|");
        const values = {};
        for (const field of fields) {
            const split = field.indexOf("=");
            const key = field.slice(0, split);
            const value = field.slice(split + 1);
            assert.ok(split > 0 && value && !Object.hasOwn(values, key), field);
            values[key] = value.startsWith("impl:") ? value.replace(/\/decl=\d+$/, "") : value;
        }
        assert.equal(Object.keys(values).join(" "), columns[kind], line);
        return { kind, values };
    });
    const types = new Map();
    for (const { kind, values: v } of rows) {
        if (kind === "type") types.set(v.name, v.alias === "none" ? v["type-id"] : v.alias);
        if (kind === "type-parameter") types.set(v.owner + "/" + v.name, v["type-parameter-id"]);
    }

    // v2 counts value parameters but does not emit their types. Recover the
    // signature from the declaration's byte span, resolving each type in the
    // *declaring* scope. Entry spans start at the concrete member name.
    function signature(kind, v) {
        assert.match(v.span, /^\d+\.\.\d+$/);
        const [start, end] = v.span.split("..").map(Number);
        assert.ok(start < end && end <= input.length, v.span);
        const header = input.subarray(start, end).toString().replace(/#.*/g, "");
        const match = /^(?:fn\s+)?(\w+)\s*(?:\[[^()]*\]\s*)?\(([^()]*)\)\s*->\s*(\w+)/.exec(header);
        assert.ok(match, header);
        assert.equal(match[1], v.name ?? v["implementation-method"]);
        const owner = v.owner ?? v["function-id"];
        function resolve(name) {
            if (["Bool", "Int", "Text"].includes(name)) return "builtin:" + name;
            const id = types.get(owner + "/" + name) ?? types.get(name);
            assert.ok(id, "unknown type " + name + " in " + header);
            return id;
        }
        const inputs = !match[2].trim() ? [] : match[2].split(",").map(param => {
            const type = /^\s*\w+\s*:\s*(\w+)\s*$/.exec(param);
            assert.ok(type, param);
            return resolve(type[1]);
        });
        const result = resolve(match[3]);
        if (kind === "dictionary-entry") return [inputs, result];
        assert.equal(String(inputs.length), v.parameters);
        assert.equal(result, v.result);
        return [inputs];
    }

    return sortProjection(rows.map(({ kind, values }) => {
        const tuple = [kind];
        for (const [key, value] of Object.entries(values)) {
            if (!key.endsWith("span")) tuple.push(value);
        }
        if (["method", "function", "dictionary-entry"].includes(kind)) {
            tuple.push(...signature(kind, values));
        }
        return tuple;
    }));
}
