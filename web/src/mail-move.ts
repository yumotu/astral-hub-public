type Folder = { name: string; path: string };
type Selection = { mailbox: string; destination: string; uids: readonly number[] };

// A folder's leaf name is not an identity. Always show its path when nested.
export function folderLabel({ name, path }: Folder) {
  return name && name !== path ? name + ' · ' + path : path;
}

export function moveOptions(folders: readonly Folder[], source: string) {
  return folders
    .filter(({ path }) => path && path !== source)
    .map(({ name, path }) => ({
      value: path,
      title: name || path,
      label: folderLabel({ name, path }),
      detail: name && name !== path ? path : undefined,
    }));
}

export function matchesMovePreview(
  selection: Selection,
  preview: {
    action: string;
    state: string;
    id: string;
    mailbox: string | null;
    destination: string | null;
    messages: readonly { uid: number }[];
  },
) {
  if (
    !preview?.id ||
    preview.state !== 'prepared' ||
    preview.action !== 'move' ||
    preview.mailbox !== selection.mailbox ||
    preview.destination !== selection.destination ||
    !Array.isArray(preview.messages) ||
    !selection.uids.length ||
    preview.messages.length !== selection.uids.length
  )
    return false;
  const remaining = new Set(selection.uids);
  return preview.messages.every((message) => remaining.delete(message?.uid)) && !remaining.size;
}
