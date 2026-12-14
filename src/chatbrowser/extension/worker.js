import { azure } from "./azure.js";
import { openai } from "./openai.js";
import { gemini } from "./gemini.js";
import { alarm, due, nextRun } from "./schedule.js";

const providers = [azure, openai, gemini];
const host = "org.chatarch.chatbrowser.credits";
const failure = {status: "browser_error"};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function native(client, message) {
  const response = await chrome.runtime.sendNativeMessage(host, {client, ...message});
  if (!response?.ok) throw new Error(response?.error === "wrong_profile" ? "wrong_profile" : "host_error");
  return response;
}

// Do not request tabs, cookies, sign-in sites or debugging permissions.
// Redirects through SSO may temporarily be outside the granted origins.
async function probe(tabId, url, func, args) {
  let blocked = false, pending = false, last = null, repeats = 0;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    await wait(900);
    const tab = await chrome.tabs.get(tabId);
    if (tab.active) return failure;
    if (tab.status !== "complete") continue;
    if (!tab.url) {
      blocked = true;
      continue;
    }
    if (new URL(tab.url).origin !== new URL(url).origin) continue;
    let result;
    try {
      [{result}] = await chrome.scripting.executeScript({target: {tabId}, func, args});
    } catch {
      // Document can be replaced while the isolated world is being created.
      continue;
    }
    if (result?.status === "ok") return result;
    if (!result || result.status === "pending") {
      pending = true;
      repeats = 0;
      continue;
    }
    // Allow loading skeletons and automatic sign-in a few polls to settle.
    if (last !== result.status) repeats = 0;
    last = result.status;
    if (++repeats >= 4) return {status: last};
  }
  return {status: pending ? "timeout" : blocked ? "auth_required" : "network_error"};
}

export async function collect(source, expected) {
  let tabId;
  try {
    if (source.permission && !await source.canRead()) return failure;
    const first = source.verifyUrl || source.url;
    const tab = await chrome.tabs.create({url: first, active: false});
    tabId = tab.id;
    if (!source.verifyUrl) return await probe(tabId, first, source.read, expected ? [expected] : []);
    const check = () => probe(tabId, first, source.verify, [expected]);
    const before = await check();
    if (before.status !== "ok") return before;
    if ((await chrome.tabs.get(tabId)).active) return failure;
    await chrome.tabs.update(tabId, {url: source.url});
    const row = await probe(tabId, source.url, source.read, []);
    if (row.status !== "ok") return row;
    if ((await chrome.tabs.get(tabId)).active) return failure;
    await chrome.tabs.update(tabId, {url: first});
    const after = await check();
    if (after.status !== "ok") return after;
    if (before.identity !== expected || after.identity !== expected) return {status: "account_mismatch"};
    return {...row, identity: after.identity};
  } catch {
    return failure;
  } finally {
    if (tabId !== undefined) {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (!tab.active) await chrome.tabs.remove(tabId);
      } catch { /* The user closed the temporary tab. */ }
    }
  }
}

async function badge(error, results, enabled) {
  const problem = error || enabled.some(id => results[id]?.status !== "ok");
  await chrome.action.setBadgeBackgroundColor({color: "#b54708"});
  await chrome.action.setBadgeText({text: problem ? "!" : ""});
  const title = problem ? "订阅额度需要检查" : enabled.length ? "订阅额度已同步" : "订阅额度";
  await chrome.action.setTitle({title: "ChatBrowser · " + title});
}

async function sync(only) {
  // Restore the next wall-clock alarm even if Chrome discarded it at restart.
  await chrome.alarms.create(alarm, {when: nextRun(Date.now()), periodInMinutes: 1440});
  const storage = chrome.storage.local;
  const {client = crypto.randomUUID(), results = {}} = await storage.get(["client", "results"]);
  await storage.set({client});
  const {sources} = await native(client, {op: "settings"});
  const enabled = sources.map(s => s.id);
  await storage.set({enabled, error: null});
  // Keep optional cards visible in the popup. Only granted sources contribute
  // to the badge or publish an observation to the native host.
  const monitored = new Set();
  for (const {id, expected} of sources) {
    const source = providers.find(p => p.id === id);
    if (!source || (source.permission && !await source.canRead())) continue;
    monitored.add(id);
    if (only ? only !== id : !due(results[id], Date.now())) continue;
    const previous = results[id];
    results[id] = {...previous, status: "running"};
    await storage.set({results});
    const result = await collect(source, expected);
    if (source.permission && !await source.canRead()) {
      // Permission was withdrawn while the tab was loading.
      monitored.delete(id);
      if (previous) results[id] = previous;
      else delete results[id];
      await storage.set({results});
      continue;
    }
    const {status, attempted_at, last_success_at} = await native(client, {op: "record", id, ...result});
    results[id] = {status, attempted_at, last_success_at};
    await storage.set({results});
    if (status !== "ok") await badge(null, results, [...monitored]);
  }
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
    await chrome.storage.local.set({results, error: error.message === "wrong_profile" ? "wrong_profile" : "host_error"});
    await badge(true, {}, []);
  }).finally(() => { running = null; });
  return true;
}

chrome.runtime.onInstalled.addListener(() => start());
chrome.runtime.onStartup.addListener(() => start());
chrome.alarms.onAlarm.addListener(event => {
  if (event.name !== alarm) return;
  // A refresh straddling 09:00 should not suppress other due providers.
  if (running) running.then(() => start());
  else start();
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || message?.op !== "refresh") return;
  respond({ok: providers.some(s => s.id === message.id) && start(message.id)});
});
