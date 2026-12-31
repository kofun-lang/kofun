import {cases} from './cases.mjs';
import {check} from '../../call-arguments/int-slots/runner.mjs';

check('Declared builtin names', cases(), [
  'print-discard-forward', 'print-statement-arity', 'print-statement-argument',
  'print-indirect-io', 'text_slice-local',
]);
