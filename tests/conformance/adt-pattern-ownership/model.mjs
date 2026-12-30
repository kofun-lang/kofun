// #1285. Reconstruct the obligations from typed arms before looking at the
// ownership trace. No compiler routines supply the transition rules.
import assert from "node:assert/strict";
import { constructedTypeId, declarationTypeId, primitiveTypeId } from "../../../spec/generic-adt-hir-v1/model.mjs";

const primitives = ["Int", "Bool", "Unit"].map(primitiveTypeId);
function rows(text) {
    assert.ok(text.endsWith("\n"));
    return text.slice(0, -1).split("\n").map(line => line.split("|"));
}
function patterns(hir, copyType) {
    const copies = new Set(primitives);
    if (copyType) {
        const [name, kind, ...parameters] = copyType;
        const owner = declarationTypeId("unit.kofun", name, kind);
        const args = parameters.map(type => ({ tag: "primitive", id: primitiveTypeId(type) }));
        copies.add(args.length ? constructedTypeId(owner, args) : owner);
    }
    const [version, file, ...lines] = rows(hir);
    assert.deepEqual(version, ["kofun-adt-pattern-hir/v1"]);
    const matches = [];
    let current, arm;
    for (const row of lines) {
        switch (row[0]) {
        case "match":
            current = { snapshot: ["snapshot", ...row.slice(1)], arms: [], mode: row[3] };
            matches.push(current);
            break;
        case "arm":
            arm = { id: row[1], alternatives: [], uses: [], start: +row[3], end: +row[4] };
            current.arms.push(arm);
            break;
        case "binding":
            assert.equal(row[5], current.mode);
            assert.equal(row[1], arm.id + ".b0");
            if (current.mode === "take") assert.ok(!row[4].includes(","), "partial take");
            arm.binding = [...row, copies.has(row[3]) ? "copy" : "owned"];
            break;
        case "guard":
            arm.guard = row;
            break;
        case "use":
            arm.uses.push(row);
            break;
        case "alternative":
            arm.alternatives.push(row[3]);
            break;
        case "node": break;
        default: assert.fail("unexpected typed pattern row " + row[0]);
        }
    }
    return { file, matches };
}

// "whole" owns one cleanup until a move, an exit, or an error return.
// "borrow" never owns cleanup. A failed guard has only the original owner.
function replay(arm, mode, next, peek, events, starts) {
    const id = arm.id;
    const binding = arm.binding?.[1] ?? "-";
    assert.ok(arm.alternatives.length > 0);
    assert.ok(arm.alternatives.every(other => other === binding));
    next(["arm", id, String(arm.alternatives.length)]);
    if (arm.binding) next(arm.binding);
    const uses = arm.uses.slice();
    let reservation;
    function access(phase, state) {
        const [tag, role, action, from, to] = peek();
        assert.equal(tag, "use");
        assert.deepEqual(uses.shift(), ["use", role, from, to]);
        assert.equal(role, binding);
        assert.ok(+from >= arm.start && +from < +to && +to <= arm.end);
        assert.notEqual(state, "moved", "use after transfer");
        const copy = arm.binding.at(-1) === "copy";
        if (action === "reserve") {
            assert.equal(phase, "selected");
            assert.equal(state, "whole");
            assert.ok(!reservation);
            reservation = starts.get(peek(1)[2]);
            assert.equal(reservation.mode, "take");
            assert.equal(reservation.snapshot[4], binding);
            assert.ok(+from > +reservation.snapshot[5] && +to <= reservation.arms[0].start);
        } else if (action === "move" || action === "result") {
            assert.equal(phase, "selected", "guard transferred a payload");
            assert.equal(state, "whole", "borrow transferred a payload");
            assert.ok(!copy, "copy needs no move");
            state = "moved";
        } else {
            assert.equal(action, copy ? "copy" : "read");
        }
        if (phase === "guard") assert.ok(+to <= +arm.guard[3]);
        else if (arm.guard) assert.ok(+from >= +arm.guard[3]);
        next(["use", role, action, from, to]);
        events.push(phase === "guard" ? "guard-" + action : action);
        return state;
    }
    if (arm.guard) {
        next(arm.guard);
        while (peek()[0] === "use") access("guard", "borrow");
        next(["rollback", arm.guard[1], "available"]);
        events.push("rollback");
    }
    next(["select", id, mode]);
    let state = mode === "take" ? "whole" : "borrow";
    const stack = [];
    while (state !== "done" || stack.length) {
        const [tag, target, value] = peek();
        if (tag === "use") {
            assert.notEqual(state, "done");
            state = access("selected", state);
            continue;
        }
        assert.equal(target, id);
        if (tag === "transfer") {
            const branch = stack.at(-1);
            assert.equal(value, branch.at);
            assert.equal(state, "whole");
            assert.ok(branch.reserved && !branch.transferred);
            branch.transferred = true;
            next([tag, id, value]);
            events.push(tag);
            state = "moved";
            continue;
        }
        if (tag === "fork" || tag === "else" || tag === "merge") {
            next([tag, id, value]);
            if (tag === "fork") {
                assert.notEqual(state, "done");
                const nested = starts.get(value);
                if (reservation) assert.equal(nested, reservation);
                stack.push({ initial: state, at: value, joined: "done", seen: 0,
                    count: nested?.arms.length ?? 2, reserved: !!reservation, transferred: false });
                reservation = undefined;
            } else {
                const branch = stack.at(-1);
                assert.equal(value, branch.at);
                assert.equal(branch.transferred, branch.reserved, "missing selected transfer");
                if (branch.joined === "done") branch.joined = state;
                else if (state !== "done") assert.equal(branch.joined, state, "incompatible join");
                branch.seen++;
                if (tag === "else") {
                    assert.ok(branch.seen < branch.count);
                    branch.transferred = false;
                    state = branch.initial;
                } else {
                    assert.equal(branch.seen, branch.count);
                    stack.pop();
                    state = branch.joined;
                }
            }
            events.push(tag);
            continue;
        }
        assert.notEqual(state, "done");
        if (state === "whole") {
            next(["drop", id, value]);
            events.push("drop");
        }
        const [, , kind, at] = peek();
        assert.ok(["return", "error", "value", "end"].includes(kind));
        assert.ok(+at >= arm.start && +at <= arm.end);
        if (state === "whole") assert.equal(value, at, "mismatched cleanup site");
        next(["exit", id, kind, at]);
        events.push(kind);
        if (kind !== "error") state = "done";
    }
    assert.equal(reservation, undefined);
    assert.deepEqual(uses, []);
}

export function verify(hir, trace, copyType) {
    const { file, matches } = patterns(hir, copyType);
    const input = rows(trace);
    const peek = (index = 0) => input[index] ?? [];
    const starts = new Map(matches.map(match => [match.snapshot[5], match]));
    const next = expected => assert.deepEqual(input.shift(), expected);
    next(["kofun-adt-pattern-ownership/v1"]);
    next(file);
    const events = [];
    for (const { snapshot, arms, mode } of matches) {
        next(snapshot);
        for (const arm of arms) {
            const path = [];
            replay(arm, mode, next, peek, path, starts);
            events.push(path.join(" "));
        }
        next(["join", snapshot[1], mode === "take" ? "moved" : "available"]);
    }
    assert.deepEqual(input, []);
    return events;
}

// These changes preserve the well-formed rows. They must fail on ownership.
export function proveModel(hir, trace) {
    verify(hir, trace);
    const reject = changed => {
        assert.notEqual(changed, trace);
        assert.throws(() => verify(hir, changed), assert.AssertionError);
    };
    if (trace.includes("|reserve|")) {
        reject(trace.replace(/^transfer\|.*\n/m, ""));
        reject(trace.replace(/^transfer\|.*\n/m, "$&$&"));
        reject(trace.replace(/^(use\|.*\|read\|.*\n)(transfer\|.*\n)/m, "$2$1"));
        reject(trace.replace("|reserve|", "|move|"));
        return;
    }
    reject(trace.replace(/^(use\|[^|]+\|)read\|/m, "$1move|"));
    reject(trace.replace(/^drop\|.*\n/m, ""));
    reject(trace.replace(/^drop\|.*\n/m, "$&$&"));
    reject(trace.replace(/^rollback\|.*\n/m, ""));
    reject(trace.replace(/^(binding\|[^|]+\|[^|]+\|[^|]+\|)[^|]+\|/m, "$1-|"));
    reject(trace.replace(/^(snapshot\|.*\n)/m, "$1$1"));
    reject(trace.replace(/\|moved\n$/, "|available\n"));
}
