// #1287. The two compilers have already produced byte-identical C. Run
// each unmodified translation unit in isolation, including the R010 cases.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const headers = fileURLToPath(new URL("../../../bootstrap/stage2/", import.meta.url));
const strict = ["-std=c11", "-Wall", "-Wextra", "-Werror", "-pedantic", "-I", headers];
const sanitize = ["-O1", "-g", "-fsanitize=address,undefined", "-fno-omit-frame-pointer"];

// These fixtures each have one match. Their trace checks *which* arms
// execute, while the C checks enforce the dispatch and snapshot contracts.
function checkDispatch({ name, cPath, dispatch }) {
    if (!dispatch) return;
    const c = fs.readFileSync(cPath, "utf8");
    assert.equal(c.match(/\bkofun_match_value\s*=/g)?.length, 1, name + " scrutinee snapshot");
    if (dispatch === "switch") {
        assert.equal(c.match(/\bswitch\s*\(kofun_match_value\.tag\)/g)?.length, 1, name + " dense switch");
        const tags = [...c.matchAll(/case INT64_C\((\d+)\):/g)].map(match => Number(match[1]));
        assert.deepEqual(tags, [2, 1, 0], name + " tag order");
    } else {
        assert.equal(dispatch, "ordered", name);
        assert.doesNotMatch(c, /\bswitch\s*\(/, name);
        assert.match(c, /if\s*\(!kofun_match_selected &&/, name);
    }
    if (name.startsWith("ordered-")) {
        // Compiling this source must also check the two nested layouts.
        const offsets = [...c.matchAll(/_Static_assert\(offsetof\((KofunADT_\w+), payload_(\w+)\) == 8,/g)];
        assert.deepEqual(offsets.map(match => match[2]), ["One", "Some"], name + " inner and outer offsets");
        for (const [, type, field] of offsets) {
            const size = field === "One" ? 16 : 24;
            assert.ok(c.includes("_Static_assert(sizeof(" + type + ") == " + size + ","), name + " " + field + " size");
            assert.ok(c.includes("_Static_assert(_Alignof(" + type + ") == 8,"), name + " " + field + " alignment");
        }
    }
}

function run(file, args, env, expected, label) {
    const p = spawnSync(file, args, { env, encoding: "utf8" });
    if (p.error) throw p.error;
    assert.equal(p.status, expected.status, label + "\n" + (p.signal ?? "") + p.stdout + p.stderr);
    assert.equal(p.stderr, expected.stderr, label + " stderr");
    assert.equal(p.stdout, expected.stdout, label + " stdout");
}

export function runPrograms({ work, cases }) {
    assert.ok(cases.length > 0, "missing match programs");
    const cc = process.env.CC || "cc";
    const dir = fs.mkdtempSync(path.resolve(work, "runtime-"));
    const exe = path.join(dir, "program.exe");
    const env = {
        ...process.env, TMPDIR: dir,
        ASAN_OPTIONS: "detect_leaks=1:halt_on_error=1", UBSAN_OPTIONS: "halt_on_error=1",
    };
    const probe = spawnSync(cc, [...strict, "-fanalyzer", "-x", "c", "-c", "-", "-o", path.join(dir, "probe.o")],
        { env, input: "int probe;\n" });
    if (probe.error) throw probe.error;
    assert.equal(probe.signal, null, "C analyzer probe interrupted");
    const analyzer = probe.status === 0;
    const modes = [analyzer ? ["-O0", "-fanalyzer"] : ["-O0"], ["-O2"], sanitize];
    const clean = { status: 0, stdout: "", stderr: "" };
    let executions = 0;
    for (const sample of cases) {
        checkDispatch(sample);
        const expected = sample.runtime ?? { ...clean, stdout: sample.output };
        for (const flags of modes) {
            const label = sample.name + " " + flags.join(" ");
            run(cc, [...strict, ...flags, sample.cPath, "-o", exe], env, clean, label + " compile");
            run(exe, [], env, expected, label);
            fs.unlinkSync(exe);
            ++executions;
        }
    }
    return { executions, analyzer };
}
