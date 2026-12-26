import { collectionWindow, recoverWindow } from "./window.js";
import { providers, canRead } from "./providers.js";
import { alarm, due, hourlyTime, nextRun, retryAlarm, retryTime, windowStart, withRetry } from "./schedule.js";

const host = "org.chatarch.chatbrowser.credits";
const recoveryAlarm = "chatbrowser-recover";
const failure = {status: "browser_error"};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const apiTimeout = new Error("api_timeout");

// A polling deadline alone cannot release the queue if one API never replies.
async function bounded(operation, ms = 15000) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(apiTimeout), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function native(client, message) {
  const response = await bounded(chrome.runtime.sendNativeMessage(host, {client, ...message}));
  if (!response?.ok) throw new Error(response?.error === "wrong_profile" ? "wrong_profile" : "host_error");
  return response;
}

// Do not request tabs, cookies, sign-in sites or debugging permissions.
// Redirects through SSO may temporarily be outside the granted origins.
const geminiStages = new Set(["address","project","period","rows","width","duplicate","category","rpm","tpm","rpd","chart","header","switch","modal","state","columns","metric","name","empty"]);

async function probe(tabId, url, func, args, mark) {
  let blocked = false, pending = false, last = null, repeats = 0;
  const deadline = Date.now() + 90000;
  for (let poll = 0; poll < 100 && Date.now() < deadline; poll++) {
    await wait(900);
    const tab = await bounded(chrome.tabs.get(tabId));
    if (tab.active) return failure;
    if (tab.status !== "complete") continue;
    if (!tab.url) {
      blocked = true;
      pending = false;
      repeats = 0;
      continue;
    }
    if (new URL(tab.url).origin !== new URL(url).origin) continue;
    blocked = false;
    let result;
    try {
      [{result}] = await bounded(chrome.scripting.executeScript({target: {tabId}, func, args}),
        Math.min(15000, Math.max(1, deadline - Date.now())));
    } catch (error) {
      if (error === apiTimeout) return {status: "timeout"};
      // Document can be replaced while the isolated world is being created.
      continue;
    }
    if (result?.status === "ok") return result;
    if (!result || result.status === "pending") {
      pending = true;
      repeats = 0;
      continue;
    }
    // The SPA shell can be complete well before the project or grant table.
    // Give an unrecognized layout ~18 seconds to settle, without accepting it.
    if (mark && result.status === "invalid_data" && geminiStages.has(result.stage)) mark(result.stage);
    if (last !== result.status) repeats = 0;
    last = result.status;
    if (++repeats >= (last === "invalid_data" ? 20 : 4)) return {status: last};
  }
  if (last && repeats) return {status: last};
  return {status: pending ? "timeout" : blocked ? "auth_required" : "network_error"};
}

async function closeInactive(tabId) {
  try {
    const tab = await bounded(chrome.tabs.get(tabId));
    if (!tab.active) await bounded(chrome.tabs.remove(tabId));
  } catch { /* The user closed the temporary tab. */ }
}

export async function collect(source, expected, mark = () => {}) {
  let tabId, owner;
  try {
    if (!await bounded(canRead(source))) return failure;
    if (source.fetchBalance) {
      const controller = new AbortController();
      try {
        return await bounded(source.fetchBalance(controller.signal));
      } finally {
        controller.abort();
      }
    }
    const first = source.verifyUrl || source.url;
    owner = await collectionWindow(bounded);
    const options = {url: first, active: false};
    if (Number.isInteger(owner.windowId)) options.windowId = owner.windowId;
    const opening = chrome.tabs.create(options);
    const tab = await bounded(opening).catch(error => {
      if (error === apiTimeout) opening.then(async late => { await closeInactive(late.id); await owner.release?.(); }, () => {});
      throw error;
    });
    tabId = tab.id;
    if (source.id === "gemini-api-free") return await probe(tabId, first, source.read, [expected, true], mark);
    if (!source.verifyUrl) return await probe(tabId, first, source.read, expected ? [expected] : []);
    const check = () => probe(tabId, first, source.verify, [expected]);
    mark("verify_before");
    const before = await check();
    if (before.status !== "ok") return before;
    if ((await bounded(chrome.tabs.get(tabId))).active) return failure;
    mark("read");
    await bounded(chrome.tabs.update(tabId, {url: source.url}));
    const row = await probe(tabId, source.url, source.read, []);
    if (row.status !== "ok") return row;
    if ((await bounded(chrome.tabs.get(tabId))).active) return failure;
    mark("verify_after");
    await bounded(chrome.tabs.update(tabId, {url: first}));
    const after = await check();
    if (after.status !== "ok") return after;
    if (before.identity !== expected || after.identity !== expected) return {status: "account_mismatch"};
    return {...row, identity: after.identity};
  } catch (error) {
    return error === apiTimeout ? {status: "timeout"} : failure;
  } finally {
    if (tabId !== undefined) await closeInactive(tabId);
    await owner?.release?.();
  }
}

async function badge(error, results, enabled) {
  const problem = error || enabled.some(id => results[id]?.status !== "ok");
  await chrome.action.setBadgeBackgroundColor({color: "#b54708"});
  await chrome.action.setBadgeText({text: problem ? "!" : ""});
  const title = problem ? "订阅额度需要检查" : enabled.length ? "订阅额度已同步" : "订阅额度";
  await chrome.action.setTitle({title: "ChatBrowser · " + title});
}

// One wake covers the earliest hourly reading or retry among permitted sources.
// Each wake checks persisted timestamps; an obsolete alarm cannot repeat a success.
async function armRetry(states, catchUp = false) {
  const now = Date.now();
  const times = states.map(state => retryTime(state, now) ?? hourlyTime(state, now, state.id))
    .filter(when => when !== null);
  if (catchUp) times.push(now + 30000);
  if (times.length) await chrome.alarms.create(retryAlarm, {when: Math.max(now, Math.min(...times))});
  else await chrome.alarms.clear(retryAlarm);
}

async function sync(only) {
  // Restore the next wall-clock alarm even if Chrome discarded it at restart.
  await chrome.alarms.create(alarm, {when: nextRun(Date.now()), periodInMinutes: 1440});
  await recoverWindow(bounded).catch(() => {});
  const storage = chrome.storage.local;
  const {client = crypto.randomUUID(), results = {}, hostFailure} =
    await storage.get(["client", "results", "hostFailure"]);
  // A running record surviving a restart was interrupted. Its provisional
  // retry budget prevents repeated restarts from bypassing the attempt cap.
  for (const state of Object.values(results)) {
    if (state.status === "running") state.status = "browser_error";
  }
  await storage.set({client, results});
  // A failed settings call precedes any provider access. Back off separately,
  // retaining the requested provider if it was a manual refresh.
  if (!only && hostFailure && !due(hostFailure, Date.now())) return armRetry([hostFailure]);
  const target = only ?? (Date.parse(hostFailure?.attempted_at) >= windowStart(Date.now()) ? hostFailure.only : null);
  let sources;
  try {
    ({sources} = await native(client, {op: "settings"}));
  } catch (error) {
    if (error.message === "wrong_profile") throw error;
    const now = Date.now();
    const prior = only && !hostFailure ? results[only] : hostFailure;
    const state = withRetry(prior, {
      status: "host_error", attempted_at: new Date(now).toISOString(), only: target,
    }, Boolean(only), now);
    await storage.set({error: "host_error", hostFailure: state});
    await armRetry([state]);
    return badge(true, {}, []);
  }
  const enabled = sources.map(s => s.id);
  await storage.set({enabled, error: null, hostFailure: null});
  // Keep optional cards visible in the popup. Only granted sources contribute
  // to the badge or publish an observation to the native host.
  const monitored = new Set();
  for (const {id, expected} of sources) {
    const source = providers.find(p => p.id === id);
    if (!source || !await bounded(canRead(source)).catch(() => false)) continue;
    monitored.add(id);
    const previous = results[id];
    // A changed parser can recover a failed layout immediately, once per
    // revision. Never revisit successes, identity failures or revoked access.
    const revised = previous?.status === "invalid_data" &&
      source.readerRevision > (previous.readerRevision ?? 0) && previous.stage !== "record";
    if (target ? target !== id : !revised && !due(previous, Date.now(), id)) continue;
    const prior = !only && target ? hostFailure : revised ? null : previous;
    const now = Date.now();
    const provisional = withRetry(prior, {
      status: "browser_error", attempted_at: new Date(now).toISOString(), last_success_at: previous?.last_success_at ?? null,
    }, Boolean(only), now);
    results[id] = {...provisional, status: "running"};
    // One-shot wake only while collecting. If the service worker is evicted
    // before the receipt, the next worker sees the reserved attempt above.
    await chrome.alarms.create(recoveryAlarm, {when: now + 5 * 60000});
    await storage.set({results});
    let stage = source.verifyUrl ? "verify_before" : "read";
    const result = await collect(source, expected, value => { stage = value; });
    if (!await bounded(canRead(source)).catch(() => false)) {
      // Permission was withdrawn while the tab was loading.
      monitored.delete(id);
      if (previous) results[id] = previous;
      else delete results[id];
      await storage.set({results});
      continue;
    }
    let receipt;
    try {
      receipt = await native(client, {op: "record", id, ...result});
    } catch (error) {
      if (error.message === "wrong_profile") throw error;
      receipt = {status: "host_error", attempted_at: new Date(Date.now()).toISOString(),
        last_success_at: previous?.last_success_at ?? null};
    }
    const {status, attempted_at, last_success_at} = receipt;
    const state = {status, attempted_at, last_success_at};
    if (status !== "ok") state.stage = status === "host_error" || result.status === "ok" ? "record" : stage;
    if (status === "invalid_data" && source.readerRevision) state.readerRevision = source.readerRevision;
    results[id] = withRetry(prior, state, Boolean(only), Date.now());
    await storage.set({results});
    if (status !== "ok") await badge(null, results, [...monitored]);
  }
  const states = [...monitored].map(id => ({...results[id], id}));
  if (states.some(state => state?.status === "host_error")) await storage.set({error: "host_error"});
  // A manual sync can replace an overdue 09:00 alarm before Chrome delivers it.
  // Give untouched providers a single wake; due() still gates every collection.
  const skipped = target && [...monitored].some(id =>
    id !== target && !(Date.parse(results[id]?.attempted_at) >= windowStart(Date.now())));
  await armRetry(states, skipped);
  await badge(null, results, [...monitored]);
}

let running;
export function start(id) {
  if (running) return false;
  running = sync(id).catch(async error => {
    const {results = {}} = await chrome.storage.local.get(["results"]);
    for (const result of Object.values(results)) {
      if (result.status === "running") result.status = "host_error";
    }
    if (error.message === "wrong_profile") await chrome.alarms.clear(retryAlarm);
    await chrome.storage.local.set({results, hostFailure: null,
      error: error.message === "wrong_profile" ? "wrong_profile" : "host_error"});
    await badge(true, {}, []);
  }).finally(async () => {
    try { await chrome.alarms.clear(recoveryAlarm); } finally { running = null; }
  });
  return true;
}

chrome.runtime.onInstalled.addListener(() => start());
chrome.runtime.onStartup.addListener(() => start());
chrome.alarms.onAlarm.addListener(event => {
  if (event.name !== alarm && event.name !== retryAlarm && event.name !== recoveryAlarm) return;
  // A refresh straddling 09:00 should not suppress other due providers.
  if (running) running.then(() => start());
  else start();
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || message?.op !== "refresh") return;
  respond({ok: providers.some(s => s.id === message.id) && start(message.id)});
});
