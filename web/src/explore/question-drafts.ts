// Owned by one signed-in Workspace. Only card IDs and unsent composer strings
// cross a page unmount. Model configuration and retry keys stay in Explore.
export type QuestionDrafts = Map<string, string>;

export function editQuestion(
  drafts: QuestionDrafts,
  id: string,
  text: string,
  customModel: boolean,
  attempted?: string,
) {
  if (!customModel && text.trim() && text !== attempted) drafts.set(id, text);
  else drafts.delete(id);
}

// Call only with a confirmed snapshot, never with the loading or offline placeholder.
export function pruneQuestions(drafts: QuestionDrafts, available: ReadonlySet<string>) {
  for (const id of drafts.keys()) {
    if (!available.has(id)) drafts.delete(id);
  }
}
