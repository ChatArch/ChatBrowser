// Shanghai 09:00 is 01:00 UTC. An overdue wake-up needs only the latest run.
const DAY = 86400000;
export function windowStart(now) {
  return Math.floor((now - 3600000) / DAY) * DAY + 3600000;
}
export function nextRun(now) {
  return windowStart(now) + DAY;
}
export function due(last, now) {
  return !last || ["running", "host_error"].includes(last.status) || !(Date.parse(last.attempted_at) >= windowStart(now));
}
