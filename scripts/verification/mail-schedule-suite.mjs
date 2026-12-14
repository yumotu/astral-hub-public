import { runSuite } from './lib/suite-cli.mjs';
import { scenarios as scheduleAgenda } from './scenarios/schedule-agenda.mjs';
import { scenarios as scheduleCycles } from './scenarios/schedule-cycles.mjs';
import { scenarios as mailDrafts } from './scenarios/mail-drafts.mjs';

await runSuite(import.meta.url, { ...mailDrafts, ...scheduleAgenda, ...scheduleCycles });
