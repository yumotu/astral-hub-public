import { runSuite } from './lib/suite-cli.mjs';
import { scenarios as platformShell } from './scenarios/platform-shell.mjs';

await runSuite(import.meta.url, platformShell);
