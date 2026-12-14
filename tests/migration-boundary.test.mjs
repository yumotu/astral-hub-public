import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LATEST_SCHEMA_VERSION } from '../server/migrations/index.mjs';

const root = fileURLToPath(new URL('../server/', import.meta.url));

// The declarations already present in v0.12.1 outside the four migrated modules.
// Only remove entries as ownership moves into numbered migrations. The old-database
// tests compare actual SQLite definitions too, including dynamic column lists.
const legacy = {
  'agent-bindings.mjs': 'agent_conversation_bindings',
  'app-functions.mjs': 'app_function_calls',
  'approval-policy.mjs': 'host_access_decisions host_access_grants host_access_policies',
  'domestic-investment.mjs': '+investment_holdings investment_holdings investment_recommendations investment_schedules investment_transactions',
  'dsh-app-tools.mjs': '+dsh_app_tasks dsh_app_tasks',
  'dsh-conversations.mjs': '+dsh_conversations assistant_dsh_inputs assistant_dsh_tool_preferences dsh_actions dsh_conversations',
  'dsh-files.mjs': 'dsh_task_files',
  'dsh-remote.mjs': 'dsh_remote_connections',
  'files.mjs': 'pi_files',
  'focus-radar.mjs': 'focus_radar_items focus_radar_rules',
  'goals.mjs': 'goals',
  'investment-research.mjs': '+investment_research_jobs investment_research_findings investment_research_jobs investment_research_preferences',
  'learning.mjs': 'learning_attempts learning_lessons learning_question_revisions learning_settings learning_wrong',
  'mail-actions.mjs': 'mail_actions',
  'mail-agent.mjs': 'mail_agent_proposals',
  'mail.mjs': '+mail_accounts mail_accounts mail_assistant mail_assistant_runs mail_cache mail_cache_preferences mail_cache_validity mail_compositions mail_drafts mail_notice_cursors mail_send_confirmations',
  'memories.mjs': 'account_memories memory_settings',
  'notifications.mjs': 'app_notifications notification_devices notification_outbox notification_policy',
  'personal-agenda.mjs': 'superagent_agenda_calendar superagent_agenda_items',
  'personal-briefings.mjs': 'personal_briefing_runs personal_briefing_schedules',
  'personal-schedules.mjs': 'personal_schedule_requests personal_schedule_runs personal_schedules',
  'pi-branches.mjs': 'pi_branch_drafts pi_branches',
  'pi-conversations.mjs': '+pi_conversations +pi_conversations pi_conversations pi_preferences',
  'pi-session-context.mjs': 'pi_session_context',
  'pi-tasks.mjs': 'pi_closed_conversations pi_task_events pi_tasks',
  'plugin-packages.mjs': 'plugin_packages',
  'plugin-runner.mjs': 'plugin_storage',
  'project-labels.mjs': 'project_display_names',
  'project-management.mjs': 'assistant_computer_management assistant_project_management',
  'project-progress.mjs': 'assistant_progress_captures assistant_progress_projects',
  'relay-artifacts.mjs': 'relay_job_files',
  'relay-computer.mjs': '+relay_conversations +relay_jobs relay_closed_conversations relay_conversations',
  'relay-terminals.mjs': 'relay_terminals',
  'relay-workspace.mjs': '+relay_projects relay_operations relay_projects',
  'relay.mjs': '+relay_devices relay_devices relay_jobs relay_pairings',
  'sandbox-network.mjs': 'sandbox_network sandbox_network_requests',
  'superagent-computer.mjs': '+${table} superagent_computer_decisions superagent_computer_grants superagent_computer_tasks',
  'superagent-dph.mjs': 'superagent_dph_tasks',
  'superagent-pi.mjs': 'superagent_pi_tasks',
  'superagent.mjs': 'superagent_task_events superagent_tasks',
  'terminals.mjs': 'host_access_requests terminal_audit',
  'unified-conversations.mjs': 'assistant_conversations assistant_preferences assistant_segments assistant_switches',
  'usage.mjs': 'ai_price_cards ai_usage ai_usage_settings',
  'yushe.mjs': 'yushe_connections',
};

function declarations(source) {
  // Keep one entry per statement so a second ALTER on an existing table is caught.
  const sql = /\b(CREATE\s+(?:(?:TEMP(?:ORARY)?|VIRTUAL)\s+)?TABLE|ALTER\s+TABLE)\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w.${}]+|[`"'][^\s]+?[`"'])/gi;
  return Array.from(source.matchAll(sql), ([, op, name]) =>
    (op.toLowerCase().startsWith('alter') ? '+' : '') + name,
  ).sort().join(' ');
}

test('new server tables and column changes belong in numbered migrations', () => {
  const actual = {};
  for (const file of readdirSync(root, { recursive: true })) {
    const path = file.replaceAll('\\', '/');
    if (!/\.[cm]?[jt]s$/.test(path) || /^migrations\/\d{3}_[\w-]+\.mjs$/.test(path)) continue;
    const names = declarations(readFileSync(join(root, file), 'utf8'));
    if (names) actual[path] = names;
  }
  assert.deepEqual(actual, legacy, 'Place new CREATE TABLE and ALTER TABLE statements in server/migrations/00X_*.mjs');
});

test('numbered migration files cover each registered schema version exactly once', () => {
  const steps = readdirSync(join(root, 'migrations'))
    .filter((name) => /^\d{3}_[\w-]+\.mjs$/.test(name))
    .sort()
    .map((name) => Number(name.slice(0, 3)));
  assert.deepEqual(steps, Array.from({ length: LATEST_SCHEMA_VERSION }, (_, i) => i + 1));
});
