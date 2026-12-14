import assert from "node:assert/strict";
import test from "node:test";
import {setImmediate as tick} from "node:timers/promises";
import {azure} from "../../src/chatbrowser/extension/azure.js";
import {gemini} from "../../src/chatbrowser/extension/gemini.js";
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
  let grant = false, update, status = "browser_error";
  const last_success_at = "2026-01-01T11:00:00Z";
  const cards = [], requests = [], messages = [];
  globalThis.document = element();
  document.querySelector("main").append = card => cards.push(card);
  document.querySelector("#source").content = {firstElementChild:{cloneNode:element}};
  globalThis.chrome = {
    alarms:{get:() => null},
    storage:{
      onChanged:{addListener:fn => {update = fn;}},
      local:{get:() => ({enabled:[azure.id,gemini.id],results:{[gemini.id]:{status,last_success_at}}})},
    },
    permissions:{contains:() => grant, request:permission => {requests.push(permission); return grant;}},
    runtime:{sendMessage:message => {messages.push(message); return {ok:true};}},
  };
  await import("../../src/chatbrowser/extension/popup.js");
  await tick();
  const [student, free] = cards;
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
  status = "not_free";
  update({results:{}}, "local");
  await tick();
  assert.equal(free.querySelector(".badge").textContent,"未确认免费层级");
  assert.equal(free.querySelector("button span").textContent,"刷新");
  grant = false;
  status = "running";
  update({results:{}}, "local");
  await tick();
  assert.equal(free.querySelector(".badge").textContent,"需要授权");
  assert.equal(free.querySelector(".success").textContent,timestamp(last_success_at));
  assert.equal(free.querySelector("button").disabled,false);
  assert.equal(student.querySelector("button").disabled,false);
});
