// Exercise only the public CLI. Check repeated builds against the frozen
// validator and check failed builds with and without a preexisting artifact.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    canonical, makeManifest, validateModule,
} from "../../../spec/wasi-command-profile-v1/model.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const cli = path.join(root, "bin/kofun");
fs.mkdirSync(path.join(root, "build"), { recursive: true });
const dir = fs.mkdtempSync(path.join(root, "build/wasi-command-test."));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
const env = { ...process.env, KOFUN_WASM_BUILD_DIR: path.join(dir, "compiler") };
const target = "wasm32-wasi-command1";

function compile(source, grants, pages, output) {
    const args = ["build", "program.kofun", "--target", target, "-o", output];
    fs.writeFileSync(path.join(dir, "program.kofun"), source);
    if (grants) {
        const manifest = canonical({ ...makeManifest(grants), memoryPages: pages });
        fs.writeFileSync(path.join(dir, "manifest.json"), manifest);
        args.push("--wasi-manifest", "manifest.json");
    }
    const run = spawnSync(cli, args, { cwd: dir, env, encoding: "utf8", timeout: 60000 });
    if (run.error) throw run.error;
    return run;
}

export function build(source, grants, expected, pages = 2) {
    const manifest = makeManifest(grants);
    const emit = name => {
        const result = compile(source, grants, pages, name);
        assert.equal(result.status, 0, result.stderr + source.slice(0, 480));
        const bytes = fs.readFileSync(path.join(dir, name));
        fs.unlinkSync(path.join(dir, name));
        return bytes;
    };
    const bytes = emit("first.wasm");
    assert.deepEqual(emit("second.wasm"), bytes);
    assert.deepEqual(validateModule(bytes, manifest).imports, expected);
    const module = new WebAssembly.Module(bytes);
    const identity = WebAssembly.Module.customSections(module, "kofun.wasi-command1");
    assert.equal(identity.length, 1);
    const digest = createHash("sha256").update(canonical({ ...manifest, memoryPages: pages })).digest("hex");
    assert.deepEqual(Buffer.from(identity[0]), Buffer.concat([Buffer.of(1, 64), Buffer.from(digest)]));
    return { bytes, module, manifest };
}

export function refuse(source, reason, grants, pages = 2) {
    for (const prior of [false, true]) {
        const artifact = path.join(dir, "refused.wasm");
        if (prior) fs.writeFileSync(artifact, "prior");
        const result = compile(source, grants, pages, "refused.wasm");
        assert.equal(result.status, 1, result.stderr + source.slice(0, 240));
        assert.equal(result.stdout, "");
        assert.match(result.stderr, reason);
        if (prior) {
            assert.equal(fs.readFileSync(artifact, "utf8"), "prior");
            fs.unlinkSync(artifact);
        } else assert(!fs.existsSync(artifact));
        assert(!fs.readdirSync(dir).some(n => n.includes(".tmp.")));
    }
}
