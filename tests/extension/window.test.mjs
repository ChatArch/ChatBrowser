import assert from "node:assert/strict";
import test from "node:test";
import {collectionWindow} from "../../src/chatbrowser/extension/window.js";

const bounded = async pending => pending;

test("only use regular windows, preferring the focused one", async () => {
  globalThis.chrome = {windows:{getAll: async()=>[{id:2,incognito:true,focused:true},{id:5},{id:7,focused:true}]}};
  assert.deepEqual(await collectionWindow(bounded),{windowId:7});
});

test("only release an untouched temporary window", async () => {
  const url = "chrome-extension://test/waiting.html";
  const original = {id:13,state:"minimized",focused:false,tabs:[{id:11,url}]};
  const removed = [];
  let current;
  globalThis.chrome = {runtime:{getURL:()=>url}, tabs:{remove:id=>removed.push(id)},
    windows:{getAll:async()=>[], create:async opts=>{
      assert.deepEqual(opts,{url,state:"minimized",focused:false,type:"normal"});
      return original;
    },get:async()=>current}};
  const window = await collectionWindow(bounded);
  assert.equal(window.windowId,13);
  for (const change of [{focused:true},{state:"normal"},{tabs:[]},{tabs:[{id:22,url}]},
      {tabs:[{id:11,url,pendingUrl:"other"}]},{tabs:[{id:11,url:"other"}]},{tabs:[...original.tabs,{}]}]) {
    current={...original,...change};
    await window.release();
    assert.deepEqual(removed,[]);
  }
  current=original;
  await window.release();
  assert.deepEqual(removed,[11]);
});

test("recover only a recorded, still minimized placeholder after worker eviction", async () => {
  const {recoverWindow} = await import("../../src/chatbrowser/extension/window.js");
  const url = "chrome-extension://test/waiting.html";
  const win = {id:5, focused:false, state:"minimized", tabs:[{id:7, url}]};
  const store = {}, removed = [];
  globalThis.chrome = {runtime:{getURL:()=>url}, tabs:{remove:id=>removed.push(id)},
    storage:{session:{get:()=>store,set:v=>Object.assign(store,v),remove:k=>delete store[k]}},
    windows:{getAll:async()=>[], create:async()=>win, get:async()=>win}};
  await collectionWindow(bounded);
  await recoverWindow(bounded);
  await recoverWindow(bounded);
  assert.deepEqual(removed,[7]);
  await collectionWindow(bounded);
  win.tabs.push({id:8});
  await recoverWindow(bounded);
  assert.deepEqual(removed,[7]);
});
