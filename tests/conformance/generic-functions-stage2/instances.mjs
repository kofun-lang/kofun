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
    const names = new Set(rows.filter(r => r.kind === "function").map(r => r.name));
    const signatures = new Map();
    const calls = [];
    for (const call of rows.filter(r => r.kind === "call")) {
        let name = call.callee.slice("function:".length);
        const types = new Map();
        if (call["type-arguments"] !== "-") {
            const tuple = call["type-arguments"].split(",").map(t => t.slice("builtin:".length));
            name = "gf_" + Buffer.byteLength(name) + "_" + name + "_" + tuple.join("_");
            while (names.has(name)) name += "x";
            for (const pair of call.substitution.split(",")) {
                const [id, type] = pair.split("->");
                types.set(id, type);
            }
        }
        const symbol = "kofun_fn_" + name;
        const parameters = rows.filter(r => r.kind === "parameter" && r.owner === call.callee);
        const args = parameters.map(p => carriers[types.get(p.type) ?? p.type]);
        assert.ok(carriers[call.result] && args.every(Boolean), "unsupported oracle signature for " + name);
        const signature = carriers[call.result] + " (*)(" + (args.join(", ") || "void") + ")";
        if (signatures.has(symbol)) assert.equal(signatures.get(symbol), signature, symbol);
        signatures.set(symbol, signature);
        calls.push(symbol);
    }
    assert.ok(calls.length > 0, "oracle has no applications");
    const defined = new Set(signatures.keys());
    for (const fn of rows.filter(r => r.kind === "function" && r["type-parameters"] === "0")) {
        if (fn.name !== "main") defined.add("kofun_fn_" + fn.name);
    }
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
    for (const hit of code.matchAll(/[{}]|\b(kofun_fn_\w+)\s*\(/g)) {
        if (hit[0] === "{") ++depth;
        else if (hit[0] === "}") --depth;
        else if (depth > 0) uses.push(hit[1]);
        else if (/^[^()]*\)\s*\{/.test(code.slice(hit.index + hit[0].length))) definitions.push(hit[1]);
    }
    assert.equal(depth, 0, "unbalanced C bodies");
    assert.deepEqual(definitions.sort(), [...defined].sort(), "one definition per declaration and concrete tuple");
    assert.deepEqual(uses.sort(), calls.sort(), "every explicit call uses its concrete function");
    return [...signatures].map(([symbol, type]) =>
        '_Static_assert(_Generic(&' + symbol + ', ' + type + ': 1, default: 0), "' + symbol + ' ABI");\n'
    ).join("");
}
