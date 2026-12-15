export const alarm = "chatbrowser-daily";
export const retryAlarm = "chatbrowser-retry";
// Shanghai 09:00 is 01:00 UTC. An overdue wake-up needs only the latest run.
const DAY = 86400000;
const RETRY_DELAYS = [5 * 60000, 30 * 60000];
const transient = new Set(["timeout", "network_error", "browser_error", "invalid_data", "host_error"]);
export function windowStart(now) {
  return Math.floor((now - 3600000) / DAY) * DAY + 3600000;
}
export function nextRun(now) {
  return windowStart(now) + DAY;
}
export function retryTime(last, now) {
  if (!transient.has(last?.status) || last.retries >= RETRY_DELAYS.length) return null;
  const attempt = Date.parse(last.attempted_at);
  if (!(attempt >= windowStart(now))) return null;
  // Before this extension version, failed records only had an attempt date.
  if (last.retries && !last.retry_at) return null;
  const when = last.retry_at ?? attempt + RETRY_DELAYS[0];
  return when < nextRun(now) ? when : null;
}
export function due(last, now) {
  if (!last || last.status === "running" || !(Date.parse(last.attempted_at) >= windowStart(now))) return true;
  const when = retryTime(last, now);
  return when !== null && when <= now;
}

// Persist the retry budget, even across manual attempts and worker restarts.
// Missed retries coalesce on wake. At 09:00 the daily alarm supersedes them.
export function withRetry(last, result, manual, now) {
  const sameDay = Date.parse(last?.attempted_at) >= windowStart(now);
  const retry = sameDay && !manual && transient.has(last.status);
  const first = retry ? last.first_failure_at ?? Date.parse(last.attempted_at) : now;
  let retries = sameDay ? last.retries ?? 0 : 0;
  if (retry) retries = now >= first + RETRY_DELAYS[1] ? 2 : retries + 1;
  const state = retries ? {...result, retries} : result;
  if (!transient.has(result.status) || retries >= RETRY_DELAYS.length) return state;
  const when = first + RETRY_DELAYS[retries];
  if (when >= nextRun(now)) return state;
  return {...state, first_failure_at: first, retry_at: when};
}

const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function timestamp(value) {
  const instant = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(instant) ? clock.format(instant) : "暂无记录";
}
