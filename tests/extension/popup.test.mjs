import assert from "node:assert/strict";
import test from "node:test";
import {setImmediate as tick} from "node:timers/promises";
import {azure} from "../../src/chatbrowser/extension/azure.js";
import {gemini} from "../../src/chatbrowser/extension/gemini.js";
import {ultra} from "../../src/chatbrowser/extension/ultra.js";
import {timestamp} from "../../src/chatbrowser/extension/schedule.js";

function element() {
  const children = new Map();
  return {
    dataset: {}, setAttribute(name, value) { this[name] = value; },
    addEventListener(name, fn) { this[name] = fn; },
    querySelector(key) {
      if (!children.has(key)) children.set(key, element());
      return children.get(key);
    },
  };
}

test("AI Studio permission is requested only by its own popup button, with actionable denial and paid-tier hints", async () => {
  let grant = false, benefit = false, update, status = "browser_error", diagnostic = {};
  const allowed = permission => permission === ultra.permission ? benefit : grant;
  const last_success_at = "2026-01-01T11:00:00Z";
  const cards = [], requests = [], messages = [];
  globalThis.document = element();
  document.querySelector("main").append = card => cards.push(card);
  document.querySelector("#source").content = {firstElementChild:{cloneNode:element}};
  globalThis.chrome = {
    alarms:{get:() => null},
    storage:{
      onChanged:{addListener:fn => {update = fn;}},
      local:{get:() => ({enabled:[azure.id,gemini.id,ultra.id],results:{[gemini.id]:{status,last_success_at,...diagnostic}}})},
    },
    permissions:{contains:allowed, request:permission => {requests.push(permission); return allowed(permission);}},
    runtime:{sendMessage:message => {messages.push(message); return {ok:true};}},
  };
  await import("../../src/chatbrowser/extension/popup.js");
  await tick();
  const [student, free, developer] = cards;
  assert.equal(free.querySelector("a").href,gemini.url);
  assert.equal(free.querySelector("button span").textContent,"授权并刷新");
  await student.querySelector("button").click();
  assert.deepEqual(requests,[]);
  assert.deepEqual(messages,[{op:"refresh",id:azure.id}]);
  const denied = free.querySelector("button").click();
  assert.deepEqual(requests,[{origins:["https://aistudio.google.com/*"]}]);
  await denied;
  assert.match(document.querySelector("#notice").textContent,/未授权/);
  assert.equal(messages.length,1);
  grant = true;
  await free.querySelector("button").click();
  assert.deepEqual(messages[1],{op:"refresh",id:gemini.id});
  status = "invalid_data";
  diagnostic = {stage: "read", retry_at: Date.now()+300000};
  update({results:{}}, "local");
  await tick();
  assert.match(free.querySelector(".hint").textContent, /读取官方页面.*预计补采/);
  diagnostic = {};
  status = "not_free";
  update({results:{}}, "local");
  await tick();
  assert.equal(free.querySelector(".badge").textContent,"未确认免费层级");
  assert.equal(free.querySelector("button span").textContent,"刷新");
  assert.equal(developer.querySelector("a").href,"https://me.developers.google.com/benefits");
  assert.equal(developer.querySelector("button span").textContent,"授权并刷新");
  await developer.querySelector("button").click();
  assert.match(document.querySelector("#notice").textContent,/未授权 Google Developer Program/);
  assert.equal(messages.length,2);
  assert.deepEqual(requests.at(-1),{origins:["https://me.developers.google.com/*"]});
  benefit = true;
  await developer.querySelector("button").click();
  assert.deepEqual(messages[2],{op:"refresh",id:ultra.id});
  grant = false;
  status = "running";
  update({results:{}}, "local");
  await tick();
  assert.equal(free.querySelector(".badge").textContent,"需要授权");
  assert.equal(developer.querySelector("button span").textContent,"刷新");
  assert.equal(free.querySelector(".success").textContent,timestamp(last_success_at));
  assert.equal(free.querySelector("button").disabled,false);
  assert.equal(student.querySelector("button").disabled,false);
});

test("popup distinguishes hourly AI Studio updates, daily grants, retries, and revoked access", async t => {
  const now = Date.parse("2026-10-02T09:45:00Z");
  t.mock.method(Date,"now",()=>now);
  let update, grant = true, waitingForWindow = [];
  const cards = [], success = {status:"ok", attempted_at:new Date(now).toISOString()};
  const results = {[gemini.id]:success,[ultra.id]:success};
  globalThis.document = element();
  document.querySelector("main").append = card => cards.push(card);
  document.querySelector("#source").content = {firstElementChild:{cloneNode:element}};
  globalThis.chrome = {
    alarms:{get:() => ({periodInMinutes:1440, scheduledTime:Date.parse("2026-10-03T01:00:00Z")})},
    storage:{
      onChanged:{addListener:fn => {update = fn;}},
      local:{get:() => ({enabled:[gemini.id,ultra.id],results,waitingForWindow})},
    },
    permissions:{contains:()=>grant},
  };
  await import("../../src/chatbrowser/extension/popup.js?hourly");
  await tick();
  const next = document.querySelector("#next");
  assert.match(next.textContent,/每日采集.*09:00.*Gemini API 每小时.*18:45/);
  const [free,developer] = cards;
  assert.equal(developer.querySelector(".hint").hidden,true);
  waitingForWindow = [gemini.id];
  update({waitingForWindow:{}}, "local");
  await tick();
  assert.equal(free.querySelector(".badge").textContent,"等待窗口");
  assert.match(free.querySelector(".hint").textContent,/普通窗口后自动补采/);
  assert.equal(free.querySelector(".attempt").textContent,timestamp(success.attempted_at));
  assert.doesNotMatch(next.textContent,/每小时/);
  waitingForWindow = [];
  results[gemini.id] = {...success,status:"availability_redirect",retries:2};
  results[ultra.id] = {...success,status:"timeout",retries:2};
  update({results:{}}, "local");
  await tick();
  assert.match(free.querySelector(".hint").textContent,/地区可用性.*每小时补采.*18:45/);
  assert.match(developer.querySelector(".hint").textContent,/每小时补采.*18:45/);
  grant = false;
  update({results:{}}, "local");
  await tick();
  assert.doesNotMatch(next.textContent,/每小时/);
  for (const card of cards) assert.doesNotMatch(card.querySelector(".hint").textContent,/补采/);
});
