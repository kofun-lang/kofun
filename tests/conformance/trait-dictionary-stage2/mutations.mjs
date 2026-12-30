import assert from "node:assert/strict";

// The Ordered fixture has two methods of identical type and a reversed
// implementation. Both the individual fields and their cross-links matter.
export function* mutations(hir) {
    const rows = hir.trimEnd().split("\n").map(line => line.split("|"));
    const first = kind => {
        const index = rows.findIndex(parts => parts[0] === kind);
        assert.notEqual(index, -1, kind);
        return index;
    };
    const edited = (index, count, ...items) => {
        const copy = [...rows];
        copy.splice(index, count, ...items);
        return copy;
    };
    const write = data => data.map(parts => parts.join("|")).join("\n") + "\n";
    const fields = {
        trait: [1, 2, 4, 5],
        "type-parameter": [1, 2, 4],
        method: [1, 2, 3, 4, 5, 6],
        "dictionary-descriptor": [1, 2, 3, 4],
        function: [1, 2, 3, 4, 5, 6, 7],
        bound: [1, 2, 3, 4],
        "dictionary-parameter": [1, 2, 3, 4, 5, 6],
        implementation: [1, 2, 3, 4, 5, 6],
        dictionary: [1, 2, 3, 4, 5, 6],
        "dictionary-entry": [1, 2, 3, 4, 5, 6, 7, 8],
        "method-call": [1, 2, 3, 4, 5, 6, 7, 8, 9],
        call: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        "tc-body": [1, 2, 3, 4, 5, 6, 7],
        "tc-target": [1, 2, 3, 4],
        "tc-argument": [1],
    };
    for (const [kind, indices] of Object.entries(fields)) {
        const index = first(kind);
        const original = rows[index];
        for (const field of indices) {
            const value = original[field];
            assert.notEqual(value, undefined);
            const damaged = [...original];
            damaged[field] = value === "0" ? "8" : /^\d+$/.test(value) ? "0" :
                value === "abi1" ? "abi2" : /^[a-f0-9]{64}$/.test(value) ? "0".repeat(64) : "different";
            yield [kind + "." + field, write(edited(index, 1, damaged))];
        }
    }

    for (const kind of ["dictionary-descriptor", "dictionary-entry", "dictionary",
                         "type-parameter", "tc-target", "tc-body", "method-call", "call"]) {
        const index = first(kind);
        yield ["missing " + kind, write(edited(index, 1))];
    }
    // A second parameter with the right owner and a matching count
    // must not stand in for the parameter derived from the function ID.
    const parameter = rows[first("dictionary-parameter")];
    const alias = [...parameter];
    alias[1] = "e".repeat(64);
    const orphan = [...rows[first("bound")]];
    orphan[1] = "d".repeat(64);
    const linked = (data) => {
        data.splice(first("tc-body"), 0, orphan, alias);
        return write(data);
    };
    for (const [kind, field] of [["call", 8], ["method-call", 4]]) {
        const index = first(kind);
        const call = [...rows[index]];
        assert.equal(call[field], parameter[1]);
        call[field] = alias[1];
        yield ["aliased parameter in " + kind, linked(edited(index, 1, call))];
    }
    yield ["orphan bound and parameter", linked([...rows])];

    // Check the canonical spelling even when the C compiler would
    // accept a different value, for example an octal integer.
    for (const [type, values] of [
        ["Int", ["", "013", "08", "9223372036854775808", "-1", "+1", "1_2"]],
        ["Bool", ["0", "TRUE", ""]],
    ]) {
        const index = rows.findIndex(row => row[0] === "tc-literal" && row[1] === type);
        assert.notEqual(index, -1);
        for (const value of values) {
            yield [type + " " + value, write(edited(index, 1, ["tc-literal", type, value]))];
        }
    }

    const slot = first("method-call");
    const other = rows.find(parts => parts[0] === "method-call" && parts[5] === "1");
    assert.equal(rows[slot][5], "0");
    const swapped = [...rows[slot]];
    swapped[2] = other[2];
    swapped[5] = other[5];
    yield ["coherent slot and MethodId swap", write(edited(slot, 1, swapped))];

    const abi = first("dictionary-descriptor");
    const reversed = [...rows[abi]];
    reversed[4] = reversed[4].split(",").reverse().join(",");
    yield ["reversed descriptor", write(edited(abi, 1, reversed))];
    const main = rows.find(parts => parts[0] === "function" && parts[2] === "main");
    const body = rows.findIndex(parts => parts[0] === "tc-body" && parts[3] === "main");
    assert.equal(rows[body + 1][0], "tc-literal");
    yield ["duplicate declaration and body", write([...edited(first("function"), 0, main),
        rows[body], rows[body + 1]])];
}

export function* textMutations(hir) {
    const rows = hir.trimEnd().split("\n");
    const index = rows.findIndex(line => line.startsWith("tc-literal|Text|"));
    assert.notEqual(index, -1);
    for (const value of ["", "0", '"open', '"a"b"', '"?"', '"\\0"', '"\\176"', '"\\"', '"a"\t']) {
        const copy = [...rows];
        copy[index] = "tc-literal|Text|" + value;
        yield ["Text " + value, copy.join("\n") + "\n"];
    }
}
