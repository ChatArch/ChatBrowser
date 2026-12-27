import {readUsage} from "./reader.js";
import {collectionWindow, normalWindow} from "./window.js";

const host = "org.chatarch.chatbrowser.gemini_web";
const url = "https://gemini.google.com/usage";
const alarm = "gemini-web-update";
const minute = 60000;
const digest = /^[a-f0-9]{64}$/;
const usagePage = /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?usage\/?(?:[?#]|$)/;
const failures = new Set(["account_mismatch", "auth_error", "invalid_data", "network_error"]);
const retryable = new Set(["network_error", "invalid_data", "host_error"]);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function bounded(promise, limit = 12000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), limit);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function native(message) {
  const reply = await bounded(chrome.runtime.sendNativeMessage(host, message));
  if (!reply?.ok) throw new Error(reply?.error === "wrong_profile" ? "wrong_profile" : "host_error");
  return reply;
}

function timestamp(value) {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)
    && Number.isFinite(Date.parse(value)) ? value : null;
}

// Project only the fields defined by the host protocol. Never pass page text,
// unknown status strings, or mismatched readings to the native host.
function project(reading, expected) {
  const invalid = {status:"invalid_data"};
  if (reading?.status !== "ok") return failures.has(reading?.status) ? {status:reading.status} : invalid;
  if (reading.identity !== expected) return {status:"account_mismatch"};
  const usage = {};
  for (const period of ["5h", "weekly"]) {
    const {used_percent, reset_at} = reading.usage?.[period] ?? {};
    if (!Number.isFinite(used_percent) || used_percent < 0 || used_percent > 100 ||
        (reset_at !== null && !timestamp(reset_at))) return invalid;
    usage[period] = {used_percent, reset_at};
  }
  return {status:"ok", identity:expected, usage};
}

// A user activating the tab takes ownership, even after switching away.
// Session storage survives worker eviction but cannot reuse IDs after restart.
const session = chrome.storage.session;
const activeTabs = new Set();
let managedId;
chrome.tabs.onActivated.addListener(async ({tabId}) => {
  if (managedId === tabId) activeTabs.add(tabId);
  try {
    const {ownedTab} = await bounded(session.get("ownedTab"));
    if (ownedTab === tabId) await bounded(session.remove("ownedTab"));
  } catch { /* The in-flight collection also checks activation in memory. */ }
});

async function closeTab(id) {
  try {
    const tab = await bounded(chrome.tabs.get(id));
    if (!tab.active && !activeTabs.has(id)) await bounded(chrome.tabs.remove(id));
  } catch { /* The tab may have been closed already. */ }
}

async function releaseTab() {
  const {ownedTab} = await bounded(session.get("ownedTab"));
  if (Number.isInteger(ownedTab)) {
    await closeTab(ownedTab);
    await bounded(session.remove("ownedTab"));
  }
  activeTabs.clear();
  managedId = undefined;
}

async function poll(tabId, expected) {
  const deadline = Date.now() + 90000;
  let last, repeats = 0;
  for (let n = 0; n < 90 && Date.now() < deadline; n++) {
    await wait(1000);
    const tab = await bounded(chrome.tabs.get(tabId));
    if (tab.active || activeTabs.has(tabId)) break;
    if (tab.status !== "complete") continue;
    let reading;
    if (!tab.url || !usagePage.test(tab.url)) {
      // A sign-in redirect may be outside the granted origin. Never inject there.
      reading = {status:"auth_error"};
    } else {
      const rows = await bounded(chrome.scripting.executeScript({
        target:{tabId}, func:readUsage, args:[expected],
      }));
      if (activeTabs.has(tabId)) break;
      reading = rows?.[0]?.result;
    }
    if (!reading || reading.status === "pending") {
      repeats = 0;
      continue;
    }
    const result = project(reading, expected);
    if (result.status === "ok" || result.status === "account_mismatch") return result;
    // The SPA can finish navigating before the account and usage cards render.
    if (last !== result.status) repeats = 0;
    last = result.status;
    if (++repeats >= 20) return result;
  }
  return {status:"network_error"};
}

async function collect(expected, windowId) {
  try {
    const opening = chrome.tabs.create({windowId, url, active:false});
    const tab = await bounded(opening).catch(error => {
      opening.then(late => closeTab(late.id), () => {}).catch(() => {});
      throw error;
    });
    managedId = tab.id;
    try {
      await bounded(session.set({ownedTab:managedId}));
    } catch (error) {
      await closeTab(managedId);
      throw error;
    }
    return await poll(managedId, expected);
  } catch {
    if (await collectionWindow(bounded) === null) return null;
    return {status:"network_error"};
  } finally {
    await releaseTab().catch(() => {});
  }
}

async function arm(when) {
  // A periodic backup still fires if an alarm handler is evicted mid-update.
  await chrome.alarms.create(alarm, {when, periodInMinutes:30});
}

async function save(state) {
  if (state.status === "wrong_profile") await chrome.alarms.clear(alarm);
  else await arm(state.next_at);
  await chrome.storage.local.set({state, waitingForWindow:false});
  const warning = state.status !== "ok";
  await chrome.action.setBadgeBackgroundColor({color:"#a44509"});
  await chrome.action.setBadgeText({text:warning ? "!" : ""});
}

async function sync(manual) {
  const storage = chrome.storage.local;
  const {client = crypto.randomUUID(), state = {}, waitingForWindow} =
    await bounded(storage.get(["client","state","waitingForWindow"]));
  await releaseTab();
  const now = Date.now();
  if (!manual) {
    if (state.status === "wrong_profile") return chrome.alarms.clear(alarm);
    if (!waitingForWindow && state.next_at > now && state.next_at <= now + 30 * minute) return arm(state.next_at);
  }

  async function defer() {
    // Opening a normal window or restarting the profile will resume the
    // outstanding read. Preserve the previous receipt and retry count.
    await storage.set({state, waitingForWindow:true});
    await chrome.alarms.clear(alarm);
  }
  const windowId = await collectionWindow(bounded);
  if (windowId === null) return defer();

  // Persist the client before pairing. Keep an interrupted attempt bounded.
  const prior = timestamp(state.last_success_at);
  const recovery = now + 4 * minute;
  await arm(recovery);
  await bounded(storage.set({client, waitingForWindow:false, state:{status:"running", next_at:recovery, last_success_at:prior,
    attempted_at:new Date(now).toISOString(), retries:state.retries ?? 0}}));
  let status, attempted_at, last_success_at, reading;
  try {
    const {expected} = await native({op:"settings",client});
    if (typeof expected !== "string" || !digest.test(expected)) throw new Error("host_error");
    reading = await collect(expected, windowId);
    if (reading === null) return defer();
    const receipt = await native({op:"record",client,...reading});
    status = receipt.status;
    attempted_at = timestamp(receipt.attempted_at);
    last_success_at = timestamp(receipt.last_success_at);
    if (!attempted_at || !(failures.has(status) || status === "ok" && reading.status === "ok" && last_success_at)) {
      throw new Error("host_error");
    }
  } catch (error) {
    status = error.message === "wrong_profile" ? "wrong_profile" : "host_error";
    attempted_at = new Date(Date.now()).toISOString();
    last_success_at = status === "wrong_profile" ? null : prior;
  }
  if (retryable.has(status) && !last_success_at) last_success_at = prior;
  const finished = Date.now();
  const retries = retryable.has(status) ? Math.min(3, (state.retries ?? 0) + 1) : 0;
  const interval = retries === 1 ? 5 : retries === 2 ? 15 : 30;
  let next_at = finished + interval * minute;
  if (status === "ok") {
    for (const row of Object.values(reading.usage)) {
      const reset = Date.parse(row.reset_at);
      if (reset > finished) next_at = Math.min(next_at, reset + minute);
    }
  }
  await save({status, attempted_at, last_success_at, retries, next_at:status === "wrong_profile" ? null : next_at});
}

let running, catchUp = false;
function start(manual = false) {
  if (running) return false;
  running = sync(manual).catch(async () => {
    const next_at = Date.now() + 30 * minute;
    await save({status:"host_error",attempted_at:new Date().toISOString(),last_success_at:null,
      retries:3,next_at}).catch(() => {});
  }).finally(() => {
    running = null;
    if (catchUp) {
      catchUp = false;
      start();
    }
  });
  return true;
}

chrome.runtime.onInstalled.addListener(() => start());
chrome.runtime.onStartup.addListener(() => start());
chrome.windows.onCreated.addListener(win => {
  if (!normalWindow(win)) return;
  if (running) catchUp = true;
  else start();
});
chrome.alarms.onAlarm.addListener(event => {
  if (event.name === alarm) start();
});
chrome.runtime.onMessage.addListener((request, sender, reply) => {
  if (sender.id !== chrome.runtime.id || request?.op !== "refresh") return;
  reply({ok:start(true)});
});
