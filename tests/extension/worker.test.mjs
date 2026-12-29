import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {setImmediate as tick} from "node:timers/promises";
import {alarm, due, nextRun, retryAlarm, retryTime, timestamp, withRetry} from "../../src/chatbrowser/extension/schedule.js";
import {azure} from "../../src/chatbrowser/extension/azure.js";
import {openai} from "../../src/chatbrowser/extension/openai.js";
import {gemini} from "../../src/chatbrowser/extension/gemini.js";
import {ultra} from "../../src/chatbrowser/extension/ultra.js";

const events = {};
const regular = {id:11,type:"normal",incognito:false,focused:true};
const on = name => ({addListener: f => {events[name] = f;}});
const expected = "a".repeat(64);
const storage = {}, requests = [], actions = [];
const recoveryAlarm = "chatbrowser-recover";
const fastPoll = (fn,ms) => { if (ms === 900) fn(); };
let current, active = false, results = [], scheduled, retry, recovery;
// Exercise scheduling with synthetic, already-validated Azure readings.
// The real network reader has its own isolated fixtures in azure.test.mjs.
test.beforeEach(t => {
  t.mock.method(azure, "fetchBalance", async () => results.shift());
});
globalThis.chrome = {
  runtime: {
    id: "local", onInstalled: on("install"), onStartup: on("startup"), onMessage: on("message"),
    async sendNativeMessage(host, req) {
      assert.equal(host, "org.chatarch.chatbrowser.credits");
      requests.push(req);
      if (req.op === "settings") return {ok:true,sources:[{id:azure.id},{id:openai.id,expected}]};
      return {ok:true,status:req.status,attempted_at:new Date(Date.now()).toISOString(),last_success_at:null};
    }
  },
  action: {setBadgeText: v => actions.push(v.text), setBadgeBackgroundColor() {}, setTitle() {}},
  alarms: {
    onAlarm:on("alarm"),
    create(name, options) {
      if (name === alarm) scheduled = {name, ...options};
      else if (name === recoveryAlarm) recovery = {name, ...options};
      else {
        assert.equal(name, retryAlarm);
        retry = {name, ...options};
      }
    },
    clear(name) {
      if (name === recoveryAlarm) recovery = undefined;
      else { assert.equal(name, retryAlarm); retry = undefined; }
    },
  },
  storage: {local:{get: () => structuredClone(storage), set: v => Object.assign(storage, structuredClone(v))}},
  windows: {onCreated:on("window"),getAll:async()=>[regular]},
  tabs: {
    create(options) {assert.equal(options.windowId,11);assert.equal(options.active, false); current = options.url; return {id:33};},
    get(id) {assert.equal(id,33); return {status:"complete",url:current,active};},
    update(id, {url}) {assert.equal(id,33); current = url;},
    remove(id) {assert.equal(id,33); current = null;},
  },
  scripting: {executeScript({func,args}) {
    if (func === openai.verify) {
      assert.equal(current,openai.verifyUrl);
      assert.deepEqual(args,[expected]);
    } else if (func === gemini.read || func === ultra.read) {
      assert.equal(current,func===gemini.read ? gemini.url : ultra.url);
      assert.deepEqual(args,func===gemini.read ? [expected,true] : [expected]);
    } else assert.equal(current,func===azure.read ? azure.url : openai.url);
    return [{result:results.shift()}];
  }},
};
const {collect} = await import("../../src/chatbrowser/extension/worker.js");
const ok = {status:"ok",identity:expected};
const row = {status:"ok",balance:{remaining_usd:"100"}};

test("manifest keeps the native host and isolates the two optional Google origins", async () => {
  const path = "../../src/chatbrowser/";
  const manifest = JSON.parse(await readFile(new URL(path+"extension/manifest.json",import.meta.url)));
  assert.equal(manifest.version,"0.2.12");
  const hex = createHash("sha256").update(Buffer.from(manifest.key,"base64")).digest("hex").slice(0,32);
  const id = [...hex].map(c => String.fromCharCode(97+parseInt(c,16))).join("");
  const host = await readFile(new URL(path+"collector.py",import.meta.url),"utf8");
  assert.ok(host.includes("chrome-extension://"+id+"/"));
  assert.deepEqual(manifest.host_permissions,[azure,openai].map(s => new URL(s.url).origin+"/*"));
  assert.deepEqual(manifest.optional_host_permissions,["https://aistudio.google.com/*","https://me.developers.google.com/*"]);
  for (const [index, source] of [gemini,ultra].entries()) {
    assert.deepEqual(source.permission,{origins:[manifest.optional_host_permissions[index]]});
  }
  assert.deepEqual(manifest.permissions,["alarms","storage","scripting","nativeMessaging"]);
});
test("no background permission prompt and no AI Studio tab until access is granted", async t => {
  t.mock.method(globalThis, "setTimeout", fastPoll);
  let allowed = false;
  chrome.permissions = {contains(permission) {
    assert.deepEqual(permission,gemini.permission);
    return allowed;
  }};
  const create = t.mock.method(chrome.tabs,"create");
  assert.deepEqual(await collect(gemini,expected),{status:"browser_error"});
  assert.equal(create.mock.calls.length,0);
  allowed = true;
  const observation = {...ok,quota:{tier:"free",window_days:1,models:[]}};
  results = [observation];
  assert.deepEqual(await collect(gemini,expected),observation);
  assert.equal(create.mock.calls.length,1);
  assert.equal(current,null);
});
test("daily alarm and catch-up schedule use Shanghai 09:00", () => {
  const now = Date.parse("2026-10-02T01:00:00Z");
  assert.equal(timestamp(now),timestamp("2026-10-02T01:00:00Z"));
  assert.match(timestamp(now),/09:00$/);
  assert.equal(timestamp(null),"暂无记录");
  assert.equal(nextRun(now-1),now);
  assert.equal(nextRun(now),now+86400000);
  const last = {attempted_at:"2026-10-01T02:00:00Z",status:"auth_required"};
  assert.equal(due(last,now-1),false);
  assert.equal(due(last,now),true);
  assert.equal(due(null,now),true);
  assert.equal(due({...last,status:"running"},now-1),true);
});
test("first sync, duplicate events, catch-up, manual refresh and error badge", async t => {
  t.mock.method(globalThis, "setTimeout", fastPoll);
  results = [{...ok,...row},ok,row,ok];
  events.install();
  events.startup();
  await tick();
  assert.equal(current,null);
  assert.equal(results.length,0);
  assert.equal(scheduled.when,nextRun(Date.now()));
  assert.equal(scheduled.periodInMinutes,1440);
  assert.deepEqual(requests.map(r=>r.op),["settings","record","record"]);
  assert.equal(requests[2].identity,expected);
  assert.equal(storage.results[openai.id].status,"ok");
  assert.equal(actions.at(-1),"");
  assert.ok(!JSON.stringify(storage).includes("remaining_usd"));
  events.alarm({name:scheduled.name});
  await tick();
  assert.equal(requests.filter(r=>r.op==="record").length,2);
  results = Array(4).fill({status:"auth_required"});
  events.message({op:"refresh",id:azure.id},{id:"local"},r=>assert.ok(r.ok));
  await tick();
  assert.equal(actions.at(-1),"!");
  assert.equal(storage.results[azure.id].status,"auth_required");
  assert.equal(storage.results[openai.id].status,"ok");
  assert.equal(requests.at(-1).client,requests[0].client);
});
test("org change after reading a grant discards the row", async t => {
  t.mock.method(globalThis, "setTimeout", fastPoll);
  results = [ok,row,{...ok,identity:"b".repeat(64)}];
  assert.deepEqual(await collect(openai,expected),{status:"account_mismatch"});
  assert.equal(current,null);
});
test("do not close a user-activated tab", async t => {
  t.mock.method(globalThis, "setTimeout", fastPoll);
  active = true;
  assert.deepEqual(await collect(openai,expected),{status:"browser_error"});
  assert.equal(current,openai.verifyUrl);
  active = false;
});

test("if a daily alarm overlaps a refresh, also collect the other due source", async t => {
  t.mock.method(globalThis, "setTimeout", fastPoll);
  storage.results[openai.id].attempted_at = "2021-01-01T00:00:00Z";
  results = [{...ok,...row},ok,row,ok];
  const from = requests.length;
  events.message({op:"refresh",id:azure.id},{id:"local"},reply=>assert.equal(reply.ok,true));
  events.alarm({name:scheduled.name});
  await tick();
  const records = requests.slice(from).filter(r=>r.op==="record");
  assert.deepEqual(records.map(r=>r.id),[azure.id,openai.id]);
  assert.equal(actions.at(-1),"");
});

test("a native failure clears running and a later launch respects backoff", async t => {
  t.mock.method(globalThis, "setTimeout", fastPoll);
  let now = Date.parse("2026-10-02T02:00:00Z");
  t.mock.method(Date, "now", () => now);
  storage.results = {[openai.id]:{status:"ok",attempted_at:new Date(now).toISOString()}};
  const send = chrome.runtime.sendNativeMessage;
  const stub = t.mock.method(chrome.runtime,"sendNativeMessage",(h,r)=>{
    if (r.op==="record") throw new Error("sensitive debug detail");
    return send(h,r);
  });
  results = [{...ok,...row}];
  events.message({op:"refresh",id:azure.id},{id:"local"},reply=>assert.ok(reply.ok));
  await tick();
  assert.equal(storage.error,"host_error");
  assert.equal(storage.results[azure.id].status,"host_error");
  assert.equal(storage.results[azure.id].stage,"record");
  assert.equal(retry.when, now + 5 * 60000);
  assert.ok(!JSON.stringify(storage).includes("debug"));
  assert.equal(actions.at(-1),"!");
  stub.mock.restore();
  results = [{...ok,...row}];
  events.startup();
  await tick();
  assert.equal(storage.results[azure.id].status,"host_error");
  assert.equal(results.length, 1);
  now = retry.when;
  events.startup();
  await tick();
  assert.equal(storage.error,null);
  assert.equal(storage.results[azure.id].status,"ok");
  assert.equal(retry, undefined);
  assert.equal(actions.at(-1),"");
});

test("ungranted Gemini skips startup and daily writes, refreshes on grant and preserves observations on revocation", async t => {
  t.mock.method(globalThis, "setTimeout", fastPoll);
  const sources = [{id:gemini.id,expected}, {id:azure.id}, {id:openai.id,expected}];
  const records = [];
  const stamp = new Date().toISOString();
  t.mock.method(chrome.runtime, "sendNativeMessage", (_, request) => {
    if (request.op === "settings") return {ok:true,sources};
    records.push(request);
    return {ok:true,status:request.status,attempted_at:stamp,last_success_at:stamp};
  });
  let allowed = false;
  chrome.permissions = {contains:() => allowed};
  const create = t.mock.method(chrome.tabs, "create");
  storage.results = {};
  results = [{...ok,...row},ok,row,ok];
  events.startup();
  await tick();
  assert.deepEqual(storage.enabled,sources.map(s => s.id));
  assert.equal(storage.results[gemini.id],undefined);
  assert.deepEqual(records.map(r=>r.id),[azure.id,openai.id]);
  assert.ok(!create.mock.calls.some(call=>call.arguments[0].url===gemini.url));
  assert.equal(actions.at(-1),"");

  const previous = {status:"browser_error",attempted_at:stamp,last_success_at:"2020-01-01T00:00:00Z"};
  storage.results[gemini.id] = {...previous};
  events.alarm({name:scheduled.name});
  await tick();
  assert.equal(actions.at(-1),"");
  assert.deepEqual(storage.results[gemini.id],previous);
  assert.equal(records.length,2);

  allowed = true;
  const observation = {...ok,quota:{tier:"free",window_days:1,models:[{name:"Gemini 4",rpm:[0,5],tpm:null,rpd:null}]}};
  results = [observation];
  events.message({op:"refresh",id:gemini.id},{id:"local"},r=>assert.ok(r.ok));
  await tick();
  assert.equal(records.at(-1).id,gemini.id);
  assert.deepEqual(records.at(-1).quota,observation.quota);
  assert.deepEqual(storage.results[gemini.id],{status:"ok",attempted_at:stamp,last_success_at:stamp});

  allowed = false;
  const old = {status:"ok",attempted_at:"2020-01-01T00:00:00Z",last_success_at:"2020-01-01T00:00:00Z"};
  storage.results[gemini.id] = {...old};
  storage.results[azure.id] = {...old};
  results = Array(4).fill({status:"auth_required"});
  events.alarm({name:scheduled.name});
  await tick();
  assert.deepEqual(records.map(r=>r.id),[azure.id,openai.id,gemini.id,azure.id]);
  assert.deepEqual(storage.results[gemini.id],old);
  assert.equal(actions.at(-1),"!");

  allowed = true;
  t.mock.method(chrome.scripting, "executeScript", () => {
    allowed = false;
    return [{result:observation}];
  });
  events.message({op:"refresh",id:gemini.id},{id:"local"},r=>assert.ok(r.ok));
  await tick();
  assert.equal(records.length,4);
  assert.deepEqual(storage.results[gemini.id],old);
  assert.equal(actions.at(-1),"!");
});

test("the two Google origins are checked independently and never store grant details in Chrome", async t => {
  t.mock.method(globalThis, "setTimeout", fastPoll);
  const records = [];
  const sources = [gemini,ultra].map(({id})=>({id,expected}));
  t.mock.method(chrome.runtime,"sendNativeMessage",(_,message)=>{
    if (message.op==="settings") return {ok:true,sources};
    records.push(message);
    return {ok:true,status:"ok",attempted_at:new Date().toISOString(),last_success_at:null};
  });
  const tabs = t.mock.method(chrome.tabs,"create");
  for (const granted of [gemini,ultra]) {
    chrome.permissions = {contains:permission=>permission===granted.permission};
    storage.results = {};
    results = [granted===ultra ? {...ok,grant:{monthly_usd:40}} : {...ok,quota:{tier:"free"}}];
    events.startup();
    await tick();
    assert.equal(records.at(-1).id,granted.id);
    assert.deepEqual(storage.enabled,[gemini.id,ultra.id]);
    assert.deepEqual(Object.keys(storage.results),[granted.id]);
    assert.equal(actions.at(-1),"");
    assert.ok(!JSON.stringify(storage).includes("monthly_usd"));
  }
  assert.deepEqual(tabs.mock.calls.map(c=>c.arguments[0].url),[gemini.url,"https://me.developers.google.com/benefits"]);
  assert.equal(records.length,2);
});

const minute = 60000;
const morning = Date.parse("2026-10-02T01:00:00Z");
const failed = (status, now) => ({status, attempted_at:new Date(now).toISOString(),last_success_at:null});
const shell = () => Array(20).fill({status:"invalid_data"});

test("only transient failures retry, coalescing missed alarms and stopping at the next 09:00", () => {
  for (const status of ["ok","auth_required","permission_required","not_free","account_mismatch","wrong_profile"]) {
    const state = withRetry(null, failed(status, morning), false, morning);
    assert.equal(retryTime(state, morning), null);
    assert.equal(due(state, morning + 180 * minute), false);
  }
  for (const status of ["timeout","network_error","browser_error","invalid_data","host_error"]) {
    const first = withRetry(null, failed(status, morning), false, morning);
    assert.equal(first.retry_at, morning + 5 * minute);
    assert.equal(due(first, first.retry_at - 1), false);
    assert.equal(due(first, first.retry_at), true);
    const delayed = morning + 2 * 60 * minute;
    const after = withRetry(first, failed(status, delayed), false, delayed);
    assert.equal(retryTime(after, delayed), null);
    assert.equal(due(after, nextRun(morning) - 1), false);
    assert.equal(due(after, nextRun(morning)), true);
    const late = morning - minute;
    assert.equal(withRetry(null, failed(status,late), true, late).retry_at, undefined);
  }
});

test("an empty grant result requires the same project before and after collection", async t => {
  t.mock.method(globalThis, "setTimeout", fastPoll);
  const empty = {status:"ok", balance:{observed_on:"2026-12-29", no_grants:true}};
  results = [ok, empty, empty, ok];
  assert.deepEqual(await collect(openai,expected), {...empty, identity:expected});
  results = [ok, empty, row, ok];
  assert.deepEqual(await collect(openai,expected), {...row, identity:expected});
  results = [ok, empty, empty, {...ok,identity:"b".repeat(64)}];
  assert.deepEqual(await collect(openai,expected), {status:"account_mismatch"});
});

test("wait for slow DOM hydration but keep both identity checks and a finite deadline", async t => {
  let now = morning;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (fn, ms) => { if (ms === 900) { now += ms; fn(); } });
  const phases = [];
  const transient = shell().slice(0, 12);
  results = [...transient, ok, ...transient, row, ...transient, ok];
  assert.deepEqual(await collect(openai,expected,stage=>phases.push(stage)), {...row,identity:expected});
  assert.deepEqual(phases, ["verify_before","read","verify_after"]);
  results = [...Array(55).fill({status:"pending"}), {...row,...ok}];
  assert.deepEqual(await collect({...azure,fetchBalance:null}), {...row,...ok});
  const start = now;
  results = [];
  assert.deepEqual(await collect({...azure,fetchBalance:null}), {status:"timeout"});
  assert.equal(now - start, 90000);
  assert.equal(current, null);
});

test("retry only the failed source at +5 and +30 minutes; manual retries cannot renew the budget", async t => {
  let now = morning;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", fastPoll);
  storage.results = {};
  const begin = requests.length;
  results = [{...ok,...row}, ok, ...shell()];
  events.alarm({name:alarm});
  await tick();
  assert.equal(storage.results[azure.id].status, "ok");
  assert.equal(storage.results[openai.id].stage, "read");
  assert.deepEqual(retry, {name:retryAlarm, when:morning+5*minute});
  const first = retry.when;
  retry = undefined; // Chrome discarded the one-shot alarm on restart.
  now += minute;
  events.startup();
  await tick();
  assert.equal(retry.when, first);
  now = first;
  results = [...shell()];
  events.alarm({name:retryAlarm});
  await tick();
  assert.equal(storage.results[openai.id].stage, "verify_before");
  assert.deepEqual(retry, {name:retryAlarm, when:morning+30*minute});
  now = retry.when;
  results = [ok, row, ...shell()];
  events.alarm({name:retryAlarm});
  await tick();
  assert.equal(storage.results[openai.id].stage, "verify_after");
  assert.equal(storage.results[openai.id].retries, 2);
  assert.equal(retry, undefined);
  now += minute;
  results = [...shell()];
  events.message({op:"refresh",id:openai.id},{id:"local"},r=>assert.ok(r.ok));
  await tick();
  assert.equal(retry, undefined);
  events.alarm({name:retryAlarm});
  await tick();
  const records = requests.slice(begin).filter(r => r.op === "record");
  assert.deepEqual(records.map(r => r.id), [azure.id,openai.id,openai.id,openai.id,openai.id]);
  for (const msg of records.slice(1)) {
    assert.equal(msg.status,"invalid_data");
    assert.deepEqual(Object.keys(msg).sort(), ["client","id","op","status"]);
  }
  assert.ok(!JSON.stringify(storage).includes("remaining_usd"));
  now = nextRun(now);
  results = [{...ok,...row},...shell()];
  events.alarm({name:alarm});
  await tick();
  assert.equal(retry.when, now+5*minute);
  results = [ok,row,ok];
  events.message({op:"refresh",id:openai.id},{id:"local"},r=>assert.ok(r.ok));
  await tick();
  assert.equal(storage.results[openai.id].status, "ok");
  assert.equal(storage.results[openai.id].stage, undefined);
  assert.equal(retry, undefined);
});

test("settings outages retry a requested source only and never loop on wrong profile", async t => {
  let now = morning;
  t.mock.method(Date,"now",()=>now);
  t.mock.method(globalThis, "setTimeout", fastPoll);
  storage.results = {[azure.id]:failed("ok",now), [openai.id]:failed("ok",now)};
  const offline = t.mock.method(chrome.runtime,"sendNativeMessage",()=>{throw new Error("private detail");});
  events.message({op:"refresh",id:azure.id},{id:"local"},r=>assert.ok(r.ok));
  await tick();
  assert.equal(retry.when, now+5*minute);
  events.startup();
  await tick();
  assert.equal(offline.mock.calls.length, 1);
  assert.ok(!JSON.stringify(storage).includes("private detail"));
  now = retry.when;
  events.alarm({name:retryAlarm});
  await tick();
  assert.equal(retry.when, morning+30*minute);
  offline.mock.restore();
  const begin = requests.length;
  now = retry.when;
  results = [{...ok,...row}];
  events.alarm({name:retryAlarm});
  await tick();
  assert.deepEqual(requests.slice(begin).filter(r => r.op === "record").map(r => r.id), [azure.id]);
  assert.equal(storage.error, null);
  assert.equal(retry, undefined);
  t.mock.method(chrome.runtime,"sendNativeMessage",()=>({ok:false,error:"wrong_profile"}));
  events.startup();
  await tick();
  assert.equal(storage.error,"wrong_profile");
  assert.equal(retry, undefined);
});

test("revoking permission cancels a scheduled source retry without overwriting its observation", async t => {
  let now = morning;
  t.mock.method(Date,"now",()=>now);
  t.mock.method(globalThis, "setTimeout", fastPoll);
  let allowed = true;
  chrome.permissions = {contains:()=>allowed};
  storage.results = {};
  const records = [];
  t.mock.method(chrome.runtime,"sendNativeMessage",(_,msg)=>{
    if (msg.op === "settings") return {ok:true,sources:[{id:gemini.id,expected}]};
    records.push(msg.id);
    return {ok:true, ...failed(msg.status,now)};
  });
  results = shell();
  events.startup();
  await tick();
  const saved = storage.results[gemini.id];
  assert.equal(retry.when, now+5*minute);
  allowed = false;
  now = retry.when;
  events.alarm({name:retryAlarm});
  await tick();
  assert.equal(retry, undefined);
  assert.deepEqual(records,[gemini.id]);
  assert.deepEqual(storage.results[gemini.id],saved);
});

test("a +30 minute retry that would cross the daily boundary is not moved earlier", () => {
  const first = morning - 16 * minute;
  const state = withRetry(null, failed("timeout", first), false, first);
  const next = withRetry(state, failed("timeout", state.retry_at), false, state.retry_at);
  assert.equal(next.retries, 1);
  assert.equal(next.retry_at, undefined);
  assert.equal(retryTime(next, state.retry_at), null);
  assert.equal(due(next, morning-1), false);
  assert.equal(due(next, morning), true);
});

test("an interrupted worker cannot replay a spent retry or leave the popup blocked", async t => {
  const now = morning + 31 * minute;
  t.mock.method(Date,"now",()=>now);
  t.mock.method(globalThis, "setTimeout", fastPoll);
  storage.results = {
    [azure.id]: {...failed("running", now), retries:2},
    [openai.id]:failed("ok",morning)
  };
  const from = requests.length;
  events.startup();
  await tick();
  assert.equal(storage.results[azure.id].status, "browser_error");
  assert.equal(retry, undefined);
  assert.equal(requests.slice(from).filter(r=>r.op === "record").length, 0);
});

test("native validation failures carry a safe phase and independent sources still complete", async t => {
  let now = morning;
  t.mock.method(Date,"now",()=>now);
  t.mock.method(globalThis, "setTimeout", fastPoll);
  storage.results = {};
  const send = chrome.runtime.sendNativeMessage;
  t.mock.method(chrome.runtime,"sendNativeMessage",(_,msg)=>{
    if (msg.id === azure.id) return {ok:true,...failed("invalid_data",now)};
    return send(_,msg);
  });
  results = [{...ok,...row},ok,row,ok];
  events.startup();
  await tick();
  assert.equal(storage.results[azure.id].status, "invalid_data");
  assert.equal(storage.results[azure.id].stage, "record");
  assert.equal(storage.results[openai.id].status, "ok");
  assert.equal(retry.when, now + 5 * minute);
});

test("manual refresh after sleep cannot suppress another provider's overdue daily run", async t => {
  let now = morning + 8 * minute;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", fastPoll);
  storage.results = {[azure.id]:failed("ok", morning-1),[openai.id]:failed("ok", morning-1)};
  const from = requests.length;
  results = [{...ok, ...row},ok,row,ok];
  events.message({op:"refresh",id:azure.id},{id:"local"},r=>assert.ok(r.ok));
  await tick();
  assert.equal(scheduled.when,nextRun(now));
  assert.equal(retry.when,now+30000);
  assert.equal(recovery,undefined);
  now = retry.when;
  events.alarm({name:retryAlarm});
  await tick();
  events.alarm({name:alarm});
  await tick();
  assert.deepEqual(requests.slice(from).filter(r=>r.op==="record").map(r=>r.id),[azure.id,openai.id]);
  assert.equal(retry,undefined);
  assert.equal(recovery,undefined);
});

test("a one-shot wake after eviction recovers only the interrupted source, with no popup", async t => {
  const now = morning + 5 * minute;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", fastPoll);
  storage.results = {
    [azure.id]:{...withRetry(null,failed("browser_error",morning),false,morning),status:"running"},
    [openai.id]:failed("ok",morning),
  };
  const from = requests.length;
  results = [{...ok, ...row}];
  events.alarm({name:recoveryAlarm});
  await tick();
  assert.deepEqual(requests.slice(from).filter(r=>r.op==="record").map(r=>r.id),[azure.id]);
  assert.equal(storage.results[azure.id].retries,1);
  assert.equal(retry,undefined);
  assert.equal(recovery,undefined);
});

// Poll delays run immediately. Leave outstanding API timers observable so
// each test can fire just the one that belongs to the stalled operation.
function deadlines(t) {
  const timers = new Map();
  t.mock.method(globalThis,"setTimeout",(fn,ms)=>{
    if (ms === 900) fn();
    else timers.set(fn,ms);
    return fn;
  });
  t.mock.method(globalThis,"clearTimeout",fn=>timers.delete(fn));
  return () => {
    assert.deepEqual([...timers.values()],[15000]);
    timers.keys().next().value();
  };
}

test("a stalled balance fetch is aborted, cannot open a tab or replace the next result", async t => {
  const timeout = deadlines(t);
  t.mock.method(Date,"now",()=>morning);
  storage.results = {};
  let release, signal;
  const create = t.mock.method(chrome.tabs,"create");
  azure.fetchBalance.mock.mockImplementation(s => {
    signal = s;
    return new Promise(resolve=>{release=resolve;});
  });
  results = [ok,row,ok];
  events.startup();
  await tick();
  assert.equal(storage.results[azure.id].status,"running");
  assert.deepEqual(recovery,{name:recoveryAlarm,when:morning + 5 * minute});
  timeout();
  await tick();
  assert.equal(current,null);
  assert.equal(storage.results[azure.id].status,"timeout");
  assert.equal(storage.results[openai.id].status,"ok");
  assert.equal(recovery,undefined);
  assert.equal(retry.when,morning+5*minute);
  assert.ok(signal.aborted);
  assert.deepEqual(create.mock.calls.map(call => call.arguments[0].url), [openai.verifyUrl]);
  release({...ok,...row});
  await tick();
  assert.equal(storage.results[azure.id].status,"timeout");
});

test("a native settings request that never replies releases the manual control", async t => {
  const timeout = deadlines(t);
  t.mock.method(Date,"now",()=>morning);
  storage.results = {[azure.id]:failed("ok",morning),[openai.id]:failed("ok",morning)};
  const offline = t.mock.method(chrome.runtime,"sendNativeMessage",()=>new Promise(()=>{}));
  events.startup();
  await tick();
  timeout();
  await tick();
  assert.equal(storage.error,"host_error");
  assert.equal(retry.when,morning+5*minute);
  offline.mock.restore();
  results = [{...ok,...row}];
  events.message({op:"refresh",id:azure.id},{id:"local"},r=>assert.ok(r.ok));
  await tick();
  assert.equal(storage.results[azure.id].status,"ok");
  assert.equal(retry,undefined);
});

test("a revised parser rechecks only incompatible data once, with no popup", async t => {
  t.mock.method(globalThis, "setTimeout", fastPoll);
  const attempted_at = new Date().toISOString();
  const records = [];
  t.mock.method(chrome.runtime, "sendNativeMessage", (_, req) => {
    if (req.op === "settings") return {ok:true,sources:[{id:gemini.id,expected}]};
    records.push(req.id);
    return {ok:true, status:req.status, attempted_at, last_success_at:null};
  });
  chrome.permissions = {contains:()=>true};
  storage.hostFailure = null;
  for (const status of ["ok","account_mismatch","auth_required","not_free","invalid_data"]) {
    storage.results = {[gemini.id]:{status,attempted_at,retries:2}};
    results = Array(20).fill({status:"invalid_data", stage:"header"});
    events.install();
    await tick();
  }
  assert.equal(storage.results[gemini.id].readerRevision,gemini.readerRevision);
  events.startup();
  await tick();
  assert.deepEqual(records,[gemini.id]);
});

function googleSchedule(t, sources, now, permitted = () => true) {
  t.mock.method(Date, "now", now);
  t.mock.method(globalThis, "setTimeout", fastPoll);
  chrome.permissions = {contains:permitted};
  const records = [];
  storage.results = {};
  storage.hostFailure = null;
  t.mock.method(chrome.runtime, "sendNativeMessage", (_, msg) => {
    if (msg.op === "settings") return {ok:true,sources:sources.map(({id}) => ({id,expected}))};
    records.push(msg.id);
    return {ok:true, ...failed(msg.status, now())};
  });
  return records;
}

test("only authorized free-tier quotas refresh hourly, even across restarts and missed alarms", async t => {
  let now = morning;
  let granted = true;
  const records = googleSchedule(t, [azure, openai, gemini, ultra], () => now,
    permission => permission !== gemini.permission || granted);
  results = [{...ok,...row},ok,row,ok,ok,ok];
  events.startup();
  await tick();
  assert.deepEqual(records,[azure.id,openai.id,gemini.id,ultra.id]);
  const first = morning + 60 * minute;
  assert.deepEqual(retry, {name:retryAlarm,when:first});
  retry = undefined;
  now = first-1;
  events.startup();
  await tick();
  assert.equal(retry.when, first);
  now = first;
  results = [ok];
  events.alarm({name:retryAlarm});
  await tick();
  events.alarm({name:retryAlarm});
  await tick();
  assert.deepEqual(records.slice(4),[gemini.id]);
  now += 183 * minute;
  results = [ok];
  events.startup();
  await tick();
  assert.deepEqual(records.slice(4),[gemini.id,gemini.id]);
  assert.equal(retry.when, now + 60 * minute);
  const saved = storage.results[gemini.id];
  granted = false;
  now = retry.when;
  events.alarm({name:retryAlarm});
  await tick();
  assert.equal(records.length,6);
  assert.deepEqual(storage.results[gemini.id],saved);
  assert.equal(retry,undefined);
  assert.equal(scheduled.when,nextRun(now));
});

test("availability redirects and failed monthly benefits recover hourly without new rapid retries", async t => {
  let now = morning;
  const records = googleSchedule(t,[gemini,ultra], () => now);
  for (const minutes of [5,30,90,150]) {
    results = [...Array(4).fill({status:"availability_redirect"}), ...shell()];
    events.alarm({name:retryAlarm});
    await tick();
    assert.equal(storage.results[gemini.id].status, "availability_redirect");
    assert.equal(storage.results[ultra.id].status,"invalid_data");
    assert.equal(retry.when,morning + minutes * minute);
    now = retry.when;
  }
  results = [ok,ok];
  events.alarm({name:retryAlarm});
  await tick();
  assert.deepEqual(records,Array(5).fill([gemini.id,ultra.id]).flat());
  assert.equal(retry.when, now + 60 * minute);
  now = retry.when;
  results = Array(4).fill({status:"account_mismatch"});
  events.alarm({name:retryAlarm});
  await tick();
  assert.equal(records.length,11);
  assert.equal(records.at(-1),gemini.id);
  assert.equal(retry,undefined);
});

test("daily wake supersedes hourly checks; authentication and project errors wait for it", () => {
  for (const id of [gemini.id,ultra.id]) {
    for (const status of ["auth_required","account_mismatch","not_free","permission_required","wrong_profile"]) {
      assert.equal(due({...failed(status,morning),retries:2},morning+4*60*minute,id),false);
    }
    const late = {...failed("network_error",morning-40*minute),retries:2};
    assert.equal(due(late,morning-1,id),false);
    assert.equal(due(late,morning,id),true);
  }
  const early = failed("ok",morning-30*minute);
  assert.equal(due(early,morning-1,gemini.id),false);
  assert.equal(due(early,morning,gemini.id),true);
});

test("a reader upgrade refreshes both invalid Google pages once and keeps the next hourly wake", async t => {
  const records = googleSchedule(t,[gemini,ultra], () => morning);
  for (const source of [gemini,ultra]) {
    storage.results[source.id] = {...failed("invalid_data",morning), stage:"read",
      readerRevision: source.readerRevision-1, retries:2};
  }
  results = [ok,ok];
  events.install();
  await tick();
  events.startup();
  await tick();
  assert.deepEqual(records,[gemini.id,ultra.id]);
  assert.ok(records.every(id => storage.results[id].status === "ok"));
  assert.equal(retry.when,morning + 60 * minute);
});

test("Azure never needs a window or tab, including when a direct read fails", async t => {
  const enumerate = t.mock.fn(() => { throw Error("no windows"); });
  const create = t.mock.method(chrome.tabs, "create");
  const old = chrome.windows;
  chrome.windows = {getAll: enumerate};
  try {
    for (const result of [{...ok,...row}, {status:"auth_required"}, {status:"invalid_data"}, {status:"network_error"}]) {
      results = [result];
      assert.deepEqual(await collect(azure),result);
      assert.equal(enumerate.mock.callCount(),0);
      assert.equal(create.mock.callCount(),0);
    }
  } finally {
    chrome.windows = old;
  }
});

test("windowless daily sync still reads Azure, defers DOM and does not advance old timestamps", async t => {
  t.mock.method(globalThis,"setTimeout",fastPoll);
  t.mock.method(Date,"now",()=>morning);
  storage.hostFailure = null;
  storage.waitingForWindow = [];
  const before = failed("ok",morning-86400000);
  storage.results = {[openai.id]:before};
  const windows = t.mock.method(chrome.windows,"getAll",async()=>[]);
  const create = t.mock.method(chrome.tabs,"create");
  const from = requests.length;
  const records = () => requests.slice(from).filter(req=>req.op==="record").map(req=>req.id);
  results = [{...ok,...row},ok,row,ok];
  events.startup();
  await tick();
  assert.deepEqual(records(),[azure.id]);
  assert.deepEqual(storage.results[openai.id],before);
  assert.deepEqual(storage.waitingForWindow,[openai.id]);
  assert.equal(create.mock.callCount(),0);
  assert.equal(retry,undefined);
  assert.equal(recovery,undefined);
  events.window({...regular,incognito:true});
  events.window({...regular,type:"popup"});
  await tick();
  assert.equal(windows.mock.callCount(),1);
  windows.mock.mockImplementation(async()=>[regular]);
  events.window(regular);
  events.window(regular);
  events.startup();
  await tick();
  assert.deepEqual(records(),[azure.id,openai.id]);
  assert.equal(create.mock.callCount(),1);
  assert.deepEqual(create.mock.calls[0].arguments[0],{windowId:regular.id,active:false,url:openai.verifyUrl});
  assert.deepEqual(storage.waitingForWindow,[]);
});

test("deferred hourly or retry alarms never re-arm themselves at the current instant", async t => {
  const now = morning+62*minute;
  t.mock.method(Date,"now",()=>now);
  t.mock.method(globalThis,"setTimeout",fastPoll);
  chrome.permissions={contains:()=>true};
  const windows=t.mock.method(chrome.windows,"getAll",async()=>[]);
  const before={
    [gemini.id]:failed("ok",morning),
    [ultra.id]:withRetry(null,failed("network_error",morning),false,morning),
  };
  storage.results=structuredClone(before);
  storage.waitingForWindow=[];
  const records=[];
  t.mock.method(chrome.runtime,"sendNativeMessage",(_,req)=>{
    if(req.op==="settings") return {ok:true,sources:[{id:gemini.id,expected},{id:ultra.id,expected}]};
    records.push(req.id);
    return {ok:true,status:"ok",attempted_at:new Date(now).toISOString(),last_success_at:new Date(now).toISOString()};
  });
  events.alarm({name:retryAlarm});
  await tick();
  assert.deepEqual(storage.results,before);
  assert.deepEqual(storage.waitingForWindow,[gemini.id,ultra.id]);
  assert.deepEqual(records,[]);
  assert.equal(retry,undefined);
  assert.equal(recovery,undefined);
  windows.mock.mockImplementation(async()=>[regular]);
  results=[ok,ok];
  events.startup();
  await tick();
  assert.deepEqual(records,[gemini.id,ultra.id]);
  assert.deepEqual(storage.waitingForWindow,[]);
  assert.equal(retry.when,now+60*minute);
});

test("an opening that races a stale empty window enumeration still catches up once", async t => {
  t.mock.method(Date,"now",()=>morning);
  t.mock.method(globalThis,"setTimeout",fastPoll);
  storage.results={[azure.id]:failed("ok",morning)};
  let first=true;
  t.mock.method(chrome.windows,"getAll",async()=>{
    if(!first) return [regular];
    first=false;
    events.window(regular);
    events.window(regular);
    return [];
  });
  const from=requests.length;
  results=[ok,row,ok];
  events.startup();
  await tick();
  assert.deepEqual(requests.slice(from).filter(req=>req.op==="record").map(req=>req.id),[openai.id]);
  assert.deepEqual(storage.waitingForWindow,[]);
});

test("closing the last eligible window restores its receipt and never retries without a windowId", async t => {
  t.mock.method(Date,"now",()=>morning);
  const before={[azure.id]:failed("ok",morning),[openai.id]:failed("ok",morning-1)};
  storage.results=structuredClone(before);
  let closed=false;
  t.mock.method(chrome.windows,"getAll",async()=>closed?[]:[regular]);
  const create=t.mock.method(chrome.tabs,"create",async()=>{closed=true; throw Error("closed");});
  const from=requests.length;
  events.startup();
  await tick();
  assert.deepEqual(requests.slice(from).map(req=>req.op),["settings"]);
  assert.deepEqual(storage.results,before);
  assert.deepEqual(storage.waitingForWindow,[openai.id]);
  assert.equal(create.mock.callCount(),1);
  assert.equal(create.mock.calls[0].arguments[0].windowId,11);
  assert.equal(retry,undefined);
});
