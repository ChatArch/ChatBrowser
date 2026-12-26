// Chrome serializes read() into an isolated world. Never export the account
// label or any billing details, even on errors.
export const ultra = {
  id: "gemini-ultra-credit",
  readerRevision: 1,
  title: "Google AI Ultra · 开发者赠金",
  site: "Google Developer Program",
  link: "官方权益",
  permission: {origins: ["https://me.developers.google.com/*"]},
  permissionHint: "允许只读核对 Google Developer Program 的每月赠金状态。",
  invalidHint: "请检查官方权益页中的本月赠金、有效期和应用状态。",
  url: "https://me.developers.google.com/benefits",

  read: async function (expected) {
    const pending = {status: "pending"};
    const invalid = {status: "invalid_data"};
    const auth = {status: "auth_required"};
    const href = location.href;
    const url = new URL(href);
    if (url.origin !== "https://me.developers.google.com" || !/^\/benefits\/?$/.test(url.pathname)
        || typeof expected !== "string" || !/^[0-9a-f]{64}$/.test(expected)) return invalid;
    const body = document.body;
    if (!body || body.getAttribute("aria-busy") === "true") return pending;
    const visible = el => el.getClientRects().length > 0;
    const normalize = text => text.trim().replace(/\s+/g, " ");
    const label = el => normalize(el.getAttribute("aria-label") || el.getAttribute("title") || "");
    const accountLabels = () => [...body.querySelectorAll('button[aria-label], button[title], [role="button"][aria-label], [role="button"][title]')]
      .filter(visible).map(label).filter(v => /^Google\s*(?:账号|帐号|账户|Account)\s*[:：]/i.test(v));
    const accounts = accountLabels();
    if (!accounts.length) return auth;
    if (accounts.length !== 1) return invalid;
    const email = accounts[0].match(/[（(]\s*([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\s*[）)](?:\s*[,，]?\s*Google One\s*(?:会员|member))?$/i);
    if (!email || accounts[0].split("@").length !== 2) return auth;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email[1].trim().toLowerCase()));
    const after = accountLabels();
    if (location.href !== href || after.length !== 1 || after[0] !== accounts[0]) return pending;
    const identity = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    if (identity !== expected) return {status: "account_mismatch"};

    // Find the smallest enclosing card. Never combine a monthly heading with
    // an expiry, account selector or status from a different benefit.
    const title = /每月\s*(?:US)?\$\s*40(?:\.00)?\s*的生成式\s*AI\s*和\s*Cloud\s*赠金/;
    const monthLabel = /(十一|十二|十|[一二三四五六七八九])月\s*['’](\d{2})\b/g;
    const expiration = /到期时间\s*[:：]\s*(20\d\d)年\s*(\d{1,2})月\s*(\d{1,2})日/g;
    const unavailable = /没有可用的结算账号/;
    const noBilling = /^\s*No Billing Account\s*$/im;
    const setup = /To activate and claim your credit,\s*first set up a Google Cloud billing account\./i;
    const statusText = /(?:^|\n)\s*(?:状态\s*[:：]\s*)?(已应用|未应用)\s*(?=\n|$)/g;
    const titles = [...body.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"], mat-card-title, div, p, strong, span')]
      .filter(el => el.textContent.length < 160 && title.test(el.textContent) && visible(el));
    const headings = titles.filter(el => !titles.some(other => other !== el && el.contains(other)));
    if (!headings.length) return /加载中|正在加载|Loading\b/i.test(body.innerText) ? pending : invalid;
    if (headings.length !== 1) return invalid;
    let card = headings[0].parentElement;
    for (; card && card !== body; card = card.parentElement) {
      const text = card.innerText;
      if (text.length > 2000 || text.split(title).length > 2) return invalid;
      const months = [...text.matchAll(monthLabel)];
      const expiries = [...text.matchAll(expiration)];
      const statuses = [...text.matchAll(statusText)];
      if (months.length > 1 || expiries.length > 1 || statuses.length > 1) return invalid;
      if (!months.length || !expiries.length || (!unavailable.test(text) && !noBilling.test(text) && !statuses.length)) continue;
      if (months[0].index > text.search(title) || expiries[0].index < text.search(title)) return invalid;

      const names = "一 二 三 四 五 六 七 八 九 十 十一 十二".split(" ");
      const month = "20" + months[0][2] + "-" + String(names.indexOf(months[0][1]) + 1).padStart(2, "0");
      const [year, m, d] = expiries[0].slice(1).map(Number);
      const expires_on = new Date(Date.UTC(year, m - 1, d)).toISOString().slice(0, 10);
      const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
      if (expires_on !== [year,String(m).padStart(2,"0"),String(d).padStart(2,"0")].join("-")
          || expires_on < today || month !== today.slice(0,7)) return invalid;

      const controls = selector => [...card.querySelectorAll(selector)].filter(visible);
      const disabled = el => el.disabled === true || el.getAttribute("aria-disabled") === "true";
      const selects = controls('select, [role="combobox"]');
      const checks = controls('input[type="checkbox"], [role="checkbox"]');
      const actions = controls('button, [role="button"]').map(el => ({
        el, name: normalize(el.innerText) || label(el),
      }));
      const buttons = actions.filter(a => /^(?:应用|Apply)$/i.test(a.name)).map(a => a.el);
      const create = actions.filter(a => /^Create and Apply$/i.test(a.name));
      const applied = statuses[0]?.[1] === "已应用";
      const billing_available = !unavailable.test(text) && !noBilling.test(text);
      if (noBilling.test(text) || create.length) {
        // The new card can offer billing setup. Observe the explicit notice
        // and instruction together without activating the button.
        if (!noBilling.test(text) || !setup.test(text) || unavailable.test(text) || statuses.length
            || selects.length || checks.length || buttons.length || create.length !== 1) return invalid;
      } else if (!billing_available) {
        if (applied || selects.length !== 1 || !disabled(selects[0])
            || checks.length !== 1 || !disabled(checks[0]) || !/始终使用此结算账号/.test(text)
            || buttons.length !== 1 || !disabled(buttons[0])) return invalid;
      } else if (!applied) {
        if (statuses[0]?.[1] !== "未应用" || selects.length !== 1 || disabled(selects[0])
            || !/结算账号/.test(text + label(selects[0]))) return invalid;
      } else if (buttons.length) return invalid;

      return {status:"ok", identity, grant:{month, monthly_usd:40, expires_on, applied, billing_available}};
    }
    return invalid;
  },
};
