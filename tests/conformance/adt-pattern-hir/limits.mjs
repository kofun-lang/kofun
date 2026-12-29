// Independent source fixtures for the fixed bounds in ADT match v2 section 9.
// Each pair crosses just one bound. The sources are ASCII, so string indices
// give the byte offsets used by the diagnostics.
const maybe = "type Maybe = | None | Some(value: Int)";
const series = (count, make) => Array.from({ length: count }, (_, i) => make(i));
const wrap = (pattern, count) => "(".repeat(count) + pattern + ")".repeat(count);
const arm = (pattern, result = "0") => `        ${pattern} => { return ${result} },`;

function classify(arms, name = "classify") {
    return `fn ${name}(value: Maybe) -> Int {
    match value {
${arms.join("\n")}
    }
}`;
}

function program(declarations, ...functions) {
    return [declarations, ...functions, "fn main() {}\n"].join("\n\n");
}

function constructorCase(count) {
    const extra = series(count - 2, i => "C" + (i + 3));
    const type = maybe + extra.map(name => " | " + name).join("");
    return program(type, classify([arm("None"), arm("Some(v)", "v"), arm("_")]));
}

function armCase(count) {
    const literals = series(count - 2, i => arm(`Some(${i})`));
    return program(maybe, classify([arm("None"), ...literals, arm("Some(v)", "v")]));
}

function alternativeCase(count, shape) {
    const declarations = series(count, i => "Choice" + i).join(" | ");
    // Rotate the written alternatives so ordering by name or constructor
    // ordinal gives a different answer from visiting the source left to right.
    const choices = series(count, i => "Choice" + ((i + 3) % count));
    const flat = choices.join(" | ");
    if (shape === "inner") {
        const types = `type Choice = | ${declarations}\ntype Maybe = | None | Some(value: Choice)`;
        return program(types, classify([arm("None"), arm(`Some((${flat}))`, "1")]));
    }
    let pattern = shape === "grouped" ? wrap(flat, 1) : flat;
    if (shape === "split") {
        // No individual OrPattern has nine children. The whole arm can.
        pattern = `(${choices.slice(0, 4).join(" | ")}) | ${choices.slice(4).join(" | ")}`;
    }
    return program(`${maybe} | ${declarations}`, classify([arm("None"), arm("Some(v)", "v"), arm(pattern)]));
}

function nodeArms(literals, extra) {
    // Each wrapped Some(Int) and the wrapped None have ten nodes.
    // At 50 literals this gives 51 * 10 + 2 = 512 before the extra group.
    return [
        arm(wrap("None", 9)),
        ...series(literals, i => arm(wrap(`Some(${i})`, 8))),
        arm(wrap("Some(v)", extra), "v"),
    ];
}

function depthCase(depth) {
    // One leaf binding beneath depth - 1 distinct, acyclic constructors.
    const types = [];
    let payload = "Int";
    let pattern = "v";
    for (let i = 1; i < depth; i++) {
        const name = i === depth - 1 ? "Maybe" : "Layer" + i;
        types.push(`type ${name} = | Empty${i} | Wrap${i}(value: ${payload})`);
        pattern = `Wrap${i}(${pattern})`;
        payload = name;
    }
    return program(types.join("\n"), classify([arm(pattern, "v"), arm("_")]));
}

export function limitCases() {
    const cases = [];
    function pair(limit, bound, generate, label = limit) {
        cases.push({ name: `${label}-${bound}`, source: generate(bound) });
        const source = generate(bound + 1);
        const at = source.indexOf(limit === "constructors" ? "C65" : "match");
        cases.push({ name: `${label}-${bound + 1}`, source, limit, at });
    }
    pair("constructors", 64, constructorCase);
    pair("arms", 64, armCase);
    for (const shape of ["flat", "grouped", "inner", "split"]) {
        pair("alternatives", 8, count => alternativeCase(count, shape), "alternatives-" + shape);
    }
    pair("nodes", 512, count => program(maybe, classify(nodeArms(50, count - 512))));
    pair("depth", 16, depthCase);
    // 312 nodes in each match. A file-wide counter would reject the second.
    const arms = nodeArms(30, 0);
    cases.push({
        name: "nodes-two-matches",
        source: program(maybe, classify(arms), classify(arms, "classifyAgain")),
    });
    return cases;
}
