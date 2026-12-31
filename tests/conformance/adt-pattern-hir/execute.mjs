// Keep the projected pattern and its offsets. Only the empty main changes
// for ordinary compilation, where it supplies inputs and reports the values.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

export function withCalls(source, checks) {
    assert.ok(checks.length);
    const lines = checks.map(([call]) => "    print(" + call + ")");
    const program = source.replace("fn main() {}", ["fn main() {", ...lines, "}"].join("\n"));
    assert.notEqual(program, source, "missing empty main in match fixture");
    return program;
}

// The two seeds and the hosted compiler must first emit byte-identical C.
// Build that product once, including at the largest accepted pattern bounds.
export function checkOutput(file, checks) {
    const binary = file + ".bin";
    function run(command, args) {
        const result = spawnSync(command, args, { encoding: "utf8" });
        if (result.error) throw result.error;
        assert.equal(result.status, 0, file + "\n" + result.stderr);
        assert.equal(result.stderr, "", file);
        return result.stdout;
    }
    run(process.env.CC || "cc", ["-std=c11", "-O0", "-pedantic-errors", "-Werror", file, "-o", binary]);
    assert.equal(run(binary, []), checks.map(([, value]) => value + "\n").join(""), file);
}
