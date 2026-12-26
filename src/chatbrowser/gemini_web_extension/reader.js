// Injected by value in an isolated world. Read only the account control and
// labelled usage list. No account text, page text or links leave this function.
export async function readUsage(expected) {
  const pending = {status: "pending"};
  const invalid = {status: "invalid_data"};
  const href = location.href;
  const url = new URL(href);
  if (url.origin !== "https://gemini.google.com" || !/^\/(?:u\/\d+\/)?usage\/?$/.test(url.pathname)
      || typeof expected !== "string" || !/^[0-9a-f]{64}$/.test(expected)) return invalid;
  const body = document.body;
  if (!body || body.getAttribute("aria-busy") === "true") return pending;

  const visible = el => el.getClientRects().length > 0
    && !el.closest('[hidden], [aria-hidden="true"]')
    && (!el.checkVisibility || el.checkVisibility({visibilityProperty:true, opacityProperty:true}));
  const clean = text => text.normalize("NFKC").replace(/[\u200e\u200f]/g, "").replace(/\s+/g, " ").trim();
  const label = el => clean(el.getAttribute("aria-label") || el.getAttribute("title") || "");
  const accounts = () => [...body.querySelectorAll(
    ':is(a, button, [role="link"], [role="button"]):is([aria-label^="Google" i], [title^="Google" i]), ' +
    'a[href^="https://accounts.google.com/SignOutOptions"]'
  )].filter(visible).map(el => (el.getAttribute("aria-label") || el.getAttribute("title") || "").trim())
    .filter(text => /^Google\s*(?:账号|帐号|账户|Account)\s*[:：]/i.test(text));
  const before = accounts();
  if (!before.length) return {status:"auth_error"};
  if (before.length !== 1) return invalid;
  const email = before[0].match(/[（(]\s*([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\s*[）)](?:\s*[,，]?\s*Google One\s*(?:会员|member))?$/i);
  if (!email || before[0].split("@").length !== 2) return {status:"auth_error"};
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email[1].toLowerCase()));
  const identity = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  function unchanged() {
    const current = accounts();
    return location.href === href && document.body === body && current.length === 1 && current[0] === before[0];
  }
  if (!unchanged()) return pending;
  if (identity !== expected) return {status:"account_mismatch"};

  const periods = [...body.querySelectorAll('ul, ol, [role="list"]')].filter(el =>
    /^(?:用量周期|使用量周期|Usage (?:periods|cycles|windows))$/i.test(label(el)) && visible(el));
  if (!periods.length) return pending;
  if (periods.length !== 1) return invalid;
  const list = periods[0];
  if (list.getAttribute("aria-busy") === "true") return pending;

  // The signed-in page renders local wall times. Use the browser's own local
  // calendar (including midnight and year rollover) and emit explicit UTC.
  const now = Date.now();
  const today = new Date(now);
  function resetTime(text, weekly) {
    const markers = [...text.matchAll(/重置时间|\bresets?\b/gi)];
    if (!markers.length) return null;
    if (markers.length !== 1) return undefined;
    const value = text.slice(markers[0].index + markers[0][0].length).replace(/^\s*:?\s*(?:on\s+)?/i, "");
    const match = value.match(/^(?:(?:(\d{1,2})月\s*(\d{1,2})日|([a-z]{3,9})\s+(\d{1,2}))\s*,?\s*)?(?:at\s+)?(\d{1,2}):(\d\d)(?:\s*(am|pm))?(?![a-z\d:])/i);
    if (!match) return undefined;
    const [, cm, cd, name, ed, h, m, meridiem] = match;
    const months = "january february march april may june july august september october november december".split(" ");
    const month = name ? months.findIndex(t => [t,t.slice(0,3)].includes(name.toLowerCase())) : Number(cm)-1;
    const day = Number(cd || ed);
    const dated = Boolean(cm || name);
    if (dated && (month < 0 || month > 11 || day < 1 || day > 31)) return undefined;
    if (+m > 59 || +h > 23 || (meridiem && (+h < 1 || +h > 12))) return undefined;
    const hour = meridiem ? (+h % 12) + (/pm/i.test(meridiem) ? 12 : 0) : +h;
    const horizon = now + (weekly ? 7 * 24 : 5) * 3600000 + 120000;
    for (const offset of [0, 1]) {
      const d = dated
        ? new Date(today.getFullYear() + offset, month, day, hour, +m)
        : new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset, hour, +m);
      if (dated && (d.getMonth() !== month || d.getDate() !== day)) continue;
      if (d.getHours() === hour && d > now && d <= horizon) return d.toISOString().replace(".000Z", "Z");
    }
    return undefined;
  }

  // Some versions give the list a role but use plain containers for rows.
  const items = list.querySelectorAll('li, [role="listitem"]');
  const rows = [...(items.length ? items : list.children)]
    .filter(visible).map(el => clean(el.innerText)).filter(Boolean);
  if (!rows.length) return pending;
  if (rows.length !== 2) return invalid;
  const usage = {};
  for (const text of rows) {
    const current = /当前用量|Current usage|Current session/gi;
    const week = /每周限额|Weekly limit|Weekly usage/gi;
    const labels = [...text.matchAll(current), ...text.matchAll(week)];
    if (text.length > 500 || labels.length !== 1 || text.split("%").length !== 2) return invalid;
    const weekly = week.test(text);
    const key = weekly ? "weekly" : "5h";
    const amount = text.match(/(?:已使用|\bused\b)\s*:?\s*(\d{1,3}(?:\.\d+)?)\s*%/i)
      || text.match(/(?:^|\s)(\d{1,3}(?:\.\d+)?)\s*%\s*used\b/i);
    if (usage[key] || !amount || Number(amount[1]) > 100) return invalid;
    const reset_at = resetTime(text, weekly);
    if (reset_at === undefined) return invalid;
    usage[key] = {used_percent:Number(amount[1]), reset_at};
  }
  return unchanged() ? {status:"ok", identity, usage} : pending;
}
