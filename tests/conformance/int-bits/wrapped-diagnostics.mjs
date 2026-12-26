// A group or negation must never wrap a diagnostic in C syntax (#1880).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";

const [native, work] = process.argv.slice(2);
let message = "";
const hosted = loadCompiler({ print: line => { message += text(line) + "\n"; }, validate: () => "" });

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  assert.equal(result.stderr, "", args.join(" "));
  return result;
}

function compile(name, source, error = "") {
  const base = path.join(work, "wrapped-" + name);
  const input = base + ".kofun";
  fs.writeFileSync(input, source);
  const outputs = side => [".c", ".ir", ".tokens"].map(ext => base + side + ext);
  const c = outputs("-native");
  const k = outputs("-hosted");
  const result = run(native, ["--compile-outcome", input, ...c]);
  message = "";
  const status = Number(hosted.compile_file(...[input, ...k].map(bytes)));
  assert.equal(result.status, error ? 1 : 0, name + " native exit");
  assert.equal(status, result.status, name + " hosted exit");
  assert.equal(result.stdout, error || c[0] + "\n", name + " native outcome");
  assert.equal(message, error || k[0] + "\n", name + " hosted outcome");
  // These are lowering errors. The parser has already written both checkpoints.
  for (const i of [1, 2]) {
    const data = fs.readFileSync(c[i]);
    assert.ok(data.length > 0 && data.equals(fs.readFileSync(k[i])), c[i]);
  }
  if (error) {
    for (const file of [c[0], k[0]]) assert.ok(!fs.existsSync(file), file);
    return;
  }
  assert.ok(fs.readFileSync(c[0]).equals(fs.readFileSync(k[0])), name + " generated C");
  return c[0];
}

// Refuse each mistake independently, then run all one-token repairs in one binary.
const cases = [
  ["bare", "(1).and(true)", 1],
  ["grouped", "((1).and(true))", 1],
  ["negated", "-(1).and(true)", -1],
  ["positive", "+(1).and(true)", 1],
  ["nested", "(-((1).and(true)))", -1],
];
const functions = [];
const prints = [];
const expected = [];
for (const [name, expression, value] of cases) {
  const fn = `fn ${name}() -> Int { return ${expression} }\n`;
  const print = `    print(${name}())\n`;
  const source = fn + "fn main() -> Int {\n" + print + "    return 0\n}\n";
  const offset = Buffer.from(source).indexOf("true");
  compile(name, source, "error[E2S168]: `and` takes `Int` arguments at byte " + offset + "\n");
  functions.push(fn.replace("true", "3"));
  prints.push(print);
  expected.push(value);
}
// A diagnostic-looking string inside the emitted expression is ordinary data.
prints.push('    print(-(len("error[E2S32]")))\n');
expected.push(-12);
const repaired = functions.join("") + "fn main() -> Int {\n" + prints.join("") + "    return 0\n}\n";
const generated = compile("repaired", repaired);
const binary = path.join(work, "wrapped-repaired");
const build = run(process.env.CC || "cc", ["-std=c11", "-O2", generated, "-o", binary]);
assert.equal(build.status, 0);
const program = run(binary, []);
assert.equal(program.status, 0);
assert.equal(program.stdout, expected.join("\n") + "\n");
console.log("PASS: groups and signs preserve the inner bit diagnostic and execute the repaired calls");
