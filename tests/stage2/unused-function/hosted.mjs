// The same source through `compiler.kofun`, run by the hosted driver, so a
// rule that exists only in `compiler.c` does not pass.
import assert from 'node:assert/strict';
import path from 'node:path';
import {bytes, loadCompiler} from '../../../bootstrap/stage2/host-driver.mjs';

const [source, ...output] = process.argv.slice(2).map(name => path.resolve(name));
assert.equal(output.length, 3);
const hosted = loadCompiler({print() {}, validate() { return ''; }});
assert.equal(Number(hosted.compile_file(...[source, ...output].map(bytes))), 0);
