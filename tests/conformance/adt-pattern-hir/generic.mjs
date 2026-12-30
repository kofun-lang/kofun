// #1283. The generic model owns substitution and the canonical ID preimages.
// Spell out the patterns independently, including the declaration order of
// the constructors and the exact byte ranges of their uses.
import assert from "node:assert/strict";
import { buildDocument, constructedTypeId, declarationTypeId, fileId, primitiveTypeId }
    from "../../../spec/generic-adt-hir-v1/model.mjs";
import { ownerId } from "./expected.mjs";

const unit = "unit.kofun";
const wrap = "type Wrap[A, B] = | Empty | Hold(inner: Choice[B, A])";
const choice = "type Choice[X, Y] = | Left(x: X) | Right(y: Y)";
const readOne = `fn read_one(v: Wrap[Int, Text]) -> Int {
    match v {
        Hold(Right(n)) | (Hold(Right(n))) if n > 0 => { return n },
        _ => { return 0 },
    }
}`;
const swapped = `fn swapped(v: Wrap[Text, Int]) -> Int {
    match v { Hold(Left(n)) => { return n }, _ => { return 0 }, }
}`;
const repeated = `fn repeated(v: Wrap[Text, Int]) -> Text {
    match v { Hold(Right(word)) => { return word }, rest => { return "none" }, }
}`;
const consume = `fn consume(other: Choice[Text, Int], take v: Wrap[Int, Text]) -> Choice[Text, Int] {
    match take v { Hold(pair) | (Hold(pair)) => { return pair }, _ => { return other }, }
}`;
const nested = `fn inspect(v: Wrap[Int, Text]) -> Int {
    match v {
        Hold(pair) => {
            match pair { Right(n) => { return n }, _ => { return 0 }, }
        },
        _ => { return 0 },
    }
}`;

export function genericCases() {
    const program = (...blocks) => [...blocks, "fn main() {}", ""].join("\n");
    const source = program(wrap, choice, readOne, swapped);
    return [
        { name: "generic-swap", source, file: unit },
        { name: "generic-declarations", source: program(choice, wrap, readOne, swapped), file: unit },
        { name: "generic-discovery", source: program(wrap, choice, swapped, readOne), file: unit },
        { name: "generic-forward", source: program(swapped, readOne, choice, wrap), file: unit },
        // Reuse Choice's binder spellings in reverse order under another owner.
        { name: "generic-alpha", source: source.replaceAll(/\b[AB]\b/g, x => x === "A" ? "Y" : "X")
            .replaceAll(/\bv\b/g, "value"), file: unit },
        { name: "generic-remapped", source, file: "src/比較.kofun" },
        { name: "generic-repeat", source: program(wrap, choice, readOne, swapped, repeated), file: unit },
        { name: "generic-take", source: program(wrap, choice, consume), file: unit },
        { name: "generic-inner", source: program(wrap, choice, nested), file: unit },
    ];
}

const wrapId = declarationTypeId(unit, "Wrap", "adt");
const choiceId = declarationTypeId(unit, "Choice", "adt");
const hold = wrapId + ".c1";
const inside = hold + ":0";
const primitive = name => ({ tag: "primitive", id: primitiveTypeId(name) });
const int = primitive("Int");
const text = primitive("Text");

function genericModel(source) {
    // Only explicit concrete mentions belong in applications. Choice[B, A]
    // is a substituted payload of Wrap, even when Choice has no applications.
    const applications = name => [...source.matchAll(/(Wrap|Choice)\[(Int|Text), (Int|Text)\]/g)]
        .filter(([, type]) => type === name)
        .map(([, , a, b]) => ({ arguments: [{ primitive: a }, { primitive: b }] }));
    const declarations = [
        { kind: "adt", name: "Wrap", binders: ["A", "B"], applications: applications("Wrap"),
            constructors: [{ name: "Empty" }, { name: "Hold", payload: [{ name: "inner",
                type: { nominal: "Choice", arguments: [{ parameter: "B" }, { parameter: "A" }] } }] }] },
        { kind: "adt", name: "Choice", binders: ["X", "Y"], applications: applications("Choice"),
            constructors: [
                { name: "Left", payload: [{ name: "x", type: { parameter: "X" } }] },
                { name: "Right", payload: [{ name: "y", type: { parameter: "Y" } }] },
            ] },
    ];
    if (source.indexOf("type Choice") < source.indexOf("type Wrap")) declarations.reverse();
    return buildDocument({ logical_path: unit, declarations });
}

export function checkGeneric({ name, source, file }, document, genericJson) {
    assert.deepEqual(genericJson, genericModel(source), name + " generic ADT substitution");
    const bytes = Buffer.from(source);
    const rows = ["kofun-adt-pattern-hir/v1", "file|" + fileId(file)];
    const row = (...fields) => rows.push(fields.join("|"));
    const find = (token, from = 0) => {
        const at = bytes.indexOf(token, from);
        assert.ok(at >= 0, name + " missing " + token);
        return at;
    };
    // Match and arm bodies are blocks in every example. The inner match
    // belongs to the outer arm, so the first '}' need not close that arm.
    function blockEnd(from) {
        let depth = 1;
        for (let i = find("{", from) + 1; i < bytes.length; ++i) {
            if (bytes[i] === 123) ++depth;
            if (bytes[i] === 125 && --depth === 0) return i + 1;
        }
        assert.fail(name + " missing closing brace");
    }

    let at, match, mode;
    function start(fn, type, inner = false) {
        const owner = ownerId(fn);
        match = owner + (inner ? ".m1" : ".m0");
        mode = fn === "consume" ? "take" : "read";
        const subject = inner ? owner + ".m0.a0.b0" : owner + (fn === "consume" ? ".l1" : ".l0");
        at = find(inner ? "match pair" : "match ", find("fn " + fn + "("));
        row("match", match, type, mode, subject, at, blockEnd(at));
        at = find("{", at) + 1;
    }

    const node = (kind, type, display, field = "-", ctor = "-", ...children) =>
        ({ kind, type, display, field, ctor, children });
    const binding = (type, display, field) => node("binding", type, display, field);
    const either = (a, b) => node("or", a.type, "-", "-", "-", a,
        node("parenthesized", b.type, "-", "-", "-", b));

    function arm(index, root, use = "", guard = "") {
        const id = match + ".a" + index;
        const leaves = [];
        let count = 0;
        function locate(item) {
            if (item.kind !== "or") {
                const token = item.kind === "parenthesized" ? "(" : item.display;
                item.start = find(token, at);
                at = item.start + Buffer.byteLength(token);
                if (item.kind === "constructor") at = find("(", at) + 1;
            }
            item.children.forEach(locate);
            if (item.kind === "or") item.start = item.children[0].start;
            else if (item.children.length) at = find(")", at) + 1;
            item.end = at;
            item.id = id + ".p" + count++;
            item.role = item.kind === "binding" ? id + ".b0" : "-";
            if (!item.children.length) leaves.push(item);
        }
        locate(root);
        const end = blockEnd(at);
        row("arm", id, root.id, root.start, end);
        function emit(item, parent) {
            row("node", item.id, parent, item.kind, item.type, item.ctor, item.field, mode,
                item.role, item.display, item.start, item.end);
            for (const child of item.children) emit(child, item.id);
        }
        emit(root, "-");
        leaves.forEach((leaf, i) => row("alternative", id + ".o" + i, leaf.id, leaf.role));
        const first = leaves[0];
        if (first.role !== "-")
            row("binding", first.role, first.display, first.type, first.field, mode, first.start, first.end);
        if (guard) {
            const from = find(guard, at);
            row("guard", id + ".g0", from, from + Buffer.byteLength(guard));
            const ref = find(first.display, from);
            row("use", first.role, ref, ref + Buffer.byteLength(first.display));
        }
        if (use) {
            const stop = find(use, at) + Buffer.byteLength(use);
            row("use", first.role, stop - Buffer.byteLength(first.display), stop);
        }
        at = end;
    }

    const fallback = type => arm(1, node("wildcard", type, "_"));
    for (const [, fn] of source.matchAll(/^fn (\w+)\(/gm)) {
        if (fn === "main") continue;
        const [a, b] = fn === "swapped" || fn === "repeated" ? [text, int] : [int, text];
        const outer = constructedTypeId(wrapId, [a, b]);
        const inner = constructedTypeId(choiceId, [b, a]);
        const held = child => node("constructor", outer, "Hold", "-", hold, child);
        function selected(ordinal, display, field = inside) {
            const ctor = choiceId + ".c" + ordinal;
            const path = (field === "-" ? "" : field + ",") + ctor + ":0";
            const leaf = binding((ordinal === 0 ? b : a).id, display, path);
            return node("constructor", inner, ordinal === 0 ? "Left" : "Right", field, ctor, leaf);
        }
        start(fn, outer);
        if (fn === "read_one") {
            arm(0, either(held(selected(1, "n")), held(selected(1, "n"))), "return n", "if n > 0");
        } else if (fn === "swapped") {
            arm(0, held(selected(0, "n")), "return n");
        } else if (fn === "repeated") {
            arm(0, held(selected(1, "word")), "return word");
            arm(1, binding(outer, "rest", "-"));
            continue;
        } else if (fn === "consume") {
            const whole = () => held(binding(inner, "pair", inside));
            arm(0, either(whole(), whole()), "return pair");
        } else {
            assert.equal(fn, "inspect");
            arm(0, held(binding(inner, "pair", inside)), "match pair");
            fallback(outer);
            start(fn, inner, true);
            arm(0, selected(1, "n", "-"), "return n");
            fallback(inner);
            continue;
        }
        fallback(outer);
    }
    assert.equal(document, rows.join("\n") + "\n", name + " concrete pattern IDs, roles and spans");
}
