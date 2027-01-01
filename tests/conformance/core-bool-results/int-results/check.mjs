import {cases} from './cases.mjs';
import {check} from '../../call-arguments/int-slots/runner.mjs';

check('Int expression results', cases(), [
  'decimal-return', 'float-update', 'decimal-wildcard', 'float-inline', 'decimal-annotated',
  'assign-literal', 'branch', 'arm', 'lambda', 'argument-call', 'if-in-match', 'above-max', 'below-min',
]);
