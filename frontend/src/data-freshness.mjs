export const staleAfterMs = 15000;
export function dataIsStale(lastUpdatedAt, failed = false, now = Date.now()) {
  return failed || !lastUpdatedAt || now - lastUpdatedAt >= staleAfterMs;
}
