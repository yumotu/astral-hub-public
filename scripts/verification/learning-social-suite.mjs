import { runSuite } from './lib/suite-cli.mjs';
import { scenarios as learningLessons } from './scenarios/learning-lessons.mjs';
import { scenarios as learningWrongAnswers } from './scenarios/learning-wrong-answers.mjs';

await runSuite(import.meta.url, { ...learningLessons, ...learningWrongAnswers });
