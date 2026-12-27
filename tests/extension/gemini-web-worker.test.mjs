import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {setImmediate as tick} from "node:timers/promises";
import {readUsage} from "../../src/chatbrowser/gemini_web_extension/reader.js";

const root = new URL("../../src/chatbrowser/gemini_web_extension/",import.meta.url);
const source = await readFile(new URL("worker.js",root),"utf8");
// The installer places the shared window helper next to the reader.
const moduleText = source.replace('"./reader.js"', JSON.stringify(new URL("reader.js",root).href))
  .replace('"./window.js"', JSON.stringify(new URL("../extension/window.js",root).href));
const expected = "f".repeat(64);
const alarm = "gemini-web-update";
const url = "https://gemini.google.com/usage";
const start = Date.parse("2026-12-26T12:30:00Z");
const minute = 60_000;
const iso = time => new Date(time).toISOString().replace(".000Z","Z");
const usage = {
  "5h":{used_percent:5,reset_at:null},
  weekly:{used_percent:2, reset_at:iso(start+6*60*minute)},
};
const ok = {status:"ok",identity:expected,usage};
let sequence = 0;
const regular = {id:11,type:"normal",incognito:false,focused:true};

async function browser(t) {
  const events = {};
  const on = name => ({addListener: callback => {events[name] = callback;}});
  const local = {}, session = {}, tabs = new Map(), timers = new Map();
  const state = {now:start, events, local, session, tabs, timers, requests:[], calls:[], actions:[], opened:[], reading:ok};
  const store = data => ({
    get:async () => structuredClone(data),
    set:async updates => Object.assign(data,structuredClone(updates)),
    remove:async key => {delete data[key];},
  });
  const prefix = "chrome-extension://gemini-test/";
  const host = "org.chatarch.chatbrowser.gemini_web";
  t.mock.method(Date,"now",()=>state.now);
  t.mock.method(globalThis,"setTimeout",(fn,ms)=>{
    if (ms === 1000) { state.now+=ms; fn(); }
    else timers.set(fn,ms);
    return fn;
  });
  t.mock.method(globalThis,"clearTimeout",fn=>timers.delete(fn));
  globalThis.chrome = {
    runtime:{
      id:"gemini-test",getURL:path=>prefix+path,
      onInstalled:on("install"),onStartup:on("startup"),onMessage:on("message"),
      async sendNativeMessage(name,req) {
        assert.equal(name,host);
        state.requests.push(req);
        if (state.fail) return {ok:false,error:state.fail};
        if (req.op === "settings") return {ok:true,expected:state.expected ?? expected};
        return {ok:true,status:req.status,attempted_at:iso(state.now),
          last_success_at:req.status==="ok" ? iso(state.now) : null};
      },
    },
    alarms:{
      onAlarm:on("alarm"),
      async create(name,config) {
        assert.equal(name,alarm);
        state.wake={name,scheduledTime:config.when,periodInMinutes:config.periodInMinutes};
      },
      async get(name){return name===alarm ? state.wake : undefined;},
      async clear(name){if(name===alarm) delete state.wake;},
    },
    action:{setBadgeBackgroundColor() {},setBadgeText(opts){state.actions.push(opts.text);}},
    storage:{local:store(local),session:store(session),onChanged:on("storage")},
    windows:{
      onCreated:on("window"),
      getAll:async()=>state.empty ? [] : [regular],
    },
    tabs:{
      onActivated:on("activate"),
      async create(opts) {
        state.opened.push(opts);
        const tab={id:21,status:"complete",...opts};
        tabs.set(21,tab);
        return tab;
      },
      async get(id) {
        if (!tabs.has(id)) throw new Error("closed");
        return tabs.get(id);
      },
      async remove(id){tabs.delete(id);},
    },
    scripting:{
      async executeScript(settings) {
        state.calls.push(settings);
        return [{result:state.read ? await state.read() : state.reading}];
      },
    },
  };
  const moduleUrl = "data:text/javascript;base64,"+Buffer.from(moduleText).toString("base64");
  await import(moduleUrl+"#"+ ++sequence);
  state.manual = (id=chrome.runtime.id) => {
    let reply;
    events.message({op:"refresh"},{id},message=>{reply=message;});
    return reply?.ok;
  };
  state.wakeAt = async time => {state.now=time;events.alarm({name:alarm});await tick();};
  return state;
}

test("minimal manifest, uniform host binding, bounded projection and single flight", async t => {
  const manifest=JSON.parse(await readFile(new URL("manifest.json",root),"utf8"));
  assert.equal(manifest.version,"0.1.1");
  assert.deepEqual(manifest.permissions.slice().sort(),["alarms","nativeMessaging","scripting","storage"]);
  assert.deepEqual(manifest.host_permissions,["https://gemini.google.com/*"]);
  assert.equal(manifest.optional_host_permissions,undefined);
  assert.deepEqual(manifest.background,{service_worker:"worker.js",type:"module"});
  const s=await browser(t);
  s.reading={...ok,profile:"private",usage:{...usage,text:"private","5h":{...usage["5h"],email:"private"}}};
  s.events.install();
  s.events.startup();
  assert.equal(s.manual("untrusted"),undefined);
  assert.equal(s.manual(),false);
  await tick();
  const client=s.local.client;
  assert.match(client,/^[a-f0-9-]{36}$/);
  assert.deepEqual(s.requests,[{op:"settings",client},{op:"record",client,...ok}]);
  assert.deepEqual(s.opened,[{windowId:11,active:false,url}]);
  assert.deepEqual(s.calls,[{target:{tabId:21},func:readUsage,args:[expected]}]);
  assert.equal(s.tabs.size,0);
  assert.deepEqual(s.session,{});
  assert.equal(s.local.state.status,"ok");
  assert.equal(s.local.state.last_success_at,iso(s.now));
  assert.doesNotMatch(JSON.stringify(s.local),/identity|ffff|private|usage|used_percent/);
  assert.deepEqual(s.wake,{name:alarm,scheduledTime:s.now+30*minute,periodInMinutes:30});
  s.events.alarm({name:"unrelated"});
  await s.wakeAt(s.now+minute);
  assert.equal(s.requests.length,2);
  assert.equal(s.manual(),true);
  await tick();
  assert.deepEqual(s.requests.slice(2),s.requests.slice(0,2));
});

test("startup restores a missed alarm, updates after reset and coalesces sleep", async t => {
  const s=await browser(t);
  const reset=start+9*minute;
  s.reading={...ok,usage:{...usage,"5h":{...usage["5h"],reset_at:iso(reset)}}};
  s.events.startup();
  await tick();
  assert.equal(s.wake.scheduledTime,reset+minute);
  delete s.wake;
  s.events.startup();
  await tick();
  assert.equal(s.wake.scheduledTime,reset+minute);
  assert.equal(s.opened.length,1);
  s.reading=ok;
  await s.wakeAt(reset+minute);
  assert.equal(s.opened.length,2);
  assert.equal(s.wake.scheduledTime,s.now+30*minute);
  s.now+=3*60*minute;
  s.events.startup();
  await tick();
  s.events.startup();
  await tick();
  assert.equal(s.opened.length,3);
});

test("never opens Gemini for the wrong profile or an invalid settings response", async t => {
  const s=await browser(t);
  s.expected="private";
  s.events.install();
  await tick();
  assert.equal(s.local.state.status,"host_error");
  assert.equal(s.wake.scheduledTime,s.now+5*minute);
  s.fail="wrong_profile";
  await s.wakeAt(s.wake.scheduledTime);
  assert.equal(s.local.state.status,"wrong_profile");
  assert.equal(s.wake,undefined);
  s.events.startup();
  await tick();
  assert.equal(s.requests.length,2);
  assert.equal(s.opened.length,0);
});

test("never submits mismatched identities, untrusted page text or invalid percentages", async t => {
  const s=await browser(t);
  for (const [reading,status] of [
    [{...ok,identity:"a".repeat(64)},"account_mismatch"],
    [{status:"account_mismatch",email:"private"},"account_mismatch"],
    [{status:"auth_error"},"auth_error"],
    [{...ok,usage:{...usage,"5h":{used_percent:101,reset_at:null}}},"invalid_data"],
    [{status:"private"},"invalid_data"],
  ]) {
    s.reading=reading;
    assert.equal(s.manual(),true);
    await tick();
    assert.deepEqual(s.requests.at(-1),{op:"record",client:s.local.client,status});
    assert.equal(s.tabs.size,0);
    if (status!=="invalid_data") assert.equal(s.wake.scheduledTime,s.now+30*minute);
  }
});

test("retry a failed page twice at short intervals then back off, waiting for hydration", async t => {
  const s=await browser(t);
  s.reading={status:"pending"};
  for (const delay of [5,15,30,30]) {
    const first=s.now;
    await s.wakeAt(first);
    assert.equal(s.now-first,90000);
    assert.equal(s.local.state.status,"network_error");
    assert.equal(s.wake.scheduledTime,s.now+delay*minute);
    s.now=s.wake.scheduledTime;
  }
  const queue=[{status:"pending"},{status:"auth_error"},{status:"invalid_data"},ok];
  s.read=()=>queue.shift();
  await s.wakeAt(s.now);
  assert.equal(s.local.state.status,"ok");
  assert.equal(s.local.state.retries,0);
  assert.equal(s.wake.scheduledTime,s.now+30*minute);
});

test("only removes owned inactive tabs in an existing window", async t => {
  const s=await browser(t);
  s.events.install();
  await tick();
  assert.equal(s.local.state.status,"ok");
  assert.equal(s.tabs.size,0);
  assert.deepEqual(s.session,{});
  s.read=async()=>{
    await s.events.activate({tabId:21});
    return ok;
  };
  await s.wakeAt(s.wake.scheduledTime);
  assert.equal(s.local.state.status,"network_error");
  assert.ok(s.tabs.has(21));
  assert.equal(s.local.state.last_success_at, iso(start+1000));
});

test("do not inject on a sign-in redirect or unrelated Gemini page", async t => {
  const s=await browser(t);
  const get=chrome.tabs.get;
  for (const target of [undefined, "https://accounts.google.com/", "https://gemini.google.com/app"]) {
    chrome.tabs.get=async id=>({...await get(id),url:target});
    assert.equal(s.manual(),true);
    await tick();
    assert.equal(s.local.state.status,"auth_error");
    assert.equal(s.calls.length,0);
    assert.equal(s.tabs.size,0);
  }
});

test("recover evicted workers and do not strand a hung injection", async t => {
  const s=await browser(t);
  s.local.state={status:"running",next_at:start-1};
  s.session.ownedTab=20;
  s.tabs.set(20,{id:20,active:false,url});
  s.read=()=>new Promise(()=>{});
  s.events.startup();
  await tick();
  assert.ok(!s.tabs.has(20));
  assert.equal(s.wake.scheduledTime,start+4*minute);
  assert.deepEqual([...s.timers.values()],[12000]);
  s.timers.keys().next().value();
  await tick();
  assert.equal(s.local.state.status,"network_error");
  assert.equal(s.tabs.size,0);
  assert.equal(s.manual(),true);
  s.read=()=>ok;
  await tick();
  assert.equal(s.local.state.status,"ok");
});

test("popup shows the actual Chrome alarm and only sends an explicit refresh", async t => {
  const s=await browser(t);
  const elements={};
  globalThis.document={querySelector(selector){
    return elements[selector]??={dataset:{},addEventListener(name,callback){this[name]=callback;}};
  }};
  s.local.state={status:"ok",attempted_at:iso(start),last_success_at:iso(start),next_at:start+30*minute};
  s.wake={scheduledTime:start+9*minute};
  const messages=[];
  chrome.runtime.sendMessage=async request=>{messages.push(request);return {ok:true};};
  await import(new URL("popup.js",root));
  await tick();
  assert.match(elements["#next"].textContent,/20:39/);
  assert.match(elements["#success"].textContent,/20:30/);
  assert.equal(messages.length,0);
  await elements["#refresh"].click();
  assert.deepEqual(messages,[{op:"refresh"}]);
  s.local.waitingForWindow=true;
  s.events.storage({waitingForWindow:{}}, "local");
  await tick();
  assert.equal(elements["#status"].textContent,"等待窗口");
  assert.match(elements["#next"].textContent,/普通窗口/);
  assert.match(elements["#success"].textContent,/20:30/);
  s.local.waitingForWindow=false;
  s.local.state={status:"wrong_profile"};
  delete s.wake;
  s.events.storage({state:{}}, "local");
  await tick();
  assert.equal(elements["#refresh"].disabled,true);
  assert.equal(elements["#status"].textContent,"已暂停");
});

test("no eligible window preserves the full Gemini receipt until opening or restart", async t => {
  const s=await browser(t);
  const previous={status:"network_error",attempted_at:iso(start-5*minute),
    last_success_at:iso(start-35*minute),next_at:start,retries:1};
  s.local.state=structuredClone(previous);
  s.empty=true;
  await s.wakeAt(start);
  assert.deepEqual(s.local.state,previous);
  assert.equal(s.local.waitingForWindow,true);
  assert.deepEqual(s.opened,[]);
  assert.deepEqual(s.requests,[]);
  assert.equal(s.wake,undefined);
  s.empty=false;
  s.events.window({...regular,incognito:true});
  s.events.window({...regular,type:"popup"});
  await tick();
  assert.deepEqual(s.opened,[]);
  s.events.window(regular);
  s.events.startup();
  s.events.window(regular);
  await tick();
  assert.deepEqual(s.opened,[{windowId:11,active:false,url}]);
  assert.equal(s.local.waitingForWindow,false);
  assert.equal(s.local.state.status,"ok");
  assert.equal(s.wake.scheduledTime,s.now+30*minute);
  s.empty=true;
  await s.wakeAt(s.wake.scheduledTime);
  assert.equal(s.wake,undefined);
  assert.equal(s.local.waitingForWindow,true);
  s.empty=false;
  s.events.startup();
  await tick();
  assert.equal(s.opened.length,2);
  assert.equal(s.requests.filter(r=>r.op==="record").length,2);
});

test("Gemini coalesces normal windows opened while checking the last window", async t => {
  const s=await browser(t);
  let first=true;
  chrome.windows.getAll=async()=>{
    if(!first) return [regular];
    first=false;
    s.events.window(regular);
    s.events.window(regular);
    return [];
  };
  s.events.startup();
  await tick();
  assert.equal(s.opened.length,1);
  assert.equal(s.requests.filter(r=>r.op==="record").length,1);
  assert.equal(s.local.waitingForWindow,false);
});

test("Gemini does not mark a closed host as an account failure", async t => {
  const s=await browser(t);
  const prior={status:"ok",attempted_at:iso(start-minute),last_success_at:iso(start-minute),next_at:start};
  s.local.state=structuredClone(prior);
  chrome.tabs.create=async opts=>{
    s.opened.push(opts);
    s.empty=true;
    throw Error("window closed");
  };
  s.events.startup();
  await tick();
  assert.equal(s.local.waitingForWindow,true);
  assert.deepEqual(s.local.state,prior);
  assert.deepEqual(s.requests.map(r=>r.op),["settings"]);
  assert.deepEqual(s.opened,[{windowId:11,active:false,url}]);
  assert.equal(s.wake,undefined);
});
