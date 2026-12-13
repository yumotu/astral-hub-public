// Keep the first visible message at its viewport offset when a page is prepended.
// A height delta also counts unrelated changes below it (such as a streaming reply).
export type ChatPosition = { id: string; offset: number };

export function readChatPosition(container: HTMLElement): ChatPosition | null {
  const view = container.getBoundingClientRect();
  for (const row of container.querySelectorAll<HTMLElement>(
    '.pi-message-content > [data-message-id]',
  )) {
    const rect = row.getBoundingClientRect();
    if (rect.height && rect.bottom > view.top && rect.top < view.bottom)
      return { id: row.dataset.messageId!, offset: rect.top - view.top };
  }
  return null;
}

export function restoreChatPosition(container: HTMLElement, position: ChatPosition) {
  const row = container.querySelector<HTMLElement>(
    `.pi-message-content > [data-message-id="${CSS.escape(position.id)}"]`,
  );
  if (!row) return;
  const offset = row.getBoundingClientRect().top - container.getBoundingClientRect().top;
  container.scrollTop += offset - position.offset;
}
