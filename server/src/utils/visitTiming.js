const MS_PER_MINUTE = 60_000;

export function getCompletedVisitTiming(visit) {
  const joined = Date.parse(visit.joinedAt);
  const started = Date.parse(visit.serviceStartedAt);
  const served = Date.parse(visit.servedAt);
  if (![joined, started, served].every(Number.isFinite) || started < joined || served < started) return null;
  return {
    joined,
    served,
    waitMinutes: (started - joined) / MS_PER_MINUTE,
    serviceMinutes: (served - started) / MS_PER_MINUTE,
  };
}
