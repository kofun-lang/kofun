import {cases} from './cases.mjs';
import {check} from './runner.mjs';

check('Int arguments', cases(), [
  'lambda-hidden-decimal', 'parameter-pair-alias',
  'reverse-first-decimal-group', 'pipe-reverse-float-alias', 'subject-decimal-conversion',
  'positional-literal', 'reverse-second-group-result', 'subject-alias', 'lexical-pipe-argument', 'pipe-reverse-annotated',
]);
