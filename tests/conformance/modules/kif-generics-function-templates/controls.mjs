import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const [source, work] = process.argv.slice(2);
const original = fs.readFileSync(source, "utf8");
function change(name, needle, replacement) {
    assert.equal(original.split(needle).length, 2);
    fs.writeFileSync(path.join(work, name + ".c"), original.replace(needle, replacement));
}
change("open-slot", "memcmp(f->parameters + REF * f->slot, f->result, REF)", "0");
change("binder-map", " || be16(entry + 32) != i", "");
