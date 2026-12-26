// Compiler-internal observation over the two checked projections of one source.
// Never load cached bodies by file_id: that ID identifies a path, not its bytes.
import {isDeepStrictEqual} from 'node:util';
import {planCases} from './case-plan.mjs';

const standardSteps = 10_000_000;

function refuse(code, message) {
    throw Object.assign(new Error(message), {code});
}

function requireInput(ok, message) {
    if (!ok) refuse('invalid-input', message);
}

function index(records) {
    const result = new Map();
    for (const record of records) {
        const id = record.span[0];
        requireInput(Number.isSafeInteger(id) && id >= 0 && !result.has(id), 'Invalid declaration ID');
        result.set(id, record);
    }
    return result;
}

// Resolve every operand before the search. A short-circuited conjunction or
// an early counterexample must not hide an unbound name in a later operand.
function bindOperations(hir, checked, step) {
    const {functions, family, implementation} = hir;
    const definitions = index(functions);
    const signatures = index(family.operations);
    const bodies = index(checked.bodies);
    const bindings = index(implementation.bindings);
    requireInput(checked.file_id === hir.file_id && checked.implementation === implementation.span[0] &&
        implementation.family === family.span[0] && hir.check.instance === checked.implementation &&
        signatures.size === bodies.size && bindings.size === bodies.size, 'Mismatched law inputs');

    const operations = new Map();
    for (const [id, binding] of bindings) {
        const body = bodies.get(id);
        const fn = definitions.get(binding.function);
        const op = signatures.get(binding.operation);
        requireInput(body && fn && op && !operations.has(binding.operation) &&
            body.operation === binding.operation && body.function === binding.function &&
            body.name === binding.name && binding.name === op.name &&
            isDeepStrictEqual(body.parameters, fn.parameters) &&
            isDeepStrictEqual(body.effects, []), 'Missing or mismatched checked body');
        const parameters = [...index(fn.parameters).keys()];
        const type = '(' + fn.parameters.map(p => p.type).join(',') + ')->Bool';
        requireInput(parameters.length <= 2 && fn.parameters.every(p => p.type === 'Bool') &&
            fn.type === type && op.type === type && body.type === type, 'Expected a Boolean operation');

        function operand(expr) {
            requireInput(expr.type === 'Bool', 'Expected a Boolean operand');
            if (expr.kind === 'literal' && typeof expr.value === 'boolean') return () => expr.value;
            const slot = parameters.indexOf(expr.target);
            requireInput(expr.kind === 'ref' && slot !== -1, 'Unbound body operand');
            return slot === 0 ? (a => a) : ((a, b) => b);
        }
        const result = body.return;
        const conjunction = result.kind === 'and';
        const operands = conjunction ? result.operands : [result];
        requireInput(result.type === 'Bool' && (!conjunction || operands.length >= 2), 'Invalid return');
        const reads = operands.map(operand);
        operations.set(binding.operation, {
            type, arity: parameters.length,
            run(a, b) {
                if (conjunction) step();
                for (const read of reads) {
                    step();
                    if (!read(a, b)) return false;
                }
                return true;
            },
        });
    }
    return operations;
}

function bindEquation(equation, operations, step) {
    const ids = [...index(equation.parameters).keys()];
    requireInput(equation.kind === 'equal' && equation.type === 'Bool' &&
        equation.parameters.every(p => p.type === 'Bool'), 'Expected Boolean equality');
    function bind(expr, depth = 0) {
        requireInput(depth <= 32 && expr.type === 'Bool', 'Expected a bounded Boolean term');
        if (expr.kind === 'ref') {
            const slot = ids.indexOf(expr.target);
            requireInput(slot !== -1, 'Unbound equation operand');
            return values => { step(); return values[slot]; };
        }
        const op = operations.get(expr.callee?.target);
        requireInput(expr.kind === 'call' && expr.callee.kind === 'ref' && op &&
            expr.callee.type === op.type && expr.arguments.length === op.arity, 'Invalid operation call');
        const [first, second] = expr.arguments.map(arg => bind(arg, depth + 1));
        return values => {
            step();
            return op.run(first?.(values), second?.(values));
        };
    }
    const lhs = bind(equation.left);
    const rhs = bind(equation.right);
    return values => {
        const left = lhs(values);
        const right = rhs(values);
        step();
        requireInput(typeof left === 'boolean' && typeof right === 'boolean', 'Expected two Bool values');
        return {left, right};
    };
}

// stepLimit is a testable reduction of standard-v1, including shrink probes.
// As in planCases, cancellation and exhaustion throw rather than return a
// partial traversal. A complete traversal here grants no assurance.
export function evaluateBool(hir, checked, {signal, stepLimit = standardSteps} = {}) {
    const plan = planCases(hir, {signal});
    requireInput(Number.isSafeInteger(stepLimit) && stepLimit >= 0 && stepLimit <= standardSteps,
        'Invalid standard-v1 step limit');
    requireInput(hir.check.equality.kind === 'structural' && hir.check.equality.type === 'Bool',
        'Expected structural Boolean equality');
    let steps = 0;
    function step() {
        if (signal?.aborted) refuse('cancelled', 'Boolean evaluation cancelled');
        if (steps === stepLimit) refuse('step-budget', 'Boolean evaluation exhausted its steps');
        ++steps;
    }
    const operations = bindOperations(hir, checked, step);
    const equations = index(hir.family.equations);
    const evaluators = new Map();
    for (const [id, equation] of equations)
        evaluators.set(id, bindEquation(equation, operations, step));

    let count = 0;
    for (const {equation, bindings} of plan.cases()) {
        const evaluate = evaluators.get(equation);
        const values = bindings.map(b => b.value);
        const {left, right} = evaluate(values);
        ++count;
        if (left === right) continue;

        const declaration = equations.get(equation);
        const assignment = xs => xs.map((value, i) => ({name: declaration.parameters[i].name, value}));
        // Each true -> false neighbour precedes the witness in the complete
        // Boolean product. Re-evaluate it under the same budget to check the
        // fixed point. A second failure would contradict first-failure order.
        const shrink = [];
        for (const [i, value] of values.entries()) {
            if (!value) continue;
            const smaller = values.with(i, false);
            const probe = evaluate(smaller);
            requireInput(probe.left === probe.right, 'Inconsistent Boolean search order');
            shrink.push({bindings: assignment(smaller), ...probe});
        }
        return {
            outcome: 'counterexample', planned: plan.total, checked: count, steps,
            implementation: hir.implementation.name, equation: hir.family.name + '.' + declaration.name,
            bindings: assignment(values), left, right, shrink,
        };
    }
    requireInput(count === plan.total, 'Incomplete case traversal');
    return {outcome: 'complete', planned: plan.total, checked: count, steps};
}
