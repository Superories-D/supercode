/** Serializes writes from the shell, navigator and overview surfaces in this
 * renderer. A queued action creates its CAS request only after reading current
 * state; already persisted requests are never altered or replayed here. */
export function createWindowsWorkviewQueue() {
  let tail: Promise<void> = Promise.resolve();
  const acknowledged = new Set<string>();
  return {
    run<T>(action: () => Promise<T>): Promise<T> {
      const result = tail.then(action);
      tail = result.then(() => undefined, () => undefined);
      return result;
    },
    idle: () => tail,
    acknowledge(requestId: string) {
      acknowledged.add(requestId);
      if (acknowledged.size > 1024) acknowledged.delete(acknowledged.values().next().value!);
    },
    wasAcknowledged: (requestId: string) => acknowledged.has(requestId),
  };
}
export const windowsWorkviewQueue = createWindowsWorkviewQueue();

/** Explicit recovery may abandon only the exact bytes captured when the user
 * requested it. A delayed read cannot remove a newer surface's pending write. */
export function clearCapturedWorkviewRequest(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">, key: string, captured: string | null, retainedKey?: string): "cleared" | "absent" | "changed" {
  const current = storage.getItem(key);
  if (current === null) return "absent";
  if (captured === null || current !== captured) return "changed";
  if (retainedKey) {
    storage.setItem(retainedKey, captured);
    if (storage.getItem(retainedKey) !== captured) throw Error("个人视图的原请求未能可靠保存，请稍后重试。");
  }
  if (storage.getItem(key) !== captured) return "changed";
  storage.removeItem(key);
  if (storage.getItem(key) !== null) throw Error("个人视图的原请求未能可靠保存，请稍后重试。");
  return "cleared";
}
