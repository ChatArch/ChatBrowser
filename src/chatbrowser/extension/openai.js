// Project verification and billing reads run in separate isolated worlds.
// Keep both entry points self-contained for chrome.scripting.executeScript.
export const openai = {
  id: "openai-api-credit",
  readerRevision: 1,
  title: "ChatGPT Pro · API 赠金",
  url: "https://platform.openai.com/settings/organization/billing/credit-grants",
  verifyUrl: "https://platform.openai.com/settings/organization/projects",

  verify: async function (expected) {
    const auth = {status: "auth_required"};
    const invalid = {status: "invalid_data"};
    const pending = {status: "pending"};
    const {origin, pathname} = location;
    if (origin === "https://auth.openai.com") return auth;
    if (origin !== "https://platform.openai.com") return invalid;
    if (/^\/(?:auth|login|signup)(?:\/|$)/.test(pathname)) return auth;
    if (!/^\/settings\/organization\/projects\/?$/.test(pathname)) return invalid;
    if (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected)) return invalid;

    const main = document.querySelector('main, [role="main"]') || document.body;
    if (!main || main.getAttribute("aria-busy") === "true") return pending;
    const text = main.innerText.trim();
    if (!text || /^(?:Loading\b|正在加载|加载中)/im.test(text)) return pending;
    if (/^(?:Sign in|Log in|Please log in|登录|请登录)(?:\s|$)/im.test(text)) return auth;

    // Match only full values in an ID column. Project names can be arbitrary
    // user text, including another project's ID. A truncated ID is not proof.
    const ids = new Set();
    for (const table of main.querySelectorAll('table, [role="grid"], [role="table"]')) {
      if (!table.getClientRects().length) continue;
      const headers = [...table.querySelectorAll('th, [role="columnheader"]')];
      const columns = headers.map(cell => cell.innerText.trim().replace(/\s+/g, " "));
      const idLabel = /^(?:Project ID|ID|项目\s*ID|项目编号)$/i;
      const index = columns.findIndex(name => idLabel.test(name));
      if (columns.filter(name => idLabel.test(name)).length !== 1 ||
          !columns.some(name => /^(?:(?:Project )?Name|Project|项目名称|名称|项目)$/i.test(name))) continue;
      for (const row of table.querySelectorAll('tr, [role="row"]')) {
        if (!row.getClientRects().length) continue;
        const cells = row.querySelectorAll('td, [role="gridcell"], [role="cell"]');
        if (cells.length !== headers.length) continue;
        const value = cells[index].innerText.trim();
        if (/^proj_[A-Za-z0-9_-]{1,128}$/.test(value)) ids.add(value);
      }
    }
    if (!ids.size) return invalid;
    for (const id of ids) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
      const identity = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
      if (identity === expected) return {status: "ok", identity};
    }
    return {status: "account_mismatch"};
  },

  read: async function () {
    const auth = {status: "auth_required"};
    const invalid = {status: "invalid_data"};
    const pending = {status: "pending"};
    const {origin, pathname} = location;
    if (origin === "https://auth.openai.com") return auth;
    if (origin !== "https://platform.openai.com") return invalid;
    if (/^\/(?:auth|login|signup)(?:\/|$)/.test(pathname)) return auth;
    if (!/^\/settings\/organization\/billing\/credit-grants\/?$/.test(pathname)) return invalid;

    const main = document.querySelector('main, [role="main"]') || document.body;
    if (!main || main.getAttribute("aria-busy") === "true") return pending;
    const text = main.innerText.trim();
    if (!text || /^(?:Loading\b|正在加载|加载中)/im.test(text)) return pending;
    if (/^(?:Sign in|Log in|Please log in|登录|请登录)(?:\s|$)/im.test(text)) return auth;

    function iso(value) {
      const numeric = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
        || value.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/)
        || value.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/);
      const english = value.match(/^([A-Za-z]{3,9}) (\d{1,2}),? (\d{4})$/);
      if (!numeric && !english) return null;
      const months = "january february march april may june july august september october november december".split(" ");
      const year = Number(numeric ? numeric[1] : english[3]);
      const month = numeric ? Number(numeric[2]) : months.findIndex(m =>
        [m, m.slice(0, 3)].includes(english[1].toLowerCase())) + 1;
      const day = Number(numeric ? numeric[3] : english[2]);
      const d = new Date(Date.UTC(year, month - 1, day));
      if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
      return d.toISOString().slice(0, 10);
    }

    // Ignore report totals. Only use an explicitly labeled balance cell in
    // one available grant row, never an inactive row or a spent/limit column.
    const available = [];
    const clean = cell => cell.innerText.trim().replace(/\s+/g, " ");
    for (const table of main.querySelectorAll('table, [role="grid"], [role="table"]')) {
      if (!table.getClientRects().length) continue;
      const headers = [...table.querySelectorAll('th, [role="columnheader"]')].map(clean);
      const start = headers.findIndex(h => /^(?:Received|Granted|Issued|Start(?: date)?|Date granted|Date|收到日期|发放日期|授予日期|生效日期|日期)$/i.test(h));
      const status = headers.findIndex(h => /^(?:Status|State|状态)$/i.test(h));
      const amount = headers.findIndex(h => /^(?:(?:Credit )?Balance|Remaining(?: balance)?|余额|剩余(?:金额|额度)?)$/i.test(h));
      const end = headers.findIndex(h => /^(?:Expires(?: on)?|Expiration(?: date)?|Expiry(?: date)?|End date|到期(?:日|日期|时间)?|过期日期)$/i.test(h));
      if ([start, status, amount, end].includes(-1)) continue;
      for (const row of table.querySelectorAll('tr, [role="row"]')) {
        if (!row.getClientRects().length) continue;
        const cells = [...row.querySelectorAll('td, [role="gridcell"], [role="cell"]')].map(clean);
        if (!/^(?:Available|可用)$/i.test(cells[status])) continue;
        if (cells.length !== headers.length) return invalid;
        available.push({start: cells[start], amount: cells[amount], end: cells[end]});
      }
    }
    if (available.length !== 1) return invalid;
    const grant = available[0];
    const amounts = grant.amount.match(/^(?:US)?\$\s*((?:0|[1-9]\d{0,2})(?:\.\d{1,2})?)\s*\/\s*(?:US)?\$\s*((?:100|200)(?:\.0{1,2})?)$/);
    if (!amounts || Number(amounts[1]) > Number(amounts[2])) return invalid;
    const issued = iso(grant.start);
    const expires_on = iso(grant.end);
    const observed_on = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    if (!issued || !expires_on || issued > observed_on || observed_on > expires_on || issued >= expires_on) return invalid;
    return {
      status: "ok",
      balance: {total_usd: amounts[2], remaining_usd: amounts[1], observed_on, expires_on},
    };
  },
};
