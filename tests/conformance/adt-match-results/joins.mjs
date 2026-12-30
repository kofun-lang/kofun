// #1286. Render a tree of typed leaves. The v2 model decides the join on
// canonical IDs, while the renderer records source spans in UTF-8 bytes.
import { checkMatch, Refusal } from "../../../spec/adt-match-v2/model.mjs";
import { constructedTypeId, declarationTypeId, primitiveTypeId }
    from "../../../spec/generic-adt-hir-v1/model.mjs";

const tag = { name: "Tag", constructors: ["A", "B"].map(name => ({ name, payload: [] })) };
const nominal = (name, kind) => declarationTypeId("unit.kofun", name, kind);
const applied = (name, kind, arg) =>
    constructedTypeId(nominal(name, kind), [{ tag: "primitive", id: primitiveTypeId(arg) }]);
const value = (type, text, id = primitiveTypeId(type)) => ({ type, text, id });
const exit = text => ({ text: "return " + text, terminates: true });
const match = (a, b, subject = "v") => ({ subject, branches: [["A", a], ["B", b]] });
const inner = (a, b) => match(a, b, "w");
const group = node => ({ ...node, grouped: true });
const guarded = (first, a, b) =>
    ({ subject: "v", branches: [["A if 1 == 1", first], ["A", a], ["B", b]] });
const one = value("Int", "1");
const zero = value("Int", "0");
const yes = value("Bool", "true");
const no = value("Bool", "false");
const word = value("Text", '"本文"');
const list = value("List[Int]", "[1, 2]", "list:" + one.id);

function example(name, root, result, { position = "return", declarations = [], params = "" } = {}) {
    const nested = root.branches.some(([, arm]) => arm.branches);
    const args = "v: Tag" + (nested ? ", w: Tag" : "") + params;
    const definitions = ["type Tag = | A | B", ...declarations];
    const { type } = result;
    const [before, after] = {
        return: ["return ", ""],
        let: ["let z: " + type + " = ", " return z"],
        assign: ["let mut z: " + type + " = " + result.text + " z = ", " return z"],
        argument: ["return consume(", ")"],
    }[position];
    if (position === "argument") definitions.push("fn consume(x: " + type + ") -> Int { return 0 }");
    const output = position === "argument" ? "Int" : type;
    let source = definitions.join("\n") + "\nfn item(" + args + ") -> " + output + " { " + before;
    const at = () => Buffer.byteLength(source);
    const matches = [];
    let error;

    function emit(node, site) {
        const row = { position: site, start: at(), arms: [] };
        matches.push(row);
        source += "match " + node.subject + " { ";
        const arms = [];
        for (const [pattern, arm] of node.branches) {
            source += pattern + " => { ";
            const start = at();
            if (arm.grouped) source += "((";
            const leaf = arm.branches ? emit(arm, "arm") : arm;
            if (!arm.branches) source += arm.text;
            if (arm.grouped) source += "))";
            row.arms.push({ kind: arm.terminates ? "return" : "value", start, end: at() });
            arms.push({ pattern: { kind: "constructor", constructor: pattern[0] },
                guard: pattern.includes(" if "), terminates: !!arm.terminates,
                resultType: leaf.id, type: leaf.type, span: row.arms.at(-1) });
            source += " }, ";
        }
        source += "}";
        row.end = at();
        // A failed inner join cannot supply a result to its parent.
        if (error) return row;
        const reachable = arms.filter(arm => !arm.terminates);
        try {
            row.id = checkMatch({ scrutineeMode: "read", arms }, tag).resultType;
            row.type = reachable[0].type;
        } catch (failure) {
            if (!(failure instanceof Refusal)) throw failure;
            const reason = failure.code;
            if (reason === "NeverNotRepresented") {
                error = { reason, start: row.start, end: row.end };
            } else if (reason === "ResultJoinMismatch") {
                const first = reachable[0];
                const conflict = reachable.find(arm => arm.resultType !== first.resultType);
                const { start, end } = conflict.span;
                error = { reason, start, end, want: first.type, got: conflict.type };
            } else throw failure;
        }
        return row;
    }
    emit(root, position);
    source += after + " }\nfn main() {}\n";
    return { name, source, expected: error ?? { matches } };
}

export function joins() {
    const samples = [];
    const add = (...args) => samples.push(example(...args));
    const pair = value("Pair", "Pair(value: 1)", nominal("Pair", "record"));
    const box = value("Box[Int]", "Box[Int](value: 2)", applied("Box", "record", "Int"));
    const red = value("Color", "Red", nominal("Color", "adt"));
    const record = "type Pair = { value: Int }";
    const generic = "type Box[T] = { value: T }";
    const opt = "type Opt[T] = | None | Some(value: T)";
    const color = "type Color = | Red | Blue";
    const some = value("Opt[Int]", "Some(1)", applied("Opt", "adt", "Int"));
    const none = value("Opt[Int]", "None", some.id);

    // Exchange the arms and the expected context together. Only the second
    // value conflicts, even for two instances of the same declaration.
    for (const [name, a, b, declarations = [], params = ""] of [
        ["bool", one, no],
        ["text", word, value("Int", "((2))")],
        ["list", list, word],
        ["enum", red, value("State", "Busy", nominal("State", "adt")), [color, "type State = | Busy | Idle"]],
        ["record", pair, value("Cell", "Cell(value: 1)", nominal("Cell", "record")),
            [record, "type Cell = { value: Int }"]],
        ["nominal", pair, box, [record, generic]],
        ["record-instance", box, value("Box[Bool]", "Box[Bool](value: true)", applied("Box", "record", "Bool")),
            [generic]],
        ["adt-instance", value("Opt[Int]", "x", some.id), value("Opt[Bool]", "y", applied("Opt", "adt", "Bool")),
            [opt], ", x: Opt[Int], y: Opt[Bool]"],
    ]) {
        add("conflict-" + name, match(a, b), a, { declarations, params });
        add("conflict-" + name + "-ba", { subject: "v", branches: [["B", b], ["A", a]] }, b,
            { declarations: [...declarations].reverse(), params });
    }
    for (const position of ["return", "let", "assign", "argument"]) {
        add("terminate-" + position, match(exit("0"), exit("(1)")), one, { position });
        add("mixed-" + position, match(one, word), one, { position });
        add("inner-" + position, match(inner(one, value("Int", "(2)")), zero), one, { position });
        add("inner-conflict-" + position, match(zero, inner(one, no)), one, { position });
    }
    add("guard-selected", guarded(word, one, one), word);
    add("guard-after-return", guarded(exit("0"), one, no), one);
    add("guard-last", guarded(one, exit("0"), no), one);
    add("guard-early", guarded(exit("0"), one, zero), one);
    add("guard-terminate", guarded(exit("0"), exit("1"), exit("2")), one);
    add("terminate-inner", match(one, inner(exit("0"), exit("1"))), one);
    add("conflict-inner-first", match(inner(yes, no), one), yes);
    add("conflict-inner-last", match(one, inner(yes, no)), one);
    add("inner-early", match(inner(exit("0"), yes), no), yes, { position: "argument" });
    add("outer-early", match(exit("0"), inner(word, value("Text", '"別"'))), word, { position: "argument" });
    add("siblings", match(inner(one, zero), inner(zero, one)), one);
    add("inner-box", match(box, inner(box, box)), box, { declarations: [generic], position: "let" });
    add("inner-opt", match(inner(none, some), none), some, { declarations: [opt], position: "argument" });
    // A grouped child has a narrower match span than its parent arm.
    add("group-inner", match(group(inner(one, zero)), one), one, { position: "let" });
    add("group-conflict", match(one, group(inner(yes, no))), one);
    add("group-terminate", match(one, group(inner(exit("0"), exit("1")))), one);
    add("deep-early", match(one, inner(match(exit("1"), zero, "u"), one)), one, { params: ", u: Tag" });
    add("deep-conflict", match(inner(zero, match(one, word, "u")), one), one, { params: ", u: Tag" });

    // Whitespace inside a concrete argument list does not change its ID.
    add("same-opt", match(value("Opt[Int]", "x", some.id), value("Opt[Int]", "y", some.id)), some,
        { declarations: [opt], params: ", x: Opt[Int], y: Opt[ Int ]" });
    add("same-box", match(box, value("Box[Int]", "Box[ Int ](value: 3)", box.id)), box,
        { declarations: [generic] });
    return samples;
}
