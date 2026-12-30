// Build single-change controls in the private work directory. Each one
// must compile and produce a specific wrong answer on the corresponding
// fixture. A build failure cannot satisfy the control.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const [source, directory] = process.argv.slice(2);
const original = fs.readFileSync(source, "utf8");
function change(name, before, after) {
    assert.equal(original.split(before).length, 2, name);
    const modified = original.replace(before, after);
    assert.notEqual(modified, original);
    fs.writeFileSync(path.join(directory, name + ".c"), modified);
}
change("ordinal", "scope.query->arguments[i]", "scope.query->arguments[0]");
change("partial",
    "status = member_type(scope, type);\n        if (status) return status;\n    }\n    if (members.length",
    "status = member_type(scope, type);\n        if (status && view == KOFUN_KIF_VISIBILITY_PUBLIC) return status;\n    }\n    if (members.length");
change("package", "if (r->view < view) return KOFUN_NOMINAL_VISIBILITY;", "");
