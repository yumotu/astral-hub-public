import { runSuite } from './lib/suite-cli.mjs';
import { scenarios as reading } from './scenarios/explore-reading.mjs';
import { scenarios as links } from './scenarios/explore-links.mjs';
import { scenarios as drafts } from './scenarios/explore-drafts.mjs';
import { scenarios as memoryLink } from './scenarios/explore-memory-link.mjs';

await runSuite(import.meta.url, { ...reading, ...links, ...drafts, ...memoryLink });
