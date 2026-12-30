// #1286. The logical path only changes the file row. Nominal identities
// in the single-module projection use the same fixed unit as #1283.
import { constructedTypeId, declarationTypeId, primitiveTypeId }
    from "../../../spec/generic-adt-hir-v1/model.mjs";

const int = primitiveTypeId("Int");
const nominal = (name, kind) => declarationTypeId("unit.kofun", name, kind);
const applied = (name, kind) => constructedTypeId(nominal(name, kind), [{ tag: "primitive", id: int }]);

const types = [
    ["int", "Int", int, "1", "0"],
    ["bool", "Bool", primitiveTypeId("Bool"), "true", "false"],
    ["text", "Text", primitiveTypeId("Text"), '"はい"', '"いいえ"'],
    ["list", "List[Int]", "list:" + int, "[1, 2]", "[3, 4]"],
    ["enum", "Color", nominal("Color", "adt"), "Red", "Blue", "type Color = | Red | Blue"],
    ["record", "Pair", nominal("Pair", "record"), "Pair(value: 1)", "Pair(value: 0)",
        "type Pair = { value: Int }"],
    ["box", "Box[Int]", applied("Box", "record"), "Box[Int](value: 1)", "Box[Int](value: 0)",
        "type Box[T] = { value: T }"],
    ["opt", "Opt[Int]", applied("Opt", "adt"), "Some(1)", "None",
        "type Opt[T] = | None | Some(value: T)"],
];

export function families() {
    const samples = [];
    for (const [family, type, id, a, b, extra] of types) {
        // The argument context is deliberately independent of the function's
        // return type. A terminating arm returns from item, not consume.
        const contexts = [
            ["return", type, "return ", ""],
            ["let", type, "let z: " + type + " = ", " return z"],
            ["assign", type, "let mut z: " + type + " = " + b + " z = ", " return z"],
            ["argument", "Int", "return consume(", ")"],
        ];
        for (const [position, result, before, after] of contexts) {
            for (const reverse of [false, true]) {
                for (const early of [false, true]) {
                    const name = [family, position, reverse ? "ba" : "ab", early ? "early" : "values"].join("-");
                    const declarations = ["type Tag = | A | B"];
                    if (extra) declarations.push(extra);
                    if (reverse) declarations.reverse();
                    if (position === "argument") declarations.push("fn consume(x: " + type + ") -> Int { return 0 }");
                    let source = declarations.join("\n") + "\nfn item(v: Tag) -> " + result +
                        " { " + before + "match v { ";
                    const arms = [];
                    const branches = [["A", a], ["B", b]];
                    if (reverse) branches.reverse();
                    for (const [pattern, value] of branches) {
                        const exits = early && pattern === "A";
                        const expression = exits ? "return " + (position === "argument" ? "0" : value) : value;
                        source += pattern + " => { ";
                        const start = Buffer.byteLength(source);
                        source += expression;
                        arms.push({ kind: exits ? "return" : "value", start, end: Buffer.byteLength(source) });
                        source += " }, ";
                    }
                    source += "}" + after + " }\nfn main() {}\n";
                    samples.push({ name, source, expected: { position, type, id, arms } });
                }
            }
        }
    }
    return samples;
}
