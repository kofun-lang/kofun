// Shared executable examples. Each entry gives the source and its complete
// expected output. Refusals additionally pin the diagnostic and byte offset.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const main = (body) => `fn main() -> Int {
${body}
    return 0
}
`
const scoped = (body) => main(`    par |s| {
${body}
    }`)
const functions = `fn bump(edit value: Int) { value = value + 1 }
fn consume(take value: Int) -> Int { return value + 1 }
fn read_it(read value: Int) -> Int { return value }
`
export const cases = [
    ['bare-spawn', scoped(`        s.spawn(fn() { print(42)
            return 1 })`), '42\n'],
    ['modes', functions + main(`    let mut item: Int = 40
    par |s| {
        let first = s.spawn(fn() { bump(edit item) })
        first.join()
        let owner = s.spawn(fn() => consume(take item))
        let result = owner.join()
        let reader = s.spawn(fn() => read_it(read result))
        print(reader.join())
    }`), '42\n'],
    ['sequential-scopes', main(`    let mut item: Int = 40
    par |s| {
        let task = s.spawn(fn() { item = item + 1 })
    }
    par |s| {
        let task = s.spawn(fn() => item + 1)
        print(task.join())
    }`), '42\n'],
    ['two-spawns-two-joins', main(`    let split = 500
    par |s| {
        let first = s.spawn(fn() => 501 * split - 125250)
        let second = s.spawn(fn() => 750 * split + 250)
        print(first.join())
        print(second.join())
    }`), '125250\n375250\n'],
    ['result-join', scoped(`        let left = s.spawn(fn() => 6 * 5)
        let right = s.spawn(fn() { return 15 - 3 })
        print(left.join() + right.join())`), '42\n'],
    ['scope-exit-unused', main(`    let mut value: Int = 1
    par |s| {
        let unused = s.spawn(fn() { value = value + 41
            return 99 })
    }
    print(value)`), '42\n'],
    ['capture-released', main(`    let mut value: Int = 15
    par |s| {
        let first = s.spawn(fn() => value)
        let saved = first.join()
        value = 27
        let second = s.spawn(fn() => value)
        print(saved + second.join())
    }`), '42\n'],
    ['panic-drain', scoped(`        let first = s.spawn(fn() => panic("first failed"))
        let sibling = s.spawn(fn() { print(42)
            return 0 })`), '42\n', 'panic: first failed\n'],
    ['panic-explicit-join', scoped(`        let first = s.spawn(fn() => panic("first failed"))
        let sibling = s.spawn(fn() { print(42)
            return 0 })
        print(1 + first.join())
        print(999)
        let skipped = s.spawn(fn() => panic("never spawned"))`), '42\n', 'panic: first failed\n'],
    ['cancellation-drain', scoped(`        s.cancel()
        let observed = s.spawn(fn() { print(cancelled())
            return 0 })`), '1\n', 'cancelled\n'],
    ['cancel-return-normally', scoped(`        let finished = s.spawn(fn() { print(42)
            return 0 })
        s.cancel()`), '42\n', 'cancelled\n'],
    ['panic-over-cancellation', scoped(`        s.cancel()
        let failed = s.spawn(fn() => panic("panicked failed"))`), '', 'panic: panicked failed\n'],
    ['panic-precedence', scoped(`        let first = s.spawn(fn() => panic("earlier failed"))
        let sibling = s.spawn(fn() { print(42)
            return 1 })
        let last = s.spawn(fn() => panic("later failed"))
        last.join()
        print(999)`), '42\n', 'panic: earlier failed\nrelated panic: later failed\n'],
    ['overflow', scoped(`        let a = s.spawn(fn() => 1 + (9223372036854775807 * 2))
        let b = s.spawn(fn() { print(42)
            return 0 })
        print(a.join())`), '42\n', 'panic: integer overflow\n'],
    ['parent-overflow', scoped(`        let a = s.spawn(fn() { print(42)
            return 0 })
        print(9223372036854775807 + 1)
        print(999)`), '42\n', 'panic: integer overflow\n'],
]
const spawns = (count) => Array.from({ length: count },
    (_, i) => `        let h${i} = s.spawn(fn() => ${i} + 1)`).join('\n')
cases.push(['stack-reuse', scoped(`${spawns(64)}
        print(h63.join() + h0.join() + h32.join())`), '98\n'])

// Two parent accesses per assignment. Worker captures do not consume this
// budget, and a second scope starts a fresh budget.
const parentActions = count => main(`    let mut v = 0
    par |s| {
        s.spawn(fn() => 1)
${'        v = v + 1\n'.repeat(count)}    }
    par |t| {
        t.spawn(fn() => 2)
        print(v)
    }`)
cases.push(['parent-action-bound', parentActions(128), '128\n'])

export const rejected = [
    ['parent-action-overflow', parentActions(129), 'E2S188', 'a par has more than 256 parent actions', 41],
    ['unit-join-value', scoped(`        let no_result = s.spawn(fn() { })
        print(no_result.join())`), 'E2S154', 'a task without a result can only be joined as a statement', 105],
    ['capture-conflict', main(`    let mut value: Int = 1
    par |s| {
        let first = s.spawn(fn() { value = 2
            return value })
        let second = s.spawn(fn() => value)
    }`), 'E2S183', 'task second read conflicts with task first edit on value', 175],
    ['parent-conflict', main(`    let mut value: Int = 1
    par |s| {
        let first = s.spawn(fn() => value)
        value = 2
    }`), 'E2S185', 'parent edit conflicts with task first read on value', 125],
    ['after-take', functions + main(`    let item = 41
    par |s| {
        let first = s.spawn(fn() => consume(take item))
        first.join()
    }
    print(item)`), 'E2S186', 'use of a transferred place', 303],
    ['escape', scoped(`        let task = s.spawn(fn() => 1)
        return task`), 'E2S187', 'return cannot escape a parallel scope', 86],
    ['alias', scoped(`        let task = s.spawn(fn() => 1)
        let other = task`), 'E2S187', 'task handle may not escape', 100],
    ['capture-handle', scoped(`        let task = s.spawn(fn() => 1)
        let other = s.spawn(fn() => task.join())`), 'E2S187', 'task handle outside its owning scope', 112],
    ['escape-scope', scoped(`        let token = s`), 'E2S187', 'a scope token may only create a local task handle', 59],
    ['use-after-scope', main(`    par |s| {
        let task = s.spawn(fn() => 1)
    }
    print(task.join())`), 'E2S187', 'task handle outside its owning scope', 92],
    ['double-join', scoped(`        let task = s.spawn(fn() => 1)
        task.join()
        task.join()`), 'E2S188', 'expected a live task handle for join', 108],
    ['over-capacity', scoped(spawns(65)), 'E2S188', 'scoped task limit is 64', 2732],
]

// #1875. Keep the same source as the ownership gate, including the immutable
// record binding and the implicit edit mode at each call site.
const corpus = JSON.parse(readFileSync(new URL('../ownership/cases.json', import.meta.url), 'utf8'))
const example = name => corpus.cases.find(test => test.name === name).source
const fields = example('distinct-fields')
const left = 'scope.spawn(fn() { bump(pair.left) })'
const right = 'scope.spawn(fn() { bump(pair.right) })'
function change(source, before, after) {
    const changed = source.replace(before, after)
    assert.notEqual(changed, source, 'missing ownership example fragment: ' + before)
    return changed
}
const observed = change(fields, ' return 0', ' print(pair.left)\n print(pair.right)\n return 0')
const single = change(observed, '  ' + right + '\n', '')
const joined = change(change(observed, left, 'let first = ' + left), right, right + '\n  first.join()')
// The right initializer releases pair.left. Evaluating in declaration order
// would turn the safe example into a conflict and accept the unsafe one.
const afterJoin = change(change(joined, 'bump(pair.left) }', 'bump(pair.left)\n   return 8 }'),
    'first.join()', 'let other: Pair = Pair(right: first.join(), left: pair.left)\n  print(other.left)\n  print(other.right)')
const beforeJoin = change(afterJoin, 'right: first.join(), left: pair.left', 'left: pair.left, right: first.join()')
const records = change(observed, 'Pair(left: 1, right: 2)',
    'Pair(right: 20, left: 4)\n let other: Pair = Pair(left: 11, right: 40)')
const separate = change(change(records, 'bump(pair.right)', 'bump(other.left)'),
    ' return 0', ' print(other.left)\n print(other.right)\n return 0')
cases.push(
    ['distinct-fields', observed, '2\n3\n'],
    ['one-field', single, '2\n2\n'],
    ['joined-field', joined, '2\n3\n'],
    ['read-after-field-join', change(joined, 'first.join()', 'first.join()\n  print(pair.left)'), '2\n2\n3\n'],
    ['field-initializer-after-join', afterJoin, '2\n8\n2\n3\n'],
    ['separate-records', separate, '5\n20\n12\n40\n'],
    ['mode-as-record-name', observed.replaceAll('pair', 'edit'), '2\n3\n'],
    // The handle is not in scope until after its initializer, or after the scope drains.
    ['helper-in-initializer', change(single, left, 'let bump = ' + left), '2\n2\n'],
    ['helper-after-drain', change(observed, ' par |', ' par |p| { let bump = p.spawn(fn() => 1) }\n par |'), '2\n3\n'],
)
rejected.push(
    ['same-field', change(fields, right, left), 'E2S183',
        'task #1 edit conflicts with task #0 edit on pair.left', 227],
    ['parent-whole-record', change(fields, right, 'let copy = pair'), 'E2S185',
        'parent read conflicts with task #0 edit on pair.left', 214],
    ['field-initializer-before-join', beforeJoin, 'E2S185',
        'parent read conflicts with task first edit on pair.left', 297],
    ['unknown-field', change(fields, 'pair.left', 'pair.missing'), 'E2S154',
        'unknown scoped record field', 192],
    ['duplicate-initializer', change(fields, 'left: 1', 'right: 1'), 'E2S154',
        'duplicate scoped record field', 137],
    ['shadow-by-value', change(fields, ' par |', ' let bump: Int = 0\n par |'), 'E2S154',
        'scoped binding is not callable', 201],
    ['shadow-by-handle', change(fields, 'par |scope| {', 'par |scope| {\n  let bump = scope.spawn(fn() => 0)'),
        'E2S187', 'task handle cannot be called', 218],
    ['shadow-by-scope', fields.replaceAll('scope', 'bump'), 'E2S187', 'scope token may not escape', 184],
    ['shadow-by-constructor', fields.replaceAll('bump', 'Pair'), 'E2S154',
        'scoped constructor conflicts with a function', 41],
    ['shadow-print', fields.replaceAll('bump', 'print'), 'E2S154',
        'scoped function shadows a built-in operation', 41],
    ['call-field', change(fields, 'bump(pair.left)', 'pair.left(2)'), 'E2S154',
        'scoped record field is not callable', 191],
    ['call-edit', change(fields, 'bump(pair.left)', 'bump(pair.left)(2)'), 'E2S154',
        'expected end of scoped field edit', 197],
    ['explicit-field-mode', change(fields, 'bump(pair.left)', 'bump(edit pair.left)'), 'E2S154',
        'scoped field arguments use the declared mode', 187],
    // Slice containment is independent of record-field execution.
    ['disjoint-slices', example('disjoint-slices'), 'E2S154', "expected 'Int' in scoped program", 17],
)
