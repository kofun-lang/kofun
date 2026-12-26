import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const mode = '--emit-law-operation-bodies';
const declaration = '--emit-law-hir';
const fixture = (fixtures, name) => path.join(fixtures, name + '.kofun');
const span = (source, token, from = 0) => {
    const bytes = Buffer.from(source);
    const at = bytes.indexOf(token, from);
    assert.notEqual(at, -1, token);
    return [at, at + Buffer.byteLength(token)];
};
const diagnostic = (message, [start, end]) =>
    'error[E2S232]: ' + message + ' at bytes ' + start + '..' + end + '\n';

export function checkBodies({canonical, emitPair, file, fixtures, logical, read, refuse}) {
    const original = fixture(fixtures, 'contextual');
    const bad = fixture(fixtures, 'body-type');
    const identity = read(original);
    const monoid = read(fixture(fixtures, 'bool-and'));
    function input(source) {
        const target = file('selected.kofun');
        fs.writeFileSync(target, source);
        return target;
    }
    function checked(source) {
        const name = input(source);
        const hir = JSON.parse(emitPair(name, declaration));
        const result = JSON.parse(emitPair(name, mode));
        // The complete root is private bound data. Compare identities with the
        // declaration entry, including after a source reordering and renaming.
        assert.deepEqual(Object.keys(result), ['file_id', 'implementation', 'bodies']);
        assert.equal(result.file_id, hir.file_id);
        assert.equal(result.implementation, hir.implementation.span[0]);
        assert.equal(result.bodies.length, hir.implementation.bindings.length);
        for (const [i, body] of result.bodies.entries()) {
            const binding = hir.implementation.bindings[i];
            const fn = hir.functions.find(f => f.span[0] === binding.function);
            const op = hir.family.operations.find(o => o.span[0] === binding.operation);
            assert.equal(fn.type, op.type);
            const start = span(source, '{', fn.span[1])[0];
            assert.deepEqual(body, {
                ...binding, type: fn.type, parameters: fn.parameters, effects: [],
                body_span: [start, fn.declaration_span[1]], return: body.return,
            });
        }
        return result.bodies;
    }

    const [id] = checked(identity);
    assert.deepEqual(id.return, {
        kind: 'ref', target: id.parameters[0].span[0], type: 'Bool',
        span: span(identity, 'x', id.body_span[0]),
    });
    assert.equal(read(bad), identity.replace('return x', 'return 0'));
    assert.equal(emitPair(original, declaration), emitPair(bad, declaration),
        'equal-length body edits leave v1 declaration bytes unchanged');
    const golden = read(path.join(fixtures, 'body-type.stderr'));
    assert.equal(golden, diagnostic('expected a Bool literal or parameter', span(read(bad), '0')));
    refuse(bad, golden, logical, mode);

    function conjunction(source, expected) {
        const [empty, combine] = checked(source);
        assert.deepEqual(empty.return, {
            kind: 'literal', value: expected, type: 'Bool',
            span: span(source, String(expected), empty.body_span[0]),
        });
        const operands = combine.parameters.map(p => ({
            kind: 'ref', target: p.span[0], type: 'Bool', span: span(source, p.name, combine.body_span[0]),
        }));
        assert.deepEqual(combine.return, {
            kind: 'and', operands, type: 'Bool', span: [operands[0].span[0], operands[1].span[1]],
        });
        return empty.return.value;
    }
    const yes = conjunction(monoid, true);
    const no = conjunction(monoid.replace('return true', 'return false'), false);
    assert.notEqual(yes, no);
    const blocks = monoid.split(/\n\n(?=fn |impl |check laws )/);
    const renamed = [blocks[4], blocks[3], blocks[2], blocks[0], blocks[1]].join('\n\n')
        .replaceAll('BoolAndMonoid', 'Concrete').replaceAll('Monoid', 'Shape')
        .replaceAll('bool_and_empty', 'produce').replaceAll('bool_and_combine', 'pair')
        .replaceAll('empty', 'zero').replaceAll('combine', 'join');
    conjunction('# 順序\n' + renamed, true);

    // A different same-signature definition matters only when selected.
    const extra = 'fn other(x: Bool) -> Bool { return 0 }\n' + identity;
    assert.equal(checked(extra)[0].return.kind, 'ref');
    const rebound = extra.replace('identity = operation', 'identity = other');
    refuse(input(rebound), diagnostic('expected a Bool literal or parameter', span(rebound, '0')), logical, mode);
    const chain = checked(identity.replace('return x', 'return true && x && false'))[0];
    assert.deepEqual(chain.return.operands.map(o => o.value ?? o.target), [true, chain.parameters[0].span[0], false]);

    for (const [statement, token, reason] of [
        ['return missing', 'missing', 'unbound law operation parameter'],
        ['return x && y', 'y', 'unbound law operation parameter'],
        ['return x && 0', '0', 'expected a Bool literal or parameter'],
        ['return print(x)', 'print', 'calls are unsupported in law operations'],
        ['return operation(x)', 'operation', 'calls are unsupported in law operations'],
        ['return helper(x)', 'helper', 'calls are unsupported in law operations'],
        ['print(x) return x', 'print', 'expected a single law operation return'],
        ['return x || false', '||', 'unsupported law operation syntax'],
        ['return x return false', 'return false', 'unsupported law operation syntax'],
        ['return x &&', '}', 'expected a Bool literal or parameter'],
    ]) {
        const source = '# 純粋\nfn helper(y: Bool) -> Bool { return y }\n' + identity.replace('return x', statement);
        const start = span(source, '{', span(source, 'fn operation')[1])[1];
        const loc = span(source, token, start);
        if (token === 'return false') loc[1] = loc[0] + 'return'.length;
        refuse(input(source), diagnostic(reason, loc), logical, mode);
    }
    const later = monoid.replace('return left && right', 'return left && print(right)');
    refuse(input(later), diagnostic('calls are unsupported in law operations', span(later, 'print')), logical, mode);
    refuse(canonical, diagnostic('unsupported law operation signature', span(read(canonical), 'optional_pure')), logical, mode);
    for (const test of ['signature', 'unknown-binding']) {
        refuse(fixture(fixtures, test), read(path.join(fixtures, test + '.stderr')), logical, mode);
    }
    console.log('PASS: pure Boolean law operation bodies, declaration identities and transactional refusals on both halves');
}
