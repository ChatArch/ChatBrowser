import assert from "node:assert/strict";
import {createHash, webcrypto} from "node:crypto";
import test from "node:test";
import {runInNewContext} from "node:vm";
import {readUsage} from "../../src/chatbrowser/gemini_web_extension/reader.js";

process.env.TZ = "Asia/Shanghai";
const email = "Demo.Example+test@Example.invalid";
const account = "Google 账号：\nExample Person\n( " + email + " ), Google One 会员";
const expected = createHash("sha256").update(email.toLowerCase()).digest("hex");
const href = "https://gemini.google.com/usage";
const current = "当前用量\n已使用 2.5%\n重置时间：20:15";
const weekly = "每周限额\n重置时间：1月3日 8:00\n已使用 10%";
const invalid = {status:"invalid_data"};
const identity = {identity:expected,status:"ok"};
const observed = {
  ...identity,
  usage:{
    "5h":{used_percent:2.5,reset_at:"2028-12-28T12:15:00Z"},
    weekly:{used_percent:10,reset_at:"2029-01-03T00:00:00Z"},
  },
};

function element(label="", text="", visible=true) {
  return {
    getAttribute:n => n === "aria-label" ? label : null,
    getClientRects:() => [{}],
    checkVisibility:() => visible,
    closest:() => null,
    innerText:text,
  };
}

async function read({url=href, binding=expected, time="2028-12-28T08:00:00Z", labels=[account],
  after=labels, atEnd=after, navigate=false, listName="用量周期", rows=[current,weekly],
  hiddenRow=-1, hiddenList=false, hiddenAccount=false, duplicate=false, containers=false} = {}) {
  const location = new URL(url);
  const list = {
    ...element(listName,"",!hiddenList),
    children:rows.map((text,i) => element("",text,i!==hiddenRow)),
    querySelectorAll(selector) {
      assert.match(selector,/listitem/);
      return containers ? [] : this.children;
    },
  };
  const sidebar = element("Recent chats");
  Object.defineProperty(sidebar, "innerText", {get(){assert.fail("never inspect chat text");}});
  let accountReads=0;
  const body = {
    getAttribute:() => null,
    get innerText(){assert.fail("never read the entire page");},
    querySelectorAll(selector) {
      if (selector.includes('[role="list"]')) return duplicate ? [list,list] : [sidebar,list];
      assert.match(selector,/aria-label/);
      const active = [labels,after,atEnd][Math.min(accountReads++,2)];
      if (navigate && accountReads===2) location.pathname="/app/example";
      return active.map(name=>element(name,"",!hiddenAccount));
    },
  };
  const context = {
    URL, location, document:{body}, crypto:webcrypto, TextEncoder, binding,
    Date:class extends Date {static now(){return Date.parse(time);}},
  };
  return structuredClone(await runInNewContext("(" + readUsage.toString() + ")(binding)",context));
}

test("serialized reader binds both windows to the visible account regardless of row order",async()=>{
  assert.deepEqual(await read(),observed);
  const result=await read({rows:[weekly,current],url:href+"/?hl=zh-CN"});
  assert.deepEqual(result,observed);
  assert.doesNotMatch(JSON.stringify(result), /@|Demo|Example|账号|Google|usage\?/i);
  assert.doesNotMatch(readUsage.toString(), /\.click\(|\.submit\(|\bfetch\(|window\.open/);
});

test("allow tomorrow for the current period and next year for an explicit weekly date",async()=>{
  const result=await read({time:"2028-12-31T15:05:00Z",containers:true,rows:[
    "当前用量 已使用 0% 重置时间：1:00",
    "",
    "每周限额 重置时间：1月1日0:04 已使用 100%",
  ]});
  assert.deepEqual(result.usage,{
    "5h":{used_percent:0,reset_at:"2028-12-31T17:00:00Z"},
    weekly:{used_percent:100,reset_at:"2028-12-31T16:04:00Z"},
  });
});

test("read English labels and preserve an explicitly observed usage with no reset time",async()=>{
  const options={labels:["Google Account: Example Person ("+email+")"],listName:"Usage periods"};
  const result=await read({...options,rows:[
    "Current usage 2.5% used Resets at 8:15 PM",
    "Weekly limit Resets on Jan 3 at 8:00 AM 10% used",
  ]});
  assert.deepEqual(result,observed);
  assert.deepEqual((await read({...options,rows:["Current usage Used: 0%", "Weekly limit 0% used"]})).usage,
    {"5h":{used_percent:0,reset_at:null},weekly:{used_percent:0,reset_at:null}});
});

test("malformed, hidden, duplicate or changed identities and wrong origins never return a reading",async()=>{
  for (const options of [{labels:[]},{hiddenAccount:true},{labels:["Google 账号: Demo"]},
    {labels:["Google 账号: a@demo.invalid ("+email+")"]}]) {
    assert.deepEqual(await read(options),{status:"auth_error"});
  }
  assert.deepEqual(await read({binding:"a".repeat(64)}),{status:"account_mismatch"});
  assert.deepEqual(await read({labels:[account,account]}),invalid);
  for (const options of [{navigate:true},{after:[]},{atEnd:[account.replace("Demo","Other")]}]) {
    assert.deepEqual(await read(options),{status:"pending"});
  }
  for (const url of [href+"/claim","https://example.invalid/usage","https://gemini.google.com/app/session"]) {
    assert.deepEqual(await read({url}),invalid);
  }
  assert.deepEqual(await read({binding:email}),invalid);
});

test("ignore unrelated lists, fail closed on stale, missing, ambiguous and hidden readings",async()=>{
  assert.deepEqual(await read({hiddenList:true}),{status:"pending"});
  assert.deepEqual(await read({listName:"Chat history"}),{status:"pending"});
  for (const options of [{duplicate:true},{hiddenRow:0},{rows:[weekly]}, {rows:[current,current]},
    {rows:[current,weekly,weekly]}, {rows:["已使用 33%",weekly]}, {rows:["当前用量 11%",weekly]},
    {rows:["当前用量 已使用 0% 或 10%",weekly]}, {rows:["当前用量 已使用 -1%",weekly]},
    {rows:[current,"每周限额 已使用 101%"]}, {rows:["当前用量 已使用 5% 重置时间：24:00",weekly]},
    {rows:[current,"每周限额 重置时间：12月31日8:60 已使用 10%"]},
    {rows:[current,weekly.replace("1月3日","1月6日")]}, {rows:[current.replace("20:15","15:00"),weekly]},
    {rows:[current,weekly+" 重置时间：1月1日8:00"]}]) {
    assert.deepEqual(await read(options),invalid);
  }
  const badDate=await read({time:"2027-02-27T08:00:00Z",rows:[current,weekly.replace("1月3日","2月29日")]});
  assert.deepEqual(badDate,invalid);
});
