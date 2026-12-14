import { runSuite } from './lib/suite-cli.mjs';
import { scenarios as paConversations } from './scenarios/pa-conversations.mjs';
import { scenarios as paMaterial } from './scenarios/pa-material.mjs';
import { scenarios as paPlanning } from './scenarios/pa-planning.mjs';
import { scenarios as paMemory } from './scenarios/pa-memory.mjs';

await runSuite(import.meta.url, { ...paConversations, ...paMaterial, ...paPlanning, ...paMemory });
