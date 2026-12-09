// All delegated tasks are read-only in application capabilities. Plan writes
// remain on authenticated user routes/full conversations, never a subagent token.
export const personalAppTools = Object.freeze(['agenda.list', 'agenda_calendar.read', 'briefing.read', 'cycles.list']);
export const personalScheduledTools = personalAppTools;
