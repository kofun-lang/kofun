import {cases} from './cases.mjs';
import {check} from './runner.mjs';

check('Int arguments', cases(), [
  'positional-literal', 'reverse-second-group-result', 'subject-alias', 'lexical-pipe-argument', 'pipe-reverse-annotated',
]);
