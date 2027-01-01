// Seeded `match` programs and an oracle that shares nothing with the compiler:
// it enumerates every value of the scrutinee type and runs the arms in order.
const LITERALS = [0, 1, 2], OTHER = 99;

function random(seed) {
    let state = seed >>> 0;
    const next = () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return { int: n => Math.floor(next() * n), chance: p => next() < p };
}

// Three acyclic enums plus Int payloads. The scrutinee is always T0.
function types(r) {
    return [0, 1, 2].map(t => {
        const count = 1 + r.int(4);
        const choices = [null, null, "Int"];
        for (let u = t + 1; u < 3; ++u) choices.push("T" + u, "T" + u);
        const ctors = Array.from({ length: count }, (_, c) =>
            ({ name: `C${t}${c}`, payload: choices[r.int(choices.length)] }));
        return { name: "T" + t, ctors };
    });
}

const typeOf = (decls, name) => decls.find(d => d.name === name);
const ctorOf = (decls, type, name) => typeOf(decls, type).ctors.find(c => c.name === name);

function values(decls, type) {
    if (type === "Int") return [...LITERALS, OTHER];
    return typeOf(decls, type).ctors.flatMap(c => c.payload
        ? values(decls, c.payload).map(v => ({ c: c.name, v }))
        : [{ c: c.name }]);
}

function pattern(r, decls, type, depth) {
    if (r.chance(depth ? 0.3 : 0.06)) return { any: true };
    if (type === "Int") return r.chance(0.6) ? { lit: LITERALS[r.int(3)] } : { any: true };
    const { ctors } = typeOf(decls, type);
    const c = ctors[r.int(ctors.length)];
    return { c: c.name, p: c.payload ? pattern(r, decls, c.payload, depth + 1) : null };
}

const matches = (p, v) => p.any || p.binding ? true : "lit" in p ? p.lit === v
    : p.c === v.c && (!p.p || matches(p.p, v.v));
const show = p => p.binding ? p.binding : p.any ? "_" : "lit" in p ? String(p.lit)
    : p.p ? `${p.c}(${show(p.p)})` : p.c;
export const literal = v => typeof v === "number" ? String(v) : v.v !== undefined ? `${v.c}(${literal(v.v)})` : v.c;

// The wildcard Int leaf a single-alternative arm can bind, if it has one.
function bindable(decls, type, p) {
    if (type === "Int") return p.any ? p : null;
    if (p.any || !p.p) return null;
    return bindable(decls, ctorOf(decls, type, p.c).payload, p.p);
}
const boundValue = (p, v, leaf) => p === leaf ? v : boundValue(p.p, v.v, leaf);
const replace = (p, leaf, binding) => p === leaf ? { binding }
    : p.p ? { ...p, p: replace(p.p, leaf, binding) } : p;

function arms(r, decls) {
    return Array.from({ length: 1 + r.int(9) }, (_, i) => {
        const alts = [pattern(r, decls, "T0", 0)];
        while (alts.length < 4 && r.chance(0.18)) alts.push(pattern(r, decls, "T0", 0));
        const arm = { alts, guard: r.chance(0.15) ? "flag" : null, bind: null };
        const leaf = alts.length === 1 && r.chance(0.5) ? bindable(decls, "T0", alts[0]) : null;
        if (leaf) {
            arm.bind = { leaf, name: "n" + i };
            if (r.chance(0.3)) arm.guard = "bound";
        }
        return arm;
    });
}

// Profile section 8: the first absent constructor in declaration order, then
// the first constructor whose payload is still open.
function witness(decls, type, rows, open, order) {
    if (type === "Int") return "_";
    const ctors = order(typeOf(decls, type).ctors);
    const isOpen = c => open.some(v => v.c === c.name);
    const absent = ctors.find(c => isOpen(c) && !rows.some(p => p.c === c.name));
    if (absent) return absent.payload ? `${absent.name}(_)` : absent.name;
    const c = ctors.find(isOpen);
    if (!c.payload) return c.name;
    const inner = rows.filter(p => p.any || p.c === c.name).map(p => p.any ? { any: true } : p.p);
    const rest = open.filter(v => v.c === c.name).map(v => v.v);
    return `${c.name}(${witness(decls, c.payload, inner, rest, order)})`;
}

// `mutant` breaks one rule on purpose, to show that the cases exercise it.
export function analyse(decls, list, mutant) {
    const all = values(decls, "T0");
    const covered = new Set();
    for (const [i, arm] of list.entries()) {
        const here = new Set();
        for (const [j, alt] of arm.alts.entries()) {
            if (!all.some((v, k) => !covered.has(k) && !here.has(k) && matches(alt, v)))
                return { redundant: { arm: i, alt: arm.alts.length > 1 ? j : null } };
            all.forEach((v, k) => { if (matches(alt, v)) here.add(k); });
        }
        // A guard never contributes coverage.
        if (!arm.guard || mutant === "guards-cover") here.forEach(k => covered.add(k));
    }
    const open = all.filter((_, k) => !covered.has(k));
    if (!open.length) return {};
    const rows = list.filter(a => !a.guard).flatMap(a => a.alts);
    const order = mutant === "reverse-order" ? c => [...c].reverse() : c => c;
    const root = decls[0].ctors.filter(c => open.some(v => v.c === c.name)).map(c => "`" + c.name + "`");
    return { missing: witness(decls, "T0", rows, open, order), root };
}

function take(arm, i, v, flag) {
    if (!arm.alts.some(p => matches(p, v))) return null;
    const bound = arm.bind ? boundValue(arm.alts[0], v, arm.bind.leaf) : 0;
    if (arm.guard === "flag" && !flag) return null;
    if (arm.guard === "bound" && !(bound > 0)) return null;
    return arm.bind ? 100 * (i + 1) + bound : i;
}

function render(decls, list, valued) {
    const head = decls.map(d => `type ${d.name} = ` + d.ctors.map(c =>
        "| " + c.name + (c.payload ? `(item: ${c.payload})` : "")).join(" ")).join("\n") +
        "\n\nfn classify(value: T0, flag: Int) -> Int {\n    ";
    let text = head + (valued ? "return " : "") + "match value {\n";
    const spans = list.map((arm, i) => {
        text += "        ";
        const start = text.length;
        const alts = arm.alts.map((p, j) => {
            if (j) text += " | ";
            const at = text.length;
            text += show(arm.bind ? replace(p, arm.bind.leaf, arm.bind.name) : p);
            return [at, text.length];
        });
        if (arm.guard === "flag") text += " if flag > 0";
        if (arm.guard === "bound") text += ` if ${arm.bind.name} > 0`;
        const result = arm.bind ? `${100 * (i + 1)} + ${arm.bind.name}` : `${i}`;
        text += valued ? ` => { ${result} }` : ` => { return ${result} }`;
        const span = { arm: [start, text.length], alts };
        text += ",\n";
        return span;
    });
    text += "    }\n}\n";
    return { text, spans };
}

export function sample(seed) {
    const r = random(seed);
    const decls = types(r);
    let list = arms(r, decls);
    // One third stays as generated, one third is repaired into a valid match,
    // and one third is a valid match with one arm removed.
    const mode = r.int(3);
    if (mode !== 0) {
        for (;;) {
            const found = analyse(decls, list);
            if (found.redundant) list = list.filter((_, i) => i !== found.redundant.arm);
            else if (found.missing) list = [...list, { alts: [{ any: true }], guard: null, bind: null }];
            else break;
        }
        if (mode === 1 && list.length > 1) list.splice(r.int(list.length), 1);
    }
    const valued = r.chance(0.4);
    const { text, spans } = render(decls, list, valued);
    const verdict = analyse(decls, list);
    const result = { seed, decls, list, valued, verdict, spans, source: text + "\nfn main() {}\n", expected: [] };
    if (!verdict.redundant && !verdict.missing) {
        // One call per helper keeps each function below the enum-use limit.
        let helpers = "", main = "\nfn main() {\n";
        for (const v of values(decls, "T0").slice(0, 40)) for (const flag of [1, 0]) {
            const n = result.expected.length;
            helpers += `\nfn call${n}() -> Int { return classify(${literal(v)}, ${flag}) }\n`;
            main += `    print(call${n}())\n`;
            result.expected.push(list.map((a, i) => take(a, i, v, flag)).find(x => x !== null));
        }
        result.source = text + helpers + main + "}\n";
    }
    return result;
}

export function features({ decls, list, valued }) {
    const nested = p => p.p && (p.p.p || p.p.c);
    // #1995. Count a reference below the root, not an unused declaration.
    const singles = new Set(decls.filter(d => d.ctors.length === 1).map(d => d.ctors[0].name));
    const nestedSingle = p => p.p && (singles.has(p.p.c) || nestedSingle(p.p));
    return {
        guard: list.some(a => a.guard), alternative: list.some(a => a.alts.length > 1),
        nested: list.some(a => a.alts.some(nested)), nestedSingle: list.some(a => a.alts.some(nestedSingle)),
        binding: list.some(a => a.bind), valued,
    };
}
