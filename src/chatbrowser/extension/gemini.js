// Chrome serializes read() into an isolated world. No project ID leaves it.
export const gemini = {
  id: "gemini-api-free",
  readerRevision: 5,
  title: "Gemini API · 免费额度",
  url: "https://aistudio.google.com/rate-limit?timeRange=last-1-day",
  permission: {origins: ["https://aistudio.google.com/*"]},

  site: "Google AI Studio",
  link: "官方速率限制",
  permissionHint: "允许读取 Google AI Studio 的项目速率限制。",
  invalidHint: "请检查官方速率限制页是否显示免费层级和过去 1 天的用量。",

  read: async function (expected, diagnose = false) {
    const pending = {status: "pending"};
    const invalid = stage => diagnose ? {status:"invalid_data", stage} : {status:"invalid_data"};
    const auth = {status: "auth_required"};
    const url = new URL(location.href);
    // Report the destination only. The docs page does not establish the cause.
    if (url.origin === "https://aistudio.google.com" && /^\/docs\/available-regions\/?$/.test(url.pathname)) {
      return {status: "availability_redirect"};
    }
    if (url.origin !== "https://aistudio.google.com" || !/^\/rate-limit\/?$/.test(url.pathname)
        || url.searchParams.getAll("timeRange").length !== 1
        || url.searchParams.get("timeRange") !== "last-1-day"
        || typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected)) return invalid("address");
    const projects = url.searchParams.getAll("project");
    if (!projects.length) return pending;
    if (projects.length !== 1 || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projects[0])) return invalid("project");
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
    if (!/(?:过去\s*1\s*天|\b(?:last|past)\s+(?:1\s+)?day\b)/i.test(text)) return invalid("period");
    // Angular Material icons contribute ligature names to innerText. Remove
    // only decorative elements while keeping visible labels and numeric text.
    const clean = el => {
      let text = el.innerText;
      for (const icon of el.querySelectorAll?.('mat-icon, .material-icons, .material-symbols-outlined, [aria-hidden="true"]') ?? []) {
        const label = icon.innerText?.trim();
        if (/^(?:arrow_(?:upward|downward|drop_down|drop_up)|unfold_more|info|help|error|warning|error_outline|info_outline|expand_more|expand_less)$/i.test(label)) {
          text = text.replace(label, " ");
        }
      }
      return text.trim().replace(/\s+/g, " ");
    };
    const fields = row => [...(row.cells?.length ? row.cells : row.querySelectorAll(
      'th, td, mat-header-cell, mat-cell, [role="columnheader"], [role="rowheader"], [role="cell"], [role="gridcell"]'
    ))].filter(el => !el.getClientRects || visible(el));
    const cells = row => fields(row).map(clean);
    // Sortable headings may include a direction, a tooltip or a material
    // ligature. Check each visible label in its own column, in order.
    const labels = [/^(模型|model)$/i, /^(类别|category)$/i, /^rpm$/i, /^tpm$/i, /^rpd$/i, /^(图表|charts?)$/i];
    function isLabel(cell, index) {
      const valid = value => labels[index].test(value?.trim());
      if (valid(clean(cell).replace(/^(?:arrow_(?:upward|downward)|unfold_more|info|help)\s*|\s*(?:arrow_(?:upward|downward)|unfold_more|info|help)$/gi, ""))) return true;
      const button = cell.querySelector?.('button,[role="button"]');
      if (button && visible(button) && valid(button.getAttribute('aria-label'))) return true;
      return [...cell.querySelectorAll?.('button, [role="button"], span, div') ?? []].some(el =>
        visible(el) && !el.closest('[aria-hidden="true"]') && valid(el.innerText));
    }
    const matches = [];
    let stage = "rows", best = -1;
    for (const table of tables) {
      const rows = [...table.querySelectorAll('tr, [role="row"], mat-header-row, mat-row')].filter(visible);
      // Narrow layouts omit the chart action or category. Keep the model
      // and all three quota headings mandatory and reject duplicate columns.
      for (const [offset, row] of rows.entries()) {
        const cols = fields(row);
        if (best < 0 && cols.length > 0) stage = "width";
        if (!cols.length || !isLabel(cols[0], 0)) continue;
        const layout = cols.map(col => labels.findIndex((_, index) => isLabel(col, index)));
        if (layout.join() === "0,1,2,3,4,5" || layout.join() === "0,1,2,3,4" ||
            layout.join() === "0,2,3,4,5" || layout.join() === "0,2,3,4") {
          matches.push({rows: rows.slice(offset + 1), layout});
          break;
        }
        best = 0;
        stage = "header";
      }
    }
    if (matches.length !== 1) return invalid(matches.length ? "duplicate" : stage);
    if (!/(?:^|\s)(?:免费层级|free tier)(?:\s|$)/i.test(text)
        || /^(?:付费层级|第\s*\d+\s*层级|paid tier|(?:paid )?tier\s*\d+)\s*$/im.test(text)) return {status: "not_free"};

    // Only operate the known view switch. Never accept a dialog, switch
    // projects, open charts, change billing or navigate to the keys page.
    const allModels = /^(?:Toggle view all models|(?:Show )?All models|切换显示所有模型|显示所有模型|所有模型)$/i;
    function knownSwitch(el) {
      if (!visible(el)) return false;
      const direct = el.getAttribute("aria-label")?.trim();
      const ref = el.getAttribute("aria-labelledby")?.trim();
      if (!ref) return Boolean(direct && allModels.test(direct));
      // Material switches may use a separate label. Never infer an action
      // from nearby text or the group-specific expansion buttons.
      if (el.getAttribute("role") !== "switch" || /\s/.test(ref)) return false;
      const label = document.getElementById(ref);
      return label && main.contains(label) && visible(label) && allModels.test(clean(label))
        && (!direct || allModels.test(direct));
    }
    const controls = [...main.querySelectorAll(
      'button[aria-label], input[type="checkbox"][aria-label], [role="switch"][aria-label], [role="switch"][aria-labelledby]'
    )].filter(knownSwitch);
    if (controls.length !== 1) return invalid("switch");
    const toggle = controls[0];
    const state = toggle.getAttribute("aria-checked") ?? toggle.getAttribute("aria-pressed")
      ?? toggle.getAttribute("aria-expanded") ?? String(toggle.checked);
    if (state === "false") {
      if ([...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')].some(visible)) return invalid("modal");
      if (!globalThis.chatbrowserExpanding && !toggle.disabled && toggle.getAttribute("aria-disabled") !== "true") {
        globalThis.chatbrowserExpanding = true;
        toggle.click();
      }
      return pending;
    }
    if (state !== "true") return invalid("state");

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
    const {rows, layout} = matches[0];
    for (const row of rows) {
      const values = cells(row);
      const name = values[0];
      if (/^(?:工具|Tools?)$/i.test(name)) break;
      if (values.length <= 1 && !name) continue; // Empty expansion row.
      if (values.length !== layout.length) return invalid("columns");
      const dimensions = [2, 3, 4].map(index => metric(values[layout.indexOf(index)]));
      if (dimensions.includes(undefined)) return invalid("metric");
      if (!dimensions.some(pair => pair && (pair[1] === null || pair[1] > 0))) continue;
      if (name.length > 80 || !allowed.test(name) || identifier.test(name)
          || seen.has(name.toLowerCase()) || models.length >= 100) return invalid("name");
      seen.add(name.toLowerCase());
      const [rpm, tpm, rpd] = dimensions;
      models.push({name, rpm, tpm, rpd});
    }
    if (!models.length) return invalid("empty");
    return {status: "ok", identity, quota: {tier: "free", window_days: 1, models}};
  },
};
