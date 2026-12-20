export function taskPage<T>(items: readonly T[], requestedPage: number, requestedSize = 50) {
  const size = [25, 50, 100].includes(requestedSize) ? requestedSize : 50;
  const total = items.length, pages = Math.max(1, Math.ceil(total / size));
  const index = Math.max(0, Math.min(pages - 1, Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 0));
  return { items: items.slice(index * size, (index + 1) * size), index, size, pages, total, from: total ? index * size + 1 : 0, to: Math.min(total, (index + 1) * size) };
}

/** Selection growth is all-or-nothing; never silently drops earlier choices. */
export function extendTaskSelection(selected: string[], incoming: string[], maximum = 100): { ids: string[]; exceeded: boolean } {
  const ids = [...new Set([...selected, ...incoming])];
  return ids.length > maximum ? { ids: selected, exceeded: true } : { ids, exceeded: false };
}
