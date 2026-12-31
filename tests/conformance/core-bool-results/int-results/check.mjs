import {cases} from './cases.mjs';
import {check} from '../../call-arguments/int-slots/runner.mjs';

check('Int expression results', cases(), [
  'branch', 'arm', 'lambda', 'argument-call', 'if-in-match', 'assign-literal',
]);
