import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {countCases, planCases} from './case-plan.mjs';

const fixture = new URL('./fixtures/canonical.golden.json', import.meta.url);
const optional = JSON.parse(readFileSync(fixture, 'utf8'));
const plan = planCases(optional);
assert.deepEqual(plan.domains, [{id: 2059, size: 2}, {id: 2089, size: 3}, {id: 2120, size: 9}]);
assert.deepEqual(plan.equations, [
    {id: 1193, count: 18}, {id: 1333, count: 3}, {id: 1427, count: 243},
]);
assert.equal(plan.total, 264);
assert.deepEqual(Object.keys(plan).sort(), ['cases', 'domains', 'equations', 'total']);

// Independent reference order, including two independent choices from the
// same function domain. The coordinates are the outputs for false and true.
const bool = [false, true];
const maybe = [null, false, true];
const tables = maybe.flatMap(a => maybe.map(b => [a, b]));
const expected = [];
const bind = (parameter, value) => ({parameter, value});
for (const b of bool)
    for (const f of tables)
        expected.push({equation: 1193, bindings: [bind(1216, b), bind(1244, f)]});
for (const m of maybe)
    expected.push({equation: 1333, bindings: [bind(1357, m)]});
for (const m of maybe)
    for (const f of tables)
        for (const g of tables)
            expected.push({equation: 1427, bindings: [bind(1450, m), bind(1479, f), bind(1516, g)]});
assert.deepEqual([...plan.cases()], expected);
assert.deepEqual([...plan.cases()], expected);

const renamed = structuredClone(optional);
for (const domain of renamed.check.domains) domain.name = 'carrier' + domain.span[0];
renamed.family.equations.reverse();
const reversed = [...planCases(renamed).cases()];
assert.deepEqual(reversed, [...expected.slice(21), ...expected.slice(18, 21), ...expected.slice(0, 18)]);

// The planning projection of BoolAndMonoid from docs/LAW_SYSTEM.md. Its
// three equations share a carrier, including all three associativity binders.
const monoid = {
    schema: optional.schema,
    check: {budget: 'standard', domains: [{span: [90, 96], type: 'Bool', origin: 'all'}]},
    family: {
        name: 'Monoid',
        equations: [[11], [21], [31, 32, 33]].map((ids, i) => ({
            span: [10 * (i + 1), 10 * (i + 1) + 1],
            parameters: ids.map(id => ({span: [id, id + 1], domain: 90, type: 'Bool'})),
        })),
    },
};
const and = planCases(monoid);
assert.deepEqual(and.equations.map(e => e.count), [2, 2, 8]);
assert.equal(and.total, 12);
assert.deepEqual([...and.cases()].slice(4).map(c => c.bindings.map(b => b.value)),
    bool.flatMap(a => bool.flatMap(b => bool.map(c => [a, b, c]))));

// The input carrier determines table width, independently of the codomain.
const flipped = structuredClone(optional);
Object.assign(flipped.check.domains[2], {input: 2089, output: 2059, type: '(Bool?)->Bool'});
for (const equation of flipped.family.equations)
    for (const p of equation.parameters)
        if (p.domain === 2120) p.type = '(Bool?)->Bool';
assert.deepEqual([...planCases(flipped).cases()].slice(0, 8).map(c => c.bindings[1].value),
    bool.flatMap(a => bool.flatMap(b => bool.map(c => [a, b, c]))));

function rejects(change, code = 'invalid-domain') {
    const hir = structuredClone(optional);
    change(hir.check.domains, hir.family.equations[0].parameters);
    assert.throws(() => planCases(hir), {code});
}
rejects(d => { d.pop(); });
rejects(d => { d[1].type = 'Int'; });
rejects((d, p) => { delete p[0].span; }, 'invalid-declaration');
rejects(d => { d[2].input = 9999; });
rejects(d => { d[2].output = d[2].span[0]; });
rejects(d => { d[2].input = d[1].span[0]; });
rejects(d => { d[1].span = d[0].span; });
rejects(d => { d[1].origin = 'sample'; d[1].complete = true; });
rejects((d, p) => { p[0].domain = d[1].span[0]; });
rejects((d, p) => {
    for (let i = 0; i < 30; ++i) p.push({...p[1], span: [3000 + i, 3001 + i]});
}, 'case-budget');
assert.throws(() => countCases([[0]]), {code: 'invalid-domain'});
assert.deepEqual(countCases([[100, 1000]]), {counts: [100000], total: 100000});
assert.deepEqual(countCases([[99999], []]), {counts: [99999, 1], total: 100000});
assert.throws(() => countCases([[100001]]), {code: 'case-budget'});
assert.throws(() => countCases([[100, 1000], []]), {code: 'case-budget'});
assert.throws(() => countCases([[2, Number.MAX_SAFE_INTEGER]]), {code: 'case-budget'});

const controller = new AbortController();
const options = {signal: controller.signal};
const iterator = planCases(optional, options).cases();
assert.deepEqual(iterator.next().value, expected[0]);
controller.abort();
assert.throws(() => iterator.next(), {code: 'cancelled'});
assert.throws(() => planCases(optional, options), {code: 'cancelled'});
console.log('PASS: ordered law plans (264 Optional, 12 Monoid), invalid domains, budget and cancellation');
