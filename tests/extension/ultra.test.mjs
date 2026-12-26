import assert from "node:assert/strict";
import {createHash, webcrypto} from "node:crypto";
import test from "node:test";
import {runInNewContext} from "node:vm";
import {ultra} from "../../src/chatbrowser/extension/ultra.js";

const email = "Fixture@Example.invalid";
const account = "Google 账号: Example ( " + email + " ), Google One 会员";
const expected = createHash("sha256").update(email.toLowerCase()).digest("hex");
const title = "每月 $40的生成式 AI 和 Cloud 赠金";
const date = "到期时间：2027年12月15日";
const missing = "没有可用的结算账号";
const grant = {month:"2026-12",monthly_usd:40,expires_on:"2027-12-15",applied:false,billing_available:false};
const invalid = {status:"invalid_data"};
const visible = {getClientRects:()=>[{}]};
const node = (label,disabled) => ({
  ...visible, innerText:label, disabled,
  getAttribute:key=>key==="aria-label"?label:null,
  click(){assert.fail("read-only provider must never click");},
});

async function observe({href=ultra.url,accounts=[account],otherAccounts=accounts,month="十二月 '26",
  headline=title,expiry=date,status=missing,disabled=true,combo=true,checkbox=true,button=true,
  duplicate=false,identity=expected,action="应用"}={}) {
  const text = [month,headline,"Start building in AI Studio and Agent Platform or any Google Cloud product.",
    "53",expiry,"结算账号",status,checkbox?"始终使用此结算账号":"",button?action:""].join("\n");
  let accountRead = false;
  const body = {
    ...visible, innerText:text+"\n"+email, getAttribute:()=>null,
    querySelectorAll(selector){
      if (selector.startsWith("button")) {
        const labels = accountRead ? otherAccounts : accounts;
        accountRead = true;
        return labels.map(label=>node(label,false));
      }
      assert.match(selector,/heading/);
      const heading = {...visible,textContent:headline,contains:()=>false,parentElement:card};
      return duplicate ? [heading,{...heading}] : [heading];
    },
  };
  const card = {
    innerText:text, parentElement:body,
    querySelectorAll(selector){
      if (selector.startsWith("select")) return combo?[node("结算账号",disabled)]:[];
      if (selector.startsWith("input")) return checkbox?[node("始终使用此结算账号",disabled)]:[];
      assert.match(selector,/button/);
      return button?[node(action,disabled)]:[];
    },
  };
  const context = {
    URL, document:{body},location:new URL(href), crypto:webcrypto, TextEncoder, identity,
    Date:class extends Date {static now(){return Date.parse("2026-12-15T05:00:00Z");}},
  };
  return structuredClone(await runInNewContext("(" + ultra.read.toString() + ")(identity)",context));
}

test("only the disabled monthly benefit card and the signed-in account digest leave the isolated reader",async()=>{
  const result = await observe();
  assert.deepEqual(result,{status:"ok",identity:expected,grant});
  assert.doesNotMatch(JSON.stringify(result),/@|Example|Google|结算账号|remaining|balance/i);
  assert.doesNotMatch(ultra.read.toString(),/\.click\(|\.submit\(|\bfetch\(|window\.open/);
  assert.equal(ultra.id,"gemini-ultra-credit");
});

test("do not infer redemption from an Apply button, missing controls or unrelated signed-in text",async()=>{
  for (const options of [
    {disabled:false},{button:false},{checkbox:false},{combo:false},{status:""},{status:"",button:false},
    {status:"已应用"},{status:"未应用"},{status:"已应用\n未应用"},{status:missing+"\n已应用"},
    {status:"领取成功",button:false},{status:"可能已应用",button:false},{status:"未应用",combo:false,disabled:false},
  ]) assert.deepEqual(await observe(options),invalid);
  assert.deepEqual(await observe({status:"未应用",disabled:false}),
    {status:"ok",identity:expected,grant:{...grant,billing_available:true}});
  assert.deepEqual(await observe({status:"已应用",button:false,checkbox:false,combo:false}),
    {status:"ok",identity:expected,grant:{...grant,applied:true,billing_available:true}});
});

test("require one labeled account on the benefits origin and reject ambiguous or changed identities",async()=>{
  assert.deepEqual(await observe({accounts:[]}),{status:"auth_required"});
  assert.deepEqual(await observe({accounts:["Google 账号: Example"]}),{status:"auth_required"});
  assert.deepEqual(await observe({accounts:[email]}),{status:"auth_required"});
  assert.deepEqual(await observe({accounts:[account,account]}),invalid);
  assert.deepEqual(await observe({identity:"0".repeat(64)}),{status:"account_mismatch"});
  assert.deepEqual(await observe({otherAccounts:[]}),{status:"pending"});
  for (const href of ["https://me.developers.google.com/billing","https://developers.google.com/benefits",
    "https://me.developers.google.com/benefits/claim"]) assert.deepEqual(await observe({href}),invalid);
});

test("require one matching current-month card and a real expiration date",async()=>{
  for (const options of [
    {duplicate:true},{month:"十一月 '26"},{month:"十二月 '25"},{month:""},{month:"十二月 '26\n一月 '27"},
    {headline:title.replace("40","400")},{headline:title.replace("40","4")},{expiry:""},
    {expiry:date+"\n"+date},{expiry:"到期时间：2027年2月29日"},{expiry:"到期时间：2026年12月14日"},
  ]) assert.deepEqual(await observe(options),invalid);
});

test("recognize the billing-setup offer only with an explicit notice and matching controls", async () => {
  const notice = "No Billing Account";
  const instruction = "To activate and claim your credit, first set up a Google Cloud billing account.";
  const status = notice + "\n" + instruction;
  const options = {status,combo:false,checkbox:false,disabled:false,action:"Create and Apply"};
  assert.deepEqual(await observe(options),{status:"ok",identity:expected,grant});
  for (const change of [{status:notice},{status:instruction},{status:status+"\n已应用"},
    {button:false},{action:"Apply"},{checkbox:true},{combo:true},{duplicate:true},{month:"十一月 '26"}]) {
    assert.deepEqual(await observe({...options,...change}),invalid);
  }
});
