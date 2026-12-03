import config from '../../config.js';
import { listCompletedVisits } from '../../data/historyStore.js';
import { getCompletedVisitTiming } from '../../utils/visitTiming.js';

const MIN_SAMPLES = 3;
const HOURS_PER_PERIOD = 4;
const campusClock = new Intl.DateTimeFormat('en-US', {
  timeZone: config.queueTimeZone, weekday: 'short', hour: '2-digit', hourCycle: 'h23',
});

function newTotals() {
  return { count: 0, wait: 0, duration: 0, queuedCount: 0, waitPerPerson: 0 };
}

function addSample(totals, visit, peopleAhead) {
  totals.count += 1;
  totals.wait += visit.waitMinutes;
  totals.duration += visit.serviceMinutes;
  if (peopleAhead > 0) {
    totals.queuedCount += 1;
    totals.waitPerPerson += visit.waitMinutes / peopleAhead;
  }
}

function timeBucket(timestamp) {
  const parts = campusClock.formatToParts(timestamp);
  return {
    weekday: parts.find(part => part.type === 'weekday').value,
    period: Math.floor(Number(parts.find(part => part.type === 'hour').value) / HOURS_PER_PERIOD),
  };
}

function roundedAverage(total, count) {
  return count ? Math.round(total / count * 100) / 100 : null;
}

export function getWaitTimePrediction(service, now = new Date()) {
  const current = timeBucket(now);
  const byDayAndTime = newTotals();
  const byTime = newTotals();
  const byDay = newTotals();
  const all = newTotals();

  for (const row of listCompletedVisits(service.id)) {
    const visit = getCompletedVisitTiming(row);
    if (!visit || visit.served > now.getTime()) continue;
    const { weekday, period } = timeBucket(visit.joined);
    const peopleAhead = row.position - 1;
    addSample(all, visit, peopleAhead);
    if (period === current.period) addSample(byTime, visit, peopleAhead);
    if (weekday === current.weekday) addSample(byDay, visit, peopleAhead);
    if (period === current.period && weekday === current.weekday) addSample(byDayAndTime, visit, peopleAhead);
  }

  const tiers = [
    ['day-and-time', byDayAndTime],
    ['time-of-day', byTime],
    ['day-of-week', byDay],
    ['service-history', all],
  ];
  const [source, selected] = tiers.find(([, totals]) => totals.count >= MIN_SAMPLES) ?? ['expected-duration', newTotals()];
  let minutesPerPerson = service.expectedDuration;
  if (selected.count) {
    minutesPerPerson = selected.duration / selected.count;
    // Waiting samples capture delays between visits that service durations alone miss.
    if (selected.queuedCount >= MIN_SAMPLES) {
      minutesPerPerson = (minutesPerPerson + selected.waitPerPerson / selected.queuedCount) / 2;
    }
  }

  return {
    source,
    sampleCount: selected.count,
    historicalSampleCount: all.count,
    averageHistoricalWaitMinutes: roundedAverage(all.wait, all.count),
    averageHistoricalServiceMinutes: roundedAverage(all.duration, all.count),
    estimate: peopleAhead => Math.round(peopleAhead * minutesPerPerson),
  };
}
