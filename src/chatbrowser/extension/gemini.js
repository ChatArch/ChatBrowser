// Chrome serializes read() into an isolated world. No project ID leaves it.
export const gemini = {
  id: "gemini-api-free",
  title: "Gemini API · 免费额度",
  url: "https://aistudio.google.com/rate-limit?timeRange=last-1-day",
  permission: {origins: ["https://aistudio.google.com/*"]},

  site: "Google AI Studio",
  link: "官方速率限制",
  permissionHint: "允许读取 Google AI Studio 的项目速率限制。",
  invalidHint: "请检查官方速率限制页是否显示免费层级和过去 1 天的用量。",

  read: async function (expected) {
    const pending = {status: "pending"};
    const invalid = {status: "invalid_data"};
    const auth = {status: "auth_required"};
    const url = new URL(location.href);
    if (url.origin !== "https://aistudio.google.com" || !/^\/rate-limit\/?$/.test(url.pathname)
        || url.searchParams.getAll("timeRange").length !== 1
        || url.searchParams.get("timeRange") !== "last-1-day"
        || typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected)) return invalid;
    const projects = url.searchParams.getAll("project");
    if (!projects.length) return pending;
    if (projects.length !== 1 || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projects[0])) return invalid;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(projects[0]));
    if (location.href !== url.href) return pending;
    const identity = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    if (identity !== expected) return {status: "account_mismatch"};

    const main = document.querySelector('main, [role="main"]') || document.body;
    if (!main || main.getAttribute("aria-busy") === "true") return pending;
    const text = main.innerText;
    if (/^(?:Sign in|Log in|Please log in|登录|请登录)(?:\s|$)/im.test(text)) return auth;
    if (!text.trim() || /^(?:Loading\b|正在加载|加载中)/im.test(text)) return pending;
    const visible = el => el.getClientRects().length > 0;
    const tables = [...main.querySelectorAll('table, [role="grid"], [role="table"]')].filter(visible);
    if (!tables.length) return pending;
    if (!/(?:过去\s*1\s*天|\b(?:last|past)\s+(?:1\s+)?day\b)/i.test(text)) return invalid;
    const clean = el => el.innerText.trim().replace(/\s+/g, " ");
    const cells = row => [...row.querySelectorAll('th, td, [role="columnheader"], [role="rowheader"], [role="cell"], [role="gridcell"]')].map(clean);
    const matches = [];
    for (const table of tables) {
      const rows = [...table.querySelectorAll('tr, [role="row"]')].filter(visible);
      const header = rows.findIndex(row => {
        const cols = cells(row).map(c => c.replace(/\s+(?:arrow_(?:upward|downward)|unfold_more|info|help)\b/g, ""));
        return /^(?:模型|Model) (?:类别|Category) RPM TPM RPD (?:图表|Charts?)$/i.test(cols.join(" "));
      });
      if (header !== -1) matches.push(rows.slice(header + 1));
    }
    if (matches.length !== 1) return invalid;
    if (!/(?:^|\s)(?:免费层级|free tier)(?:\s|$)/i.test(text)
        || /^(?:付费层级|第\s*\d+\s*层级|paid tier|(?:paid )?tier\s*\d+)\s*$/im.test(text)) return {status: "not_free"};

    // Only operate the known view switch. Never accept a dialog, switch
    // projects, open charts, change billing or navigate to the keys page.
    const controls = [...main.querySelectorAll('button[aria-label], input[type="checkbox"][aria-label], [role="switch"][aria-label]')]
      .filter(el => visible(el) && /^(?:Toggle view all models|切换显示所有模型|显示所有模型|所有模型)$/i.test(el.getAttribute("aria-label")));
    if (controls.length !== 1) return invalid;
    const toggle = controls[0];
    const state = toggle.getAttribute("aria-checked") ?? toggle.getAttribute("aria-pressed")
      ?? toggle.getAttribute("aria-expanded") ?? String(toggle.checked);
    if (state === "false") {
      if ([...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')].some(visible)) return invalid;
      if (!globalThis.chatbrowserExpanding && !toggle.disabled) {
        globalThis.chatbrowserExpanding = true;
        toggle.click();
      }
      return pending;
    }
    if (state !== "true") return invalid;

    // Convert displayed SI units exactly. A dash is unavailable, while
    // unlimited applies only to a denominator with a measured numerator.
    function count(value) {
      const parts = value.match(/^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*([KMBT]?)$/i);
      if (!parts) return undefined;
      const scale = {"":0, K:3, M:6, B:9, T:12}[parts[3].toUpperCase()];
      const decimal = (parts[2] || "").replace(/0+$/, "");
      if (decimal.length > scale) return undefined;
      const number = Number(parts[1].replaceAll(",", "") + decimal.padEnd(scale, "0"));
      return Number.isSafeInteger(number) && number <= 1e12 ? number : undefined;
    }
    function metric(value) {
      if (/^[-—–]$/.test(value)) return null;
      const pair = value.split(/\s*\/\s*/);
      if (pair.length !== 2) return undefined;
      const peak = count(pair[0]);
      const limit = /^(?:无限制|Unlimited)$/i.test(pair[1]) ? null : count(pair[1]);
      return peak === undefined || limit === undefined ? undefined : [peak, limit];
    }

    const allowed = /^(?:Gemini|Gemma|Lyria|Antigravity|Genie|Nano Banana|Deep Research|Computer Use)(?: [A-Za-z0-9 .()/+-]+)?$/;
    const identifier = /[A-Za-z0-9_-]{24,}|\d{9,}|\bprojects?(?:id)?\b/i;
    const models = [], seen = new Set();
    for (const row of matches[0]) {
      const values = cells(row);
      const name = values[0];
      if (/^(?:工具|Tools?)$/i.test(name)) break;
      if (values.length !== 6) return invalid;
      const dimensions = values.slice(2, 5).map(metric);
      if (dimensions.includes(undefined)) return invalid;
      if (!dimensions.some(pair => pair && (pair[1] === null || pair[1] > 0))) continue;
      if (name.length > 80 || !allowed.test(name) || identifier.test(name)
          || seen.has(name.toLowerCase()) || models.length >= 100) return invalid;
      seen.add(name.toLowerCase());
      const [rpm, tpm, rpd] = dimensions;
      models.push({name, rpm, tpm, rpd});
    }
    if (!models.length) return invalid;
    return {status: "ok", identity, quota: {tier: "free", window_days: 1, models}};
  },
};
