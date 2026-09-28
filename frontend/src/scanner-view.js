const scoreValue = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);

// Presentation only: never reorder/mutate the API's actual watchlist.
export function scannerRows(data, order = 'universe') {
  const watched = new Set((data.watchlist || []).map(item => item.symbol));
  // Compatibility with a backend still running the previous API version.
  const analyzed = Array.isArray(data.analyzed) ? data.analyzed : data.watchlist || [];
  const scores = new Map(analyzed
    .filter(item => !Array.isArray(data.analyzed) || item.cycleId === data.cycleId)
    .map(item => [item.symbol, scoreValue(item.watchPriorityScore)]));
  const rows = (data.rows || []).map(row => ({
    ...row,
    watchScore: scores.get(row.symbol) ?? null,
    watchStatus: watched.has(row.symbol) ? 'ACTIVE_WATCH' : scores.has(row.symbol) ? 'ANALYZED' : row.eligible ? 'ELIGIBLE' : row.reason,
  }));
  if (order === 'universe') return rows;
  return rows.sort((left, right) => {
    if (left.watchScore === null) return right.watchScore === null ? 0 : 1;
    if (right.watchScore === null) return -1;
    return order === 'score-asc' ? left.watchScore - right.watchScore : right.watchScore - left.watchScore;
  });
}
