// #1244. Observe the real compile paths, including the sidecar's private API.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler } from "../../../bootstrap/stage2/host-driver.mjs";
import { DOMAINS, framedHash } from "../../../spec/generic-record-hir-v1/model.mjs";
import { flowCases } from "./flow-cases.mjs";

const [work] = process.argv.slice(2);
assert.ok(work, "usage: node check.mjs WORK");
const directory = fs.mkdtempSync(path.resolve(work, "flow-"));
const read = file => fs.readFileSync(file);
const outputs = prefix => [".c", ".ir", ".tokens"].map(suffix => prefix + suffix);
const checkpoint = file => fs.existsSync(file) ? read(file) : null;
const cases = flowCases();

// Wrap the definition in memory. Replacing an export would miss calls within
// the hosted compiler, which close over the original definition.
const compiler = read(new URL("../../../bootstrap/stage2/compiler.kofun", import.meta.url)).toString();
const signature = "fn authority_flow_query(source: Text, hir: Text) -> Text";
assert.equal(compiler.split(signature).length, 2, "expected one authority query");
const instrumented = compiler.replace(signature, signature.replace("_query", "_observed")) + `
${signature} {
    let projection = authority_flow_observed(source, hir)
    print("@flow@" + projection)
    return projection
}
`;
let printed, projections;
const hosted = loadCompiler({
    source: instrumented,
    validate: () => "",
    print(line) {
        if (line.startsWith("@flow@")) projections.push(Buffer.from(line.slice(6), "latin1"));
        else printed += line + "\n";
    },
});

function run(tool, args, status) {
    const result = spawnSync(path.resolve(work, tool), args, { stdio: ["ignore", "pipe", "pipe"] });
    if (result.error) throw result.error;
    const label = [tool, ...args].join(" ");
    assert.equal(result.stderr.length, 0, label + "\n" + result.stderr);
    assert.equal(result.status, status, label + "\n" + result.stdout);
    return result.stdout;
}

function checkReport(sample, report, stdout, status) {
    const { name, code, source, primary, related } = sample;
    const lines = report.toString().trimEnd().split("\n");
    const count = lines[0] === "count|0" && code === "E2S14" ? 0 : 1;
    assert.deepEqual(lines.slice(0, 3), ["count|" + count, "exit|" + status, "code|" + code], name);
    const message = stdout.toString();
    assert.ok(message.startsWith("error[" + code + "]: "), name + "\n" + message);
    if (!primary) {
        assert.match(message, /^error\[E2S10\]: unsupported Core parameter type \w+ at byte \d+\n$/, name);
        return count;
    }
    const [start, end] = primary;
    const data = Buffer.from(source);
    const token = data.subarray(start, end).toString();
    const secondary = [];
    let detail;
    if (code === "E354") {
        const again = token.startsWith("take ") || data.subarray(0, start).toString().endsWith("consume(into: ") ||
            data.subarray(end).toString().startsWith(" |> consume(");
        const first = related.join("..");
        const later = primary.join("..");
        secondary.push(["related", ...related, (again ? "first " : "") + "transferred by `take`"].join("|"));
        detail = "`" + token.replace(/^take /, "") + "` is an environment authority already transferred by `take` at bytes " +
            (again ? later + "; first transferred by `take` at bytes " + first
                : first + "; this use at bytes " + later + " has no authority left");
    } else if (code === "E355") {
        const mode = /(\w+) $/.exec(data.subarray(0, related[0]).toString())[1];
        secondary.push(["related", ...related, "borrowed here"].join("|"));
        detail = "`" + token + "` is a " + mode + " authority borrow and cannot be returned as an owned value at byte " + start;
    } else if (code === "E2S15") {
        detail = "Core function `transfer` expects Int for argument 2, got RootAuthority at byte " + start;
    } else if (code === "E2S158") {
        detail = "a pipeline subject whose slot 0 carrier is outside the call-arguments v1 matrix is not checked at byte " + start;
    } else if (code === "E2S122") {
        detail = "partial move `take value.field` is rejected in v1; move the whole record instead at bytes " + primary.join("..");
    } else if (code === "E2S123") {
        detail = "cannot take a binding in a short-circuit condition at byte " + start;
    } else if (code === "E353") {
        detail = "RootAuthority is an Owned authority and cannot be copied; pass it with `take`, or borrow it with `read` or `edit` at byte " + start;
    } else if (code === "E352") {
        detail = "no source construct creates a value of type RootAuthority; it is produced by the runtime and received as a parameter at byte " + start;
    } else if (code === "E2S162") {
        detail = "unknown call label `wrong` at byte " + start;
    } else {
        detail = (code === "E2S14" ? "statement follows `return`" : "unsupported authority flow shape") + " at byte " + start;
    }
    assert.equal(message, "error[" + code + "]: " + detail + "\n", name);
    const expected = ["E2S14", "E2S15", "E2S123", "E352", "E353"].includes(code) ? [start, start] : primary;
    assert.equal(lines[3], "primary|" + expected.join("|"), name);
    assert.deepEqual(lines.slice(4), secondary, name);
    return count;
}

// Only probe has annotated exits. The helpers may precede or follow it.
function checkFlow({ name, source, cleanup }, flow) {
    const data = bytes(source);
    const start = data.indexOf("fn probe(");
    const body = data.indexOf("{", start);
    const end = data.indexOf("\n}", body);
    const sections = flow.toString().split(/^owner\|/m).slice(1)
        .filter(section => Number(section.split("\n", 1)[0].split("|")[1]) === start);
    assert.equal(sections.length, 1, name + " probe owner");
    const [owner, ...rows] = sections[0].trimEnd().split("\n");
    const id = owner.split("|")[0];
    assert.equal(id, framedHash("kofun.stage2.authority-owner/v1", Buffer.from("probe")), name);
    const records = kind => rows.filter(line => line.startsWith(kind + "|")).map(line => line.split("|").slice(1));
    const params = [...data.slice(start, body).matchAll(/\b(take|read|edit) (\w+): (\w+Authority)/g)];
    const bindings = params.map(([_, mode, variable, type], i) => {
        const at = start + params[i].index + mode.length + 1;
        return [String(i), framedHash(DOMAINS.primitive, Buffer.from(type)), mode, String(at), String(at + variable.length), "live"];
    });
    assert.deepEqual(records("binding"), bindings, name + " parameters");
    const ordinal = variable => String(params.findIndex(p => p[2] === variable));
    const moves = [], borrows = [];
    for (const hit of data.slice(body, end).matchAll(/take (\w+)|(consume|peek|change)\(\w+: (\w+)\)/g)) {
        const [token, take, callee, arg] = hit;
        const stop = body + hit.index + token.length;
        if (take) moves.push([ordinal(take), body + hit.index, stop]);
        else if (callee === "consume") moves.push([ordinal(arg), stop - arg.length - 1, stop - 1]);
        else borrows.push([ordinal(arg), callee === "peek" ? "read" : "edit", stop - arg.length - 1, stop - 1, stop]);
    }
    for (const hit of data.slice(body, end).matchAll(/(\w+) \|> (consume|peek|change)\(\)/g)) {
        const [token, variable, callee] = hit;
        const start = body + hit.index;
        const stop = start + variable.length;
        if (callee === "consume") moves.push([ordinal(variable), start, stop]);
        else borrows.push([ordinal(variable), callee === "peek" ? "read" : "edit", start, stop, start + token.length]);
    }
    const sorted = entries => entries.map(row => row.join("|")).sort();
    if (name === "whole-return") {
        for (const hit of data.slice(body, end).matchAll(/return root/g)) {
            const start = body + hit.index + "return ".length;
            moves.push([ordinal("root"), start, start + 4]);
        }
    }
    assert.deepEqual(sorted(records("move")), sorted(moves), name + " transfers");
    assert.deepEqual(records("moved"), records("move"), name + " moved states");
    assert.deepEqual(sorted(records("borrow")), sorted(borrows), name + " call borrows");

    const edges = records("edge");
    for (const [i, [ordinal, kind, at]] of edges.entries()) {
        assert.equal(ordinal, String(i), name + " edge ordinal");
        const keyword = name === "optional-exit" ? /^\?\?/ : kind === "arm" ? /^(if|match)\b/ : /^while\b/;
        assert.match(data.slice(Number(at)), keyword, name + " edge source");
    }
    if (name === "optional-exit") {
        assert.deepEqual(edges.map(([, kind, , arm]) => [kind, arm]), [["arm", "0"], ["arm", "1"]]);
    }
    if (name === "while-borrow") {
        assert.deepEqual(edges.map(([, kind, , arm]) => [kind, arm]), [["while", "0"], ["while", "1"], ["back", "0"]]);
    }
    const exits = records("exit");
    const drops = [];
    assert.equal(new Set(exits.map(row => row[0])).size, exits.length, name + " exit ordinal");
    const observed = exits.map(([exit, at, list]) => {
        const live = list ? list.split(",") : [];
        for (const [i, decl] of live.entries()) {
            const binding = bindings.find(row => row[3] === decl);
            assert.equal(binding?.[2], "take", name + " cleanup owner");
            assert.ok(!i || Number(live[i - 1]) > Number(decl), name + " release order");
            drops.push([binding[0], exit]);
        }
        return [at, ...live];
    });
    assert.deepEqual(sorted(observed), sorted(cleanup.map(({ at, live }) => [at, ...live])), name + " exits");
    assert.deepEqual(sorted(records("internal-dropped")), sorted(drops), name + " drops");
    // The forward declaration variant changes only the source coordinates.
    return [id, ...bindings.map(([i, type, mode, a, z]) => [i, type, mode, a - start, z - start]),
        ...edges.map(([i, kind, at, arm]) => [i, kind, at - start, arm]),
        ...exits.map(([exit, at]) => [exit, at - start]), ...moves.map(([b, a, z]) => [b, a - start, z - start])];
}

// Exercise the assertions against corrupt projections, including a live
// alternative lost at the join and a back edge omitted from the loop.
function mutations(sample, flow) {
    const changes = {
        "while-borrow": [/^edge\|\d+\|back\|.*\n/m, /^borrow\|.*\n/m, /^moved\|.*\n/m],
        "if-maybe-moved": [/^exit\|1\|.*\n/m, /^internal-dropped\|0\|1\n/m],
        "reverse-cleanup": [/^binding\|4\|.*\n/m],
    };
    for (const pattern of changes[sample.name] ?? []) {
        const bad = flow.toString().replace(pattern, "");
        assert.notEqual(bad, flow.toString());
        assert.throws(() => checkFlow(sample, Buffer.from(bad)), assert.AssertionError);
    }
}

const remap = path.join(directory, "remap");
fs.mkdirSync(remap);
const normalized = new Map();
for (const sample of cases) {
    const { name, source, code } = sample;
    const status = code === "E2S10" ? 3 : 1;
    const input = path.join(directory, name + ".kofun");
    const other = path.join(remap, "moved-" + name + ".kofun");
    fs.writeFileSync(input, source);
    fs.writeFileSync(other, source);
    let baseline;
    for (const [i, file] of [input, input, other].entries()) {
        const prefix = path.join(directory, name + "-" + i);
        const cli = outputs(prefix);
        const stdout = run("stage2", ["--compile-outcome", file, ...cli], status);
        const artifacts = cli.map(checkpoint);
        assert.equal(artifacts[0], null, name + " unexpected C");
        for (const tool of ["driver-O0", "driver-O2"]) {
            for (const adapter of ["cli", "api"]) {
                const out = prefix + "-" + tool + "-" + adapter;
                const observed = run(tool, [adapter, file, out], status);
                assert.deepEqual(observed, stdout, out + " diagnostic");
                const actual = outputs(out).map(checkpoint);
                assert.deepEqual(actual, adapter === "cli" ? artifacts : [null, null, null], out + " artifacts");
                const report = read(out + ".diagnostic");
                const flow = read(out + ".flow");
                if (!baseline) {
                    const count = checkReport(sample, report, stdout, status);
                    if (sample.cleanup) {
                        normalized.set(name, checkFlow(sample, flow));
                        mutations(sample, flow);
                    }
                    baseline = { count, report, flow, stdout, artifacts };
                }
                assert.deepEqual({ report, flow, stdout, artifacts }, {
                    report: baseline.report, flow: baseline.flow, stdout: baseline.stdout, artifacts: baseline.artifacts,
                }, out + " adapter repeat or path drift");
            }
        }

        printed = "";
        projections = [];
        const files = outputs(prefix + "-hosted");
        const result = hosted.compile_file(...[file, ...files].map(bytes));
        assert.equal(Number(result), status, prefix + " hosted\n" + printed);
        assert.deepEqual(Buffer.from(printed, "latin1"), stdout, prefix + " hosted diagnostic");
        assert.deepEqual(files.map(checkpoint), artifacts, prefix + " hosted artifacts");
        assert.deepEqual(projections, baseline.count ? [baseline.flow] : [], prefix + " hosted query");
    }
}
assert.deepEqual(normalized.get("if-both"), normalized.get("if-both-forward"), "declaration reorder");
console.log("PASS: " + cases.length + " authority flow cases agree on exits, diagnostics and private state");
