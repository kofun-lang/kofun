import assert from "node:assert/strict";

const carriers = { "builtin:Int": "int64_t", "builtin:Bool": "bool", "builtin:Text": "const char *" };

// Derive the instances and ABI from the standalone oracle's scoped IDs.
// The oracle never sees a C symbol or the production compiler's substitution.
function applications(ir) {
    const [header, ...lines] = ir.trimEnd().split("\n");
    assert.equal(header, "kofun-generics-ir/v1");
    const rows = lines.map(line => {
        const [kind, ...fields] = line.split("|");
        return { kind, ...Object.fromEntries(fields.map(item => item.split("="))) };
    });
    const byKind = kind => rows.filter(r => r.kind === kind);
    const functions = new Map(byKind("function").map(r => [r["function-id"], r]));
    const names = new Set([...functions.values()].map(f => f.name));
    const signatures = new Map();
    const defined = new Set();
    const calls = [];

    // Start at each ordinary function. Follow the oracle's scoped binder
    // substitutions through the caller environment, independently of the
    // compiler's source rewrite. Each body contributes edges exactly once.
    function visit(owner, bindings, caller) {
        const concrete = type => bindings.get(type) ?? type;
        for (const call of byKind("call").filter(r => r.caller === owner)) {
            const target = functions.get(call.callee);
            const types = new Map();
            let name = target.name;
            if (call["type-arguments"] !== "-") {
                const tuple = call["type-arguments"].split(",").map(concrete);
                for (const type of tuple) assert.ok(carriers[type], "unresolved type " + type);
                name = "gf_" + Buffer.byteLength(name) + "_" + name + "_" +
                    tuple.map(t => t.slice("builtin:".length)).join("_");
                while (names.has(name)) name += "x";
                for (const pair of call.substitution.split(",")) {
                    const [id, type] = pair.split("->");
                    types.set(id, concrete(type));
                }
            }
            const symbol = "kofun_fn_" + name;
            const parameters = byKind("parameter").filter(p => p.owner === call.callee);
            const args = parameters.map(p => carriers[types.get(p.type) ?? p.type]);
            const result = concrete(call.result);
            assert.equal(result, types.get(target.result) ?? target.result, "callee result " + name);
            assert.ok(carriers[result] && args.every(Boolean), "unsupported oracle signature for " + name);
            const signature = carriers[result] + " (*)(" + (args.join(", ") || "void") + ")";
            if (signatures.has(symbol)) assert.equal(signatures.get(symbol), signature, symbol);
            signatures.set(symbol, signature);
            calls.push(caller + " -> " + symbol);
            if (target["type-parameters"] !== "0" && !defined.has(symbol)) {
                defined.add(symbol);
                visit(call.callee, types, symbol);
            }
        }
    }
    for (const [owner, fn] of functions) {
        if (fn["type-parameters"] !== "0") continue;
        if (fn.name !== "main") defined.add("kofun_fn_" + fn.name);
        visit(owner, new Map(), fn.name === "main" ? "main" : "kofun_fn_" + fn.name);
    }
    assert.ok(calls.length > 0, "oracle has no applications");
    return { signatures, calls, defined };
}

// Prototypes do not count as definitions, and a mention in a comment,
// literal or unused-function cast cannot stand in for an actual call.
export function verifyInstances(emitted, ir) {
    const { signatures, calls, defined } = applications(ir);
    const code = emitted.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, " ");
    const definitions = [];
    const uses = [];
    let depth = 0;
    let caller;
    for (const hit of code.matchAll(/[{}]|\b(kofun_fn_\w+|main)\s*\(/g)) {
        if (hit[0] === "{") ++depth;
        else if (hit[0] === "}") {
            if (--depth === 0) caller = undefined;
        } else if (depth > 0) {
            uses.push(caller + " -> " + hit[1]);
        } else if (/^[^()]*\)\s*\{/.test(code.slice(hit.index + hit[0].length))) {
            caller = hit[1];
            if (caller !== "main") definitions.push(caller);
        }
    }
    assert.equal(depth, 0, "unbalanced C bodies");
    assert.deepEqual(definitions.sort(), [...defined].sort(), "one definition per declaration and concrete tuple");
    assert.deepEqual(uses.sort(), calls.sort(), "every explicit call uses its concrete function");
    return [...signatures].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([symbol, type]) =>
        '_Static_assert(_Generic(&' + symbol + ', ' + type + ': 1, default: 0), "' + symbol + ' ABI");\n'
    ).join("");
}
