// Independent, structured expectations for nested.kofun. Names below are
// displays. The nominal preimages are shared with the frozen TypeRef oracle.
import assert from "node:assert/strict";
import { declarationTypeId, fileId, framedHash, primitiveTypeId } from "../../../spec/generic-adt-hir-v1/model.mjs";

const unit = "unit.kofun";
const envelope = declarationTypeId(unit, "Envelope", "adt");
const maybe = declarationTypeId(unit, "Maybe", "adt");
const int = primitiveTypeId("Int");
const payload = (owner, ordinal) => owner + ".c" + ordinal + ":0";
const inside = payload(envelope, 1);
const path = inside + "," + payload(maybe, 1);

export function ownerId(name) {
    return framedHash("kofun.stage2.pattern-owner/v1", Buffer.from(unit + "\n" + name));
}

export function expected(source, logical, item = "item", present = "Present") {
    const bytes = Buffer.from(source);
    const rows = ["kofun-adt-pattern-hir/v1", "file|" + fileId(logical)];
    const row = (...fields) => rows.push(fields.join("|"));
    function find(text, from = 0) {
        const index = bytes.indexOf(text, from);
        assert.ok(index >= 0, "missing " + text);
        return index;
    }
    let at, match, mode;
    function start(name, access, type, local) {
        const owner = ownerId(name);
        mode = access;
        match = owner + ".m0";
        at = find("match ", find("fn " + name + "("));
        const end = find("\n    }", at) + 6;
        row("match", match, type, mode, owner + ".l" + local, at, end);
    }
    // Children are in source order. Pattern numbers are local postorder,
    // independent of any other match or arm in the input file.
    const node = (kind, display, type, field = "-", ordinal = null, children = []) =>
        ({ kind, display, type, field, ordinal, children });
    const binding = name => node("binding", name, int, path);
    const wrap = child => node("constructor", "Wrap", envelope, "-", 1, [child]);
    const some = child => node("constructor", present, maybe, inside, 1, [child]);
    const group = child => node("parenthesized", "-", envelope, "-", null, [child]);
    const or = (a, b) => node("or", "-", envelope, "-", null, [a, b]);
    function arm(index, root, guard = "", use = "") {
        const id = match + ".a" + index;
        let count = 0;
        const leaves = [];
        function locate(n) {
            const token = n.kind === "parenthesized" ? "(" : n.display;
            if (n.kind !== "or") {
                n.start = find(token, at);
                at = n.start + Buffer.byteLength(token);
            }
            if (n.kind === "constructor" && n.children.length) at = find("(", at) + 1;
            for (const child of n.children) locate(child);
            if (n.kind === "or") n.start = n.children[0].start;
            else if (n.children.length) at = find(")", at) + 1;
            n.end = at;
            n.id = id + ".p" + count++;
            n.binding = n.kind === "binding" ? id + ".b0" : "-";
            if (!n.children.length) leaves.push(n);
        }
        locate(root);
        const end = find("}", at) + 1;
        row("arm", id, root.id, root.start, end);
        function emit(n, parent) {
            const ctor = n.ordinal === null ? "-" : n.type + ".c" + n.ordinal;
            row("node", n.id, parent, n.kind, n.type, ctor, n.field, mode, n.binding,
                n.display, n.start, n.end);
            for (const child of n.children) emit(child, n.id);
        }
        emit(root, "-");
        leaves.forEach((leaf, i) => row("alternative", id + ".o" + i, leaf.id, leaf.binding));
        const first = leaves[0];
        if (first.binding !== "-") {
            row("binding", first.binding, first.display, first.type, first.field, mode, first.start, first.end);
        }
        if (guard) {
            const from = find(guard, at);
            row("guard", id + ".g0", from, from + Buffer.byteLength(guard));
            const value = find(first.display, from);
            row("use", first.binding, value, value + Buffer.byteLength(first.display));
        }
        if (use) {
            const value = find(use, at) + Buffer.byteLength(use) - Buffer.byteLength(first.display);
            row("use", first.binding, value, value + Buffer.byteLength(first.display));
        }
        at = end;
    }
    start("classify", "read", envelope, 1);
    arm(0, or(wrap(some(binding(item))), group(wrap(some(binding(item))))),
        "if " + item + " > 0", "before: Int = " + item);
    arm(1, or(wrap(node("constructor", "Missing", maybe, inside, 0)),
        node("constructor", "Empty", envelope, "-", 0)));
    arm(2, wrap(some(node("int-literal", "0", int, path))));
    arm(3, node("binding", "rest", envelope));
    start("consume", "take", maybe, 0);
    const whole = node("binding", "n", int, payload(maybe, 1));
    arm(0, node("constructor", present, maybe, "-", 1, [whole]), "", "return n");
    arm(1, node("wildcard", "_", maybe));
    return rows.join("\n") + "\n";
}
