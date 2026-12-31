// #1286. Each expression is written once. Its placement determines the
// expected UTF-8 byte range even after a non-ASCII declaration or literal.
import { primitiveTypeId, declarationTypeId } from "../../../spec/generic-adt-hir-v1/model.mjs";
import { families } from "./families.mjs";
import { joins } from "./joins.mjs";

const size = s => Buffer.byteLength(s);
const tag = "type Tag = | A | B";
const opt = "type Opt[T] = | None | Some(value: T)";
const pair = "type Pair = { n: Int }";
const row = "type Row = { val: Text }";
const box = "type Box[T] = { value: T }";
const text = primitiveTypeId("Text");
const int = primitiveTypeId("Int");

function focused(name, type, left, right, options = {}) {
    const access = options.take ? "take " : "";
    const subject = options.opt ? "Opt[Text]" : "Tag";
    let source = (options.opt ? opt : tag) + "\n" + (options.extra ? options.extra + "\n" : "") +
        "fn item(" + access + "v: " + subject + (options.params ?? "") + ") -> " + (options.output ?? type) +
        " { " + (options.before ?? "return ");
    const start = size(source);
    source += "match " + access + "v { ";
    const arms = [];
    for (const [i, expression] of [left, right].entries()) {
        const pattern = (options.opt ? ["Some(x)", "None"] : ["A", "B"])[i];
        source += pattern + " => { ";
        const at = size(source);
        source += expression;
        const kind = options.exits?.includes(i) || expression.startsWith("return ") ? "return" : "value";
        arms.push({ kind, start: at, end: size(source) });
        source += " }, ";
    }
    source += "}";
    const end = size(source);
    source += (options.after ?? "") + " }\nfn main() {}\n";
    const position = options.position ?? "return";
    const sample = { name, source, flat: options.flat, cleanup: options.cleanup };
    if (options.error) {
        const [message, index, token, code = "E2S30"] = options.error;
        let span = index === -1 ? { start, end } : arms[index];
        if (token) {
            const bytes = Buffer.from(source);
            const offset = bytes.indexOf(token, span.start);
            if (offset < 0 || offset + size(token) > span.end) throw Error("bad fault location in " + name);
            span = { start: offset, end: offset + size(token) };
        }
        return { ...sample, expected: { ...span, message, code } };
    }
    const id = options.id ?? primitiveTypeId(type);
    const fact = { position, type, id, start, end, arms, access: access.trim() || "read", mode: options.mode };
    return { ...sample, expected: { matches: [fact] } };
}

const conflict = "match result types differ";
const wrong = "match result element type mismatch";
const modes = "match result ownership modes differ";
const never = "every match arm terminates and Never is unavailable";
const destination = "match result does not match its destination type";

function extraCases() {
    const group = tag + "\nfn item(v: Tag) -> Int { return match v { (A | B) => { ";
    const inside = { position: "arm", before: "return if 1 == 1 { ", after: " } else { 2 }" };
    const projecting = { extra: pair, params: ", p: Pair" };
    const borrowing = { extra: row, params: ", read r: Row" };
    return [
        focused("argument-borrow", "Text", "x", "y", {
            params: ", read x: Text, read y: Text", output: "Int", position: "argument",
            extra: "fn consume(read s: Text) -> Int { return len(s) }",
            before: "return consume(", after: ")", mode: "read",
        }),
        focused("argument-take", "Text", "x", "y", {
            params: ", read x: Text, read y: Text", output: "Int",
            extra: "fn consume(take s: Text) -> Int { return len(s) }",
            before: "return consume(", after: ")", error: ["cannot take a borrowed match result", -1],
        }),
        focused("grouped-take", "Text", "x", "y", {
            params: ", read x: Text, read y: Text", output: "Int",
            extra: "fn consume(n: Int, take s: Text) -> Int { return len(s) + n }",
            before: "return consume(0, ((", after: ")))", error: ["cannot take a borrowed match result", -1],
        }),
        focused("labelled-take", "Text", "x", "y", {
            params: ", read x: Text, read y: Text", output: "Int",
            extra: "fn consume(take word s: Text) -> Int { return len(s) }",
            before: "return consume(word: (", after: "))", error: ["cannot take a borrowed match result", -1],
        }),
        focused("labelled-read", "Text", "x", "y", {
            params: ", read x: Text, read y: Text", output: "Int", position: "argument",
            extra: "fn consume(read word s: Text) -> Int { return len(s) }",
            before: "return consume(word: (", after: "))", mode: "read",
        }),
        focused("argument-if", "Text", "x", "y", {
            params: ", read x: Text, read y: Text", output: "Int",
            extra: "fn consume(take s: Text) -> Int { return len(s) }",
            before: "return consume(if true { ", after: " } else { x })",
            error: ["cannot take a borrowed match result", -1],
        }),
        focused("argument-edit", "Text", '"a"', '"b"', {
            output: "Int", extra: "fn consume(edit s: Text) -> Int { return len(s) }",
            before: "return consume((", after: "))", error: ["a match result cannot supply an edit argument", -1],
        }),
        focused("bool-inside", "Int", 'match true { true => { 1 }, false => { "bad" }, }', "0",
            { error: [conflict, 0, '"bad"'] }),
        focused("bool-outside", "Int", "1", '"bad"', {
            before: "return match true { true => { ", after: " }, false => { 0 }, }", error: [conflict, 1],
        }),
        focused("take-text", "Text", "x", '""', { opt: true, take: true, cleanup: "transfer" }),
        focused("derive-text", "Text", 'x + "!"', '""', { opt: true, take: true, cleanup: "drop" }),
        focused("borrow-text", "Text", "x", '""',
            { opt: true, error: ["cannot transfer a borrowed match payload", 0, "x", "E2S122"] }),
        focused("mode", "Text", "s", '"別"', { params: ", read s: Text", error: [modes, 1] }),
        focused("project-mode", "Text", "r.val", '"別"', { ...borrowing, error: [modes, 1] }),
        focused("project-borrow", "Text", "r.val", "(s)", {
            ...borrowing, params: borrowing.params + ", read s: Text", mode: "read",
        }),
        focused("field-comparison", "Bool", "p.n == 2", "false", projecting),
        focused("field-conflict", "Int", "p.n == 2", "0", { ...projecting, error: [conflict, 1] }),
        focused("value-if", "Int", "1", "2", { ...inside, flat: true }),
        focused("value-if-conflict", "Int", "1", '"x"', { ...inside, error: [conflict, 1] }),
        focused("print-parameter", "Int", "print", "0", { params: ", print: Int", flat: true }),
        focused("declared-print", "Int", "print(3)", "0", {
            extra: "fn print(n: Int) -> Int { return n + 7 }", flat: true,
        }),
        {
            name: "builtin-print-group",
            source: group + "print(3) }, } }\nfn main() {}\n",
            expected: { start: size(group), end: size(group),
                message: "value-position match arm must produce Int, not Void" },
        },
        focused("constant", "Int", "N", "0", { extra: "let N = 9", flat: true }),
        focused("all-if-exit", "Int", "if true { return 1 } else { return 2 }", "return 0", {
            error: [never, -1],
        }),
        focused("one-if-exit", "Int", "if true { return 1 } else { return 2 }", "3", { exits: [0] }),
        focused("if-conflict", "Int", 'if true { "文字" } else { 2 }', "0", { error: [conflict, 0, "2"] }),
        focused("destination", "Int", "true", "false", { error: [destination, -1] }),
        focused("wrong-exit", "Int", 'return "x"', "0", {
            error: ["match arm return type differs from function result", 0, '"x"'],
        }),
        focused("bad-element", "List[Int]", '[1, "文字"]', "[2]", { error: [wrong, 0, '"文字"'] }),
        focused("bad-field", "Pair", "Pair(n: true)", "Pair(n: 0)", { extra: pair, error: [wrong, 0, "true"] }),
        focused("bad-specialization", "Box[Int]", 'Box[Int](value: "a")', "Box[Int](value: 0)",
            { extra: box, error: [wrong, 0, '"a"'] }),
        focused("bad-some", "Opt[Int]", "Some(true)", "None", {
            extra: opt, error: ["match result constructor payload type mismatch", 0, "true"],
        }),
        focused("inferred-conflict", "Int", "[1, 2]", "0", {
            before: "let z = ", after: " return z", error: [conflict, 1],
        }),
        focused("numeric", "Float", "1.5f64", "1", { error: [conflict, 1] }),
        focused("text-list", "List[Text]", '["a"]', '["b"]', { id: "list:" + text }),
        focused("record-list", "List[Pair]", "[Pair(n: 0)]", "[Pair(n: 1)]", {
            extra: pair, id: "list:" + declarationTypeId("unit.kofun", "Pair", "record"),
        }),
        focused("propagates", "Int", "x?", "0", { params: ", x: Int?", id: int, cleanup: "error" }),
    ];
}

function callCases() {
    const params = ", read x: Text, read y: Text";
    const first = "match w { A => { 1 }, B => { 2 }, }";
    const error = ["cannot take a borrowed match result", -1];
    function argument(name, mode, options = {}) {
        return focused(name, "Text", "x", "y", {
            params, output: "Int", position: "argument", mode: "read",
            extra: "fn consume(" + mode + " s: Text) -> Int { return len(s) }",
            before: "return consume(", after: ")", ...options,
        });
    }
    const prior = ["if true { 1 } else { 2 }", first, "step(" + first + ")"];
    const calls = prior.map((value, i) => argument("prior-block-" + i, "take", {
        params: ", w: Tag" + params,
        extra: "fn step(n: Int) -> Int { return n }\nfn consume(n: Int, take s: Text) -> Int { return len(s) + n }",
        before: "return consume(" + value + ", ((", after: ")))", error,
    }));
    const nested = argument("arm-argument", "read", {
        params: ", w: Tag" + params, before: "return match w { A => { consume(", after: ") }, B => { 0 }, }",
    });
    const bytes = Buffer.from(nested.source);
    const start = bytes.indexOf("match w");
    const left = bytes.indexOf("consume(", start);
    const right = bytes.indexOf("0", left);
    nested.expected.matches.unshift({
        position: "return", type: "Int", id: int, start, end: bytes.lastIndexOf(", }") + 3,
        arms: [{ kind: "value", start: left, end: bytes.indexOf(")", left) + 1 },
            { kind: "value", start: right, end: right + 1 }],
    });
    const explicit = focused("take-grouped-borrow", "Text", "take ((x))", "take ((y))", {
        params, error: [error[0], 0, "take"],
    });
    explicit.expected.end = explicit.expected.start;
    function wrap(type) {
        return "type Wrap = | Envelope(word: " + type + ") | N\n" +
            "fn Envelope(read s: " + type + ") -> Int { return 1 }\nfn accept(e: Wrap) -> Int { return 0 }";
    }
    return [
        ...calls, nested, explicit,
        argument("prior-block-read", "n: Int, read", {
            before: "return consume(if true { 1 } else { 2 }, ((", after: ")))",
        }),
        argument("nested-argument-if", "read", {
            position: "arm", before: "return if true { consume(if true { ", after: " } else { x }) } else { 0 }",
        }),
        argument("arm-take", "take", { params: ", w: Tag" + params, error,
            before: "return match w { A => { consume(", after: ") }, B => { 0 }, }" }),
        argument("edit-to-take", "take", { params: ", edit x: Text, edit y: Text", error }),
        argument("edit-to-read", "read", { params: ", edit x: Text, edit y: Text" }),
        focused("constructor-argument", "Wrap", "Envelope(1)", "N", {
            extra: wrap("Int"), id: declarationTypeId("unit.kofun", "Wrap", "adt"), output: "Int",
            position: "argument", before: "return accept(", after: ")",
        }),
        focused("constructor-argument-borrow", "Wrap", "if true { Envelope(x) } else { N }", "N", {
            extra: wrap("Text"), output: "Int", opt: true, before: "return accept(", after: ")",
            error: ["cannot transfer a borrowed match payload", 0, "x", "E2S122"],
        }),
    ];
}

function subsequent() {
    const cases = [];
    for (const annotation of ["", ": Text"]) for (const assign of [false, true]) for (const wrong of [false, true]) {
        let source = tag + "\nfn item(v: Tag, w: Tag) -> " + (wrong && !assign ? "Int" : "Text") +
            " { let mut x" + annotation + " = ";
        const matches = [];
        function emit(position, subject, a, b) {
            const start = size(source);
            source += "match " + subject + " { A => { ";
            const arms = [];
            for (const expression of [a, b]) {
                const at = size(source);
                source += expression;
                arms.push({ kind: "value", start: at, end: size(source) });
                source += arms.length === 1 ? " }, B => { " : " }, }";
            }
            matches.push({ id: text, type: "Text", position, start, end: size(source), arms });
        }
        emit("let", "v", '"hi"', '"bye"');
        source += assign ? " x = " : " return ";
        emit(assign ? "assign" : "return", "w", assign ? (wrong ? "1" : '"abc"') : "x", wrong ? "0" : '"abc"');
        source += (assign ? ' return "abc"' : "") + " }\nfn main() {}\n";
        const { start, end } = assign ? matches[1] : matches[1].arms[1];
        const name = ["subsequent", annotation ? "given" : "inferred", assign ? "assign" : "use",
            wrong ? "different" : "same"].join("-");
        const expected = wrong ? { message: assign ? destination : conflict, start, end } : { matches };
        cases.push({ name, source, expected });
    }
    return cases;
}

export function samples() {
    const cases = families();
    for (const sample of cases) {
        const match = sample.expected;
        const bytes = Buffer.from(sample.source);
        match.start = bytes.indexOf("match ");
        match.end = bytes.indexOf("}", match.arms.at(-1).end + 2) + 1;
        sample.flat = match.type === "Int" && match.position !== "argument" &&
            match.arms.every(arm => arm.kind === "value");
        sample.expected = { matches: [match] };
    }
    const nested = joins();
    for (const sample of nested) {
        if (sample.expected.reason) {
            sample.expected.message = sample.expected.reason === "NeverNotRepresented" ? never : conflict;
        }
        sample.flat = ["inner-return", "inner-let", "inner-assign", "siblings"].includes(sample.name);
    }
    return [...cases, ...nested, ...extraCases(), ...callCases(), ...subsequent()];
}
