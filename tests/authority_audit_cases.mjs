// Writes the compiler's environment authority corpus for the deletion control
// of tests/authority_audit_metadata.sh, one file and expected code per case.
import fs from "node:fs";
import path from "node:path";
import { cases } from "./conformance/environment-authority-compiler/cases.mjs";

const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const rows = cases.map((item, index) => {
    const file = path.join(out, `${index}.kofun`);
    fs.writeFileSync(file, item.source);
    return `${file}\t${item.code}\t${item.name}`;
});
fs.writeFileSync(path.join(out, "list.tsv"), rows.join("\n") + "\n");
