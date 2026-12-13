export type Choice = {
  value: string;
  label: string;
  disabled?: boolean;
  title?: string;
  detail?: string;
};
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().trim();

export function matchingChoices(options: readonly Choice[], query: string) {
  const terms = normalize(query).split(/\s+/u);
  return options.filter(({ label }) => {
    const text = normalize(label);
    return terms.every((term) => text.includes(term));
  });
}

type Viewport = { width: number; height: number; left: number; top: number };
type Anchor = { top: number; bottom: number; right: number };

// Use the visual viewport, which can shrink or move while a keyboard is open.
export function pickerBounds(view: Viewport, anchor: Anchor, touch: boolean) {
  const sheet = view.width <= 768 || touch;
  const above = anchor.top - view.top - 16;
  const below = view.top + view.height - anchor.bottom - 16;
  const side = sheet
    ? 'sheet'
    : Math.max(above, below) < 190
      ? 'center'
      : below < 300 && above > below
        ? 'above'
        : 'below';
  const width = sheet ? view.width : Math.min(view.width - 24, 380);
  const left = sheet
    ? view.left
    : Math.max(view.left + 12, Math.min(anchor.right - width, view.left + view.width - width - 12));
  const height = Math.min(
    view.height - 12,
    sheet
      ? Math.max(228, view.height * 0.78)
      : Math.min(440, side === 'above' ? above : side === 'below' ? below : view.height - 24),
  );
  const top =
    side === 'above'
      ? anchor.top - 6 - height
      : side === 'below'
        ? anchor.bottom + 6
        : view.top + (view.height - height) * (sheet ? 1 : 0.5);
  return { side, top, left, width, height };
}
