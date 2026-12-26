import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {evaluateBool} from './evaluate-bool.mjs';

// Independent replay of the DD-035 example, without interpreting HIR or
// consulting the evaluator's choice of input, order, booleans or shrink.
function replay(report, empty) {
    const and = [[false, false], [false, true]];
    const lhs = value => and[Number(empty)][Number(value)];
    const witness = [false, true].find(value => lhs(value) !== value);
    assert.equal(typeof witness, 'boolean');
    assert.equal(report.outcome, 'counterexample');
    assert.equal(report.implementation, 'BrokenBoolMonoid');
    assert.equal(report.equation, 'Monoid.left_identity');
    assert.deepEqual(report.bindings, [{name: 'value', value: witness}]);
    assert.equal(report.left, lhs(witness));
    assert.equal(report.right, witness);
    assert.equal(report.checked, 2);
    assert.deepEqual(report.shrink, [
        {bindings: [{name: 'value', value: false}], left: lhs(false), right: false},
    ]);
}

export function checkCounterexample({emitPair, file, fixtures, read}) {
    const fixture = name => read(path.join(fixtures, name + '.kofun'));
    function fromSource(source) {
        // Both projections are always re-emitted from this private snapshot.
        const input = file('laws.kofun');
        fs.writeFileSync(input, source);
        const hir = JSON.parse(emitPair(input, '--emit-law-hir'));
        const bodies = JSON.parse(emitPair(input, '--emit-law-operation-bodies'));
        assert.equal(read(input), source);
        return [hir, bodies];
    }
    const run = source => evaluateBool(...fromSource(source));
    const good = fixture('bool-and');
    const bad = good.replace('return true', 'return false')
        .replaceAll('BoolAndMonoid', 'BrokenBoolMonoid').replaceAll('bool_and_empty', 'bool_wrong_empty');
    const positive = fromSource(good);
    const complete = evaluateBool(...positive);
    assert.deepEqual(complete, {outcome: 'complete', planned: 12, checked: 12, steps: 201});
    const negative = fromSource(bad);
    const failure = evaluateBool(...negative);
    replay(failure, false);
    assert.equal(failure.planned, 12);
    // Eight visits per substitution, including equality. The first two
    // cases take 16 steps and shrinking must draw from the same budget.
    assert.equal(failure.steps, 24);
    assert.throws(() => evaluateBool(...negative, {stepLimit: 16}), {code: 'step-budget'});
    assert.deepEqual(run(bad), failure, 'a new pair of emissions reconstructs the entire report');
    for (const result of [complete, failure]) {
        for (const field of ['assurance', 'evidence', 'requested_assurance', 'schema'])
            assert.ok(!Object.hasOwn(result, field));
    }

    const swapped = bad.replace(/(    equation left_identity[^]*?)(    equation right_identity[^]*?)(?=    equation associativity)/,
        '$2$1');
    // Only true && false reads both operands in the reordered check.
    assert.deepEqual(run(swapped), {...failure, equation: 'Monoid.right_identity', steps: failure.steps + 1});
    const renamed = bad.replaceAll('BrokenBoolMonoid', 'Mismatched').replaceAll('Monoid', 'Shape')
        .replaceAll('combine', 'pair').replaceAll('empty', 'start')
        .replace('    start = bool_wrong_start\n    pair = bool_and_pair',
            '    pair = bool_and_pair\n    start = bool_wrong_start');
    assert.deepEqual(run(renamed), {...failure, implementation: 'Mismatched', equation: 'Shape.left_identity'});
    const unary = run(fixture('contextual'));
    assert.equal(unary.outcome, 'complete');
    assert.equal(unary.checked, 2);
    const extra = fixture('contextual').replace('Bool = all', 'Bool = all\n    domain maybe: Bool? = all');
    assert.deepEqual(run(extra), unary, 'an unused Optional domain adds no cases');
    const optional = fromSource(extra.replace('x: T in values', 'x: T in values, m: Bool? in maybe'));
    assert.throws(() => evaluateBool(...optional), {code: 'invalid-input'});

    // The two identity equations still hold. The last coordinate changes
    // fastest, so the first missing factor is exposed on case 4 + 7.
    const nested = run(good.replace('combine(first, combine(second, third))', 'combine(first, second)'));
    assert.equal(nested.equation, 'Monoid.associativity');
    assert.equal(nested.checked, 11);
    assert.deepEqual([nested.left, nested.right], [false, true]);
    const tuple = probe => probe.bindings.map(b => b.value);
    assert.deepEqual(tuple(nested), [true, true, false]);
    assert.deepEqual(nested.shrink.map(tuple), [[false, true, false], [true, false, false]]);
    for (const probe of nested.shrink) assert.deepEqual([probe.left, probe.right], [false, false]);

    // Conjunction is commutative. Only asymmetric operations expose a swap.
    for (const [operand, equation, checked] of [
        ['left', 'Monoid.left_identity', 1],
        ['right', 'Monoid.right_identity', 3],
    ]) {
        const result = run(good.replace('left && right', operand));
        assert.equal(result.equation, equation);
        assert.equal(result.checked, checked);
        assert.deepEqual(result.bindings, [{name: 'value', value: false}]);
        assert.deepEqual([result.left, result.right, result.shrink], [true, false, []]);
    }

    // An equal-width change can leave *every declaration byte* unchanged.
    const changed = fromSource(good.replace('left && right', 'left && false'));
    assert.deepEqual(changed[0], positive[0]);
    assert.notDeepEqual(changed[1], positive[1]);
    assert.equal(evaluateBool(...changed).outcome, 'counterexample');
    assert.throws(() => replay(failure, true), assert.AssertionError);
    for (const forge of [
        r => { r.bindings[0].value = false; },
        r => { r.left = true; },
        r => { r.right = false; },
        r => { r.shrink[0].left = true; },
    ]) {
        const copy = structuredClone(failure);
        forge(copy);
        assert.throws(() => replay(copy, false), assert.AssertionError);
    }

    function invalid(change) {
        const inputs = structuredClone(negative);
        change(...inputs);
        assert.throws(() => evaluateBool(...inputs), {code: 'invalid-input'});
    }
    invalid((_, b) => { b.file_id += 'x'; });
    invalid((_, b) => { b.implementation++; });
    invalid((_, b) => { b.bodies.pop(); });
    invalid((_, b) => { b.bodies[1].effects.push('io'); });
    invalid((_, b) => { b.bodies[0].return.value = 0; });
    invalid((_, b) => { b.bodies[1].return.operands[1].target = -1; });
    invalid((h, b) => { b.bodies[1].function = h.functions[0].span[0]; });
    invalid(h => { h.check.equality.kind = 'custom'; });
    invalid(h => { h.family.equations[0].left.arguments.pop(); });
    invalid(h => { h.family.equations[2].right.target = -1; h.family.equations[2].right.kind = 'ref'; });
    invalid(h => { h.family.equations[1].span = h.family.equations[0].span; });
    invalid(h => { const ps = h.family.equations[2].parameters; ps[0].span = ps[1].span; });

    // The last step is required both for a complete traversal and for the
    // failed check's shrink probe. Never publish either partial observation.
    for (const [inputs, expected] of [[positive, complete], [negative, failure]]) {
        assert.ok(expected.steps > 1);
        assert.deepEqual(evaluateBool(...inputs, {stepLimit: expected.steps}), expected);
        for (const stepLimit of [0, expected.steps - 1])
            assert.throws(() => evaluateBool(...inputs, {stepLimit}), {code: 'step-budget'});
        let polls = 0;
        const signal = {get aborted() { return ++polls > 10; }};
        assert.throws(() => evaluateBool(...inputs, {signal}), {code: 'cancelled'});
    }
    assert.throws(() => evaluateBool(...positive, {signal: AbortSignal.abort()}), {code: 'cancelled'});
    for (const stepLimit of [-1, 0.5, NaN, 10_000_001])
        assert.throws(() => evaluateBool(...positive, {stepLimit}), {code: 'invalid-input'});

    console.log('PASS: all 12 valid cases, ordered counterexamples, fresh replay, shrinking, step limits and cancellation');
    console.log(JSON.stringify(failure));
}
