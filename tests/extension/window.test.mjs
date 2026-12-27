import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {collectionWindow, normalWindow} from "../../src/chatbrowser/extension/window.js";

const bounded = async pending => pending;
const existing = {id:11,type:"normal",incognito:false};

test("use only an existing normal non-incognito window, preferring the focused one", async () => {
  const rejected = [{...existing,id:-1},{...existing,id:null},{...existing,type:"popup"},
    {...existing,type:"devtools"},{...existing,incognito:true},{id:8},undefined];
  assert.ok(rejected.every(win => !normalWindow(win)));
  let windows = rejected;
  globalThis.chrome = {windows:{getAll:async options=>{
    assert.deepEqual(options,{windowTypes:["normal"]});
    return windows;
  }}};
  assert.equal(await collectionWindow(bounded),null);
  windows = [...rejected, existing];
  assert.equal(await collectionWindow(bounded),11);
  windows.push({...existing,id:13,focused:true});
  assert.equal(await collectionWindow(bounded),13);
});

test("a missing, empty or failed window API never defaults to an implicit tab", async () => {
  for (const windows of [undefined,{getAll:async()=>[]},{getAll:async()=>{throw Error("unavailable");}}]) {
    globalThis.chrome = {windows};
    assert.equal(await collectionWindow(bounded),null);
  }
});

test("neither collector can create, move, focus or close a browser window", async () => {
  for (const path of ["extension/window.js","extension/worker.js","gemini_web_extension/worker.js"]) {
    const source = await readFile(new URL("../../src/chatbrowser/"+path,import.meta.url),"utf8");
    assert.doesNotMatch(source,/waiting\.html|windows\.(?:create|update|remove)\b|window\.open\b/);
  }
});
