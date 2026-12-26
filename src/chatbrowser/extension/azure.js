// Chrome serializes read() into an isolated world. Keep its helpers inside it.
export const azure = {
  id: "azure-student-credit",
  title: "Azure for Students",
  url: "https://www.microsoftazuresponsorships.com/Balance",
  readHtml: readAzureHtml,
  fetchBalance: fetchAzureBalance,
  read: async function () {
    const pending = {status: "pending"};
    const invalid = {status: "invalid_data"};
    const mismatch = {status: "account_mismatch"};
    const auth = {status: "auth_required"};

    const {origin, pathname} = location;
    if (["https://login.microsoftonline.com", "https://login.live.com", "https://login.microsoft.com"].includes(origin)) {
      return auth;
    }
    if (origin !== "https://www.microsoftazuresponsorships.com") return invalid;
    if (/^\/account\/login\/?$/i.test(pathname)) return auth;
    if (!/^\/balance\/?$/i.test(pathname)) return invalid;

    const main = document.querySelector('main, [role="main"]');
    if (!main || main.getAttribute("aria-busy") === "true") return pending;
    const text = main.innerText.replace(/\s+/g, " ").trim();
    if (!text || /\b(loading|please wait)\b/i.test(text)) return pending;
    if (/\b(sign in|session expired|log in)\b/i.test(text)) return auth;
    if (!/\bTOTAL CREDIT\b/i.test(text)) return pending;
    if (!/\bSUBSCRIPTIONS\b/i.test(text)) return pending;

    // The portal's balance is grant-wide. Never assign a multi-subscription
    // balance to one subscription or infer a balance from the Usage report.
    if (!/\bSUBSCRIPTIONS 1 ACTIVE\b/i.test(text)) return mismatch;
    const usage = text.split(/\bSubscription Usage\b/i);
    if (usage.length === 1 || !usage[1].trim()) return pending;
    if (usage.length !== 2) return mismatch;
    const ids = usage[1].match(/\b[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\b/gi);
    if (!ids || ids.length !== 1) return mismatch;
    if (!/\bAzure for Students Student Credit Offer\s*[-–]\s*MS-AZR-0170P\s*[-–]\s*Active\b/i.test(usage[1])) {
      return mismatch;
    }

    // The chart's accessibility text repeats the numbers with colons.
    // Read only the three labeled USD amounts, and require exact cents.
    const rows = [...usage[0].matchAll(/\b(TOTAL CREDIT|USED|REMAINING) ((?:0|[1-9]\d{0,8})(?:\.\d{1,2})?) USD\b/gi)];
    if (rows.map(row => row[1].toUpperCase()).join(",") !== "TOTAL CREDIT,USED,REMAINING") return invalid;
    const [total, used, remaining] = rows.map(row => Math.round(Number(row[2]) * 100));
    if (total <= 0 || total !== used + remaining) return invalid;

    function iso(year, month, day) {
      const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
      if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() + 1 !== Number(month)
          || date.getUTCDate() !== Number(day)) return null;
      return date.toISOString().slice(0, 10);
    }
    const dates = usage[0].match(/\b(\d{1,2}) ([a-z]{3}) (\d{4})\s*\*?\s*Based on usage through (\d{1,2})\/(\d{1,2})\/(\d{4})\b/i);
    if (!dates) return invalid;
    const month = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(dates[2].toLowerCase()) + 1;
    const expires_on = iso(dates[3], month, dates[1]);
    const observed_on = iso(dates[6], dates[4], dates[5]);
    if (!expires_on || !observed_on || observed_on > expires_on) return invalid;

    const input = new TextEncoder().encode(ids[0].toLowerCase());
    const digest = await crypto.subtle.digest("SHA-256", input);
    const identity = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    return {
      status: "ok",
      identity,
      balance: {total_usd: rows[0][2], remaining_usd: rows[2][2], observed_on, expires_on},
    };
  },
};

// The worker can read /Balance without loading a tab. Only parse inline data,
// never execute portal JavaScript or interpret the document as active HTML.
function modelReading(model) {
  if (model.IsActive !== true || model.ShouldShowBalance !== true || model.ActiveSubscriptionCount !== 1) return null;
  const rows = model.SubscriptionNameGuidToDatePrice;
  if (!Array.isArray(rows) || rows.length !== 1) return null;
  const subscription = rows[0];
  if (!subscription || subscription.OfferId !== "MS-AZR-0170P" ||
      !(subscription.Status === null || subscription.Status === "Active") ||
      ![subscription.Name, subscription.OfferName].some(name =>
        typeof name === "string" && /\bAzure for Students\b/i.test(name)) ||
      typeof subscription.Guid !== "string" ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(subscription.Guid)) return null;

  const amounts = [model.MonetaryCap, model.ToDateRegistrationTotalPrice, model.RemainingBalance];
  if (!amounts.every(n => typeof n === "number" && /^(?:0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(String(n)))) return null;
  const [total, used, remaining] = amounts.map(n => Math.round(n * 100));
  if (total <= 0 || total !== used + remaining) return null;

  // The date printed by Azure is the as-of date, not the collector's local
  // date. Check both representations, without shifting the day by time zone.
  function day(value) {
    if (typeof value !== "string" ||
        !/^20\d\d-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,7})?Z?$/.test(value)) return null;
    const iso = value.slice(0, 10);
    const date = new Date(iso);
    return Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
  }
  const observed_on = day(model.ProgressSnapshotEffectiveDate);
  const expires_on = day(model.EndDate);
  const label = typeof model.ProgressSnapshotEffectiveDateString === "string" &&
    model.ProgressSnapshotEffectiveDateString.match(/^(\d{1,2}) ([A-Za-z]{3}) (20\d\d)$/);
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  if (!label || !observed_on || !expires_on || observed_on > expires_on || observed_on > today) return null;
  const month = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(label[2].toLowerCase()) + 1;
  if (observed_on !== [label[3], String(month).padStart(2, "0"), label[1].padStart(2, "0")].join("-")) return null;

  return {
    id: subscription.Guid.toLowerCase(),
    balance: {total_usd: amounts[0].toFixed(2), remaining_usd: amounts[2].toFixed(2), observed_on, expires_on},
  };
}

export async function readAzureHtml(html) {
  const invalid = {status: "invalid_data"};
  if (typeof html !== "string" || html.length > 2_000_000) return invalid;
  let reading;
  const scripts = html.matchAll(/<!--.*?-->|<script\b([^>]*)>(.*?)<\/script\s*>/gis);
  for (const [, attrs, source] of scripts) {
    if (!source || /\bsrc\s*=/i.test(attrs)) continue;
    if (/\btype\s*=/i.test(attrs) && !/\btype\s*=\s*["'](?:text|application)\/javascript["']/i.test(attrs)) continue;
    // The same page may initialize modelData twice. An incomplete assignment
    // or any disagreement about the displayed subscription must fail closed.
    for (const assignment of source.matchAll(/(?:^|[;{])[ \t]*(?:var[ \t]+)?modelData[ \t]*=(?!=|>)[ \t]*/gm)) {
      const literal = source.slice(assignment.index + assignment[0].length).match(/^(\{[^\r\n]*?\})\s*;/);
      if (!literal) return invalid;
      let model;
      try {
        model = JSON.parse(literal[1]);
      } catch {
        return invalid;
      }
      const next = modelReading(model);
      if (!next || (reading && JSON.stringify(next) !== JSON.stringify(reading))) return invalid;
      reading = next;
    }
  }
  if (!reading) return invalid;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(reading.id));
  const identity = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  return {status: "ok", identity, balance: reading.balance};
}

// Fixed origin only. The browser applies its own credential policy. Never
// follow SSO or load any scripts, images or other subresources from the page.
async function fetchAzureBalance(signal) {
  const limit = 2_000_000;
  const invalid = {status:"invalid_data"};
  let reader;
  try {
    const response = await fetch(azure.url, {
      credentials:"include", cache:"no-store", redirect:"manual", referrerPolicy:"no-referrer", signal,
    });
    if (response.type === "opaqueredirect" || response.status === 401 || response.status === 403 ||
        (response.status >= 300 && response.status < 400)) return {status:"auth_required"};
    if (response.status !== 200) return {status:"network_error"};
    if (response.url !== azure.url || response.redirected || !response.body ||
        !/^text\/html(?:\s*;|$)/i.test(response.headers.get("content-type") || "") ||
        Number(response.headers.get("content-length")) > limit) return invalid;
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0, text = "";
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) return invalid;
      text += decoder.decode(value, {stream:true});
    }
    return await azure.readHtml(text + decoder.decode());
  } catch {
    return {status:"network_error"};
  } finally {
    reader?.cancel().catch(() => {});
  }
}
