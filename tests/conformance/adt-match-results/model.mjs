import assert from "node:assert/strict";
import { fileId } from "../../../spec/generic-adt-hir-v1/model.mjs";
import { ownerId } from "../adt-pattern-hir/expected.mjs";

const owner = ownerId("item");
function modeFor(match) {
    return match.mode ?? (match.type === "Text" || match.type.startsWith("List[") ? "take" : "copy");
}

export function verify(sample, projection, ownership, logical) {
    const { name, source, expected } = sample;
    const lines = projection.split("\n");
    assert.equal(lines.at(-1), "");
    assert.equal(lines[0], "kofun-adt-match-results/v1");
    assert.equal(lines[1], "file|" + fileId(logical));
    const first = lines.findIndex(line => line.startsWith("snapshot|"));
    assert.ok(first > 2, name);
    const typed = lines.slice(2, first).map(line => line.split("|"));
    const flow = lines.slice(first, -1).map(line => line.split("|"));
    assert.deepEqual(lines.slice(first), ownership.split("\n").slice(2), name + " ownership edges");
    const rows = (kind, items = typed) => items.filter(row => row[0] === kind);
    const results = rows("result");
    const snapshots = rows("snapshot", flow);
    const joins = rows("join", flow);
    const arms = rows("arm-result");
    const bytes = Buffer.from(source);
    assert.equal(typed.length, results.length + arms.length, name);
    assert.equal(results.length, expected.matches.length, name);
    assert.equal(snapshots.length, results.length, name);
    assert.equal(joins.length, results.length, name);
    assert.equal(arms.length, expected.matches.reduce((sum, m) => sum + m.arms.length, 0), name);
    for (const [index, match] of expected.matches.entries()) {
        const id = owner + ".m" + index;
        const mode = modeFor(match);
        const access = match.access ?? "read";
        const { start, end } = match;
        const head = bytes.subarray(start, end).toString().match(/^match (?:take )?([vwu]) \{/);
        assert.ok(head, name + " subject");
        const binding = owner + ".l" + "vwu".indexOf(head[1]);
        assert.deepEqual(results[index], ["result", id, match.position, match.id, mode,
            binding, access, String(start), String(end)], name);
        assert.deepEqual(snapshots[index].slice(3), [access, binding, String(start), String(end)], name);
        assert.equal(snapshots[index][1], id, name);
        assert.deepEqual(joins[index], ["join", id, access === "take" ? "moved" : "available"], name);
        const values = arms.filter(row => row[1].startsWith(id + ".a"));
        assert.equal(values.length, match.arms.length, name);
        for (const [i, arm] of match.arms.entries()) {
            const key = id + ".a" + i;
            const returns = arm.kind === "return";
            assert.deepEqual(values[i], ["arm-result", key, arm.kind, returns ? "-" : match.id,
                returns ? "-" : mode, String(arm.start), String(arm.end)], name + " " + i);
            assert.equal(rows("select", flow).filter(row => row[1] === key).length, 1, name);
            const exits = rows("exit", flow).filter(row => row[1] === key);
            assert.ok(exits.some(row => row[2] === (returns ? "return" : "end")), name + " " + key);
        }
    }
    if (sample.cleanup === "transfer" || sample.cleanup === "drop") {
        const transfer = sample.cleanup === "transfer";
        const key = owner + ".m0.a";
        assert.deepEqual(rows("use", flow).map(row => row.slice(1, 3)),
            [[key + "0.b0", transfer ? "result" : "read"]]);
        assert.deepEqual(rows("drop", flow).map(row => row[1]), transfer ? [key + "1"] : [key + "0", key + "1"]);
    }
    if (sample.cleanup === "error") {
        const edge = rows("exit", flow).filter(row => row[1] === owner + ".m0.a0");
        assert.deepEqual(edge.map(row => row[2]), ["error", "end"]);
        assert.equal(Number(edge[0][3]), bytes.lastIndexOf("?"));
    }
    if (name === "guard-early") {
        const rollback = rows("rollback", flow);
        assert.deepEqual(rollback, [["rollback", owner + ".m0.a0.g0", "available"]]);
        assert.ok(flow.indexOf(rollback[0]) < flow.indexOf(rows("select", flow)[0]));
    }
}

// Change exactly one fact. The reference has to detect the defect without
// relying on disagreement between the two implementations.
export function mutations(sample, projection, ownership, logical) {
    const versions = {
        "box-return-ab-values": [["type", row => { row[3] = "bare"; }]],
        "take-text": [["mode", row => { row[4] = "read"; }], ["subject", row => { row[5] += "1"; }]],
        "inner-let": [["order", row => { row[1] += ".m1"; }], ["slot", row => { row[2] = "assign"; }]],
        "text-return-ab-early": [["termination", row => { row[2] = "value"; }, "arm-result"]],
        "text-return-ab-values": [["byte end", row => { row[6]--; }, "arm-result"]],
    }[sample.name] ?? [];
    for (const [description, mutate, kind = "result"] of versions) {
        const before = projection.split("\n");
        const n = before.findIndex(line => line.startsWith(kind + "|"));
        const row = before[n].split("|");
        mutate(row);
        before[n] = row.join("|");
        assert.throws(() => verify(sample, before.join("\n"), ownership, logical),
            assert.AssertionError, description);
    }
    return versions.length;
}
