// #1922. The expected answers use JS strings and sets, independently of
// either compiler's private key representation. ASCII sort is byte order.
import assert from "node:assert/strict";
import { bytes, text } from "../../../bootstrap/stage2/host-driver.mjs";

export function checkKeys(hosted, native) {
    let cases = 0;
    function check(op, parent, raw, count, fields) {
        const expected = fields.join("|");
        const outcome = hosted.environment_decision(bytes(op), bytes(parent), bytes(raw), BigInt(count));
        assert.equal(text(outcome), expected, op + " hosted");
        for (const level of [0, 2]) {
            const result = native(level, ["decision", op, parent, raw, String(count)]);
            assert.equal(result.status, 0, result.stderr);
            assert.equal(result.stdout, expected + "\n", op + " native");
        }
        ++cases;
    }
    for (const key of ["", "A", "_", "_0", "_1_B", "AZ09_", "API_HOST", "DB_URL",
        "0", "9A", "a", "api", "A_Bc", "API-HOST", " A", "A ", "A\t", "A\n", "A=B",
        "Ä", "日本語", "ÅA", "A\u0301", "?", "-", ",", "|", "A".repeat(254),
        "_".repeat(255), "A".repeat(256), "B".repeat(257), "A".repeat(254) + "é"]) {
        const valid = /^[A-Z_][A-Z0-9_]{0,254}$/.test(key);
        check("parse", "-", key, 1, valid ? [key, "ok", key, "-", "-"] :
            ["-", "InvalidEnvironmentKey", "-", "-", "-"]);
    }
    check("parse", "-", "", -1, ["?", "dynamic", "?", "-", "-"]);

    const keys = Array.from({ length: 256 }, (_, index) => "K" + index);
    const names = ["_", "A_0", "API_HOST", "DB_URL", "A0", "A", "AA", "A_", "Z"];
    function known(op, parent, requested) {
        const sorted = requested.slice().sort().join(",");
        const grant = op === "authorize";
        const before = grant ? "-" : parent.slice().sort().join(",");
        const returned = ["-", "-", before];
        const selected = new Set(requested);
        let expected;
        if (requested.length > 256) {
            expected = ["-", "EnvironmentAuthorityKeyLimitExceeded", ...returned];
        } else if (selected.size !== requested.length) {
            expected = ["-", "DuplicateEnvironmentKey", ...returned];
        } else if (!grant && requested.some(key => !parent.includes(key))) {
            expected = [sorted, "widen", "-", "-", "-"];
        } else {
            const rest = parent.filter(key => !selected.has(key)).sort().join(",");
            expected = [sorted, "ok", sorted, op === "partition" ? rest : "-", "-"];
        }
        check(op, before, requested.join(","), requested.length, expected);
    }
    for (const op of ["authorize", "restrict", "partition"]) {
        for (const list of [[], ["A"], ["A", "A"], ["A", "AB"], ["AB", "AB"],
            names, names.slice().reverse(), names.slice(1).concat("_")]) {
            known(op, names, list);
        }
        known(op, [], []);
        known(op, keys, keys.slice().reverse());
        known(op, keys, keys.concat("OTHER"));
        known(op, [], keys.concat("K0"));
        known(op, [], keys.slice(1).concat("K1"));
    }
    check("authorize", "-", "A,?", 2, ["?", "dynamic", "?", "-", "-"]);
    for (const op of ["partition", "restrict"]) {
        check(op, "API_HOST", "?", 1, ["?", "dynamic", "?", op === "partition" ? "?" : "-", "API_HOST"]);
        check(op, "?", "A", 1, ["A", "dynamic", "A", op === "partition" ? "?" : "-", "?"]);
        check(op, "API_HOST", "DB_URL,?,DB_URL", 3, ["-", "DuplicateEnvironmentKey", "-", "-", "API_HOST"]);
    }
    for (const [parent, input, outcome] of [
        ["API_HOST,DB_URL", "API_HOST", "member"], ["", "A", "outside"],
        ["API_HOST", "API", "outside"], ["API_HOST", "HOST", "outside"],
        ["?", "A", "dynamic"], ["", "?", "dynamic"], ["A", "?", "dynamic"],
    ]) check("get", parent, input, 1, [input, outcome, "-", "-", "-"]);
    return cases;
}
