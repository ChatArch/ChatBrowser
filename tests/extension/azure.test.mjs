import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

// Load the exact MV3 module independently of Node's default .js module type.
const source = await readFile(new URL("../../src/chatbrowser/extension/azure.js", import.meta.url));
const { azure, readAzureHtml } = await import("data:text/javascript;base64," + source.toString("base64"));
const id = "ABCD0123-0000-4444-8000-000000000001";
const report = `SPONSORED
 Active - Offer expiring in 230 days
TOTAL CREDIT
80.00 USD
Used: 15.8. Remaining: 64.2. Total: 80.
USED
15.80 USD
REMAINING
64.20 USD
SUBSCRIPTIONS
1 ACTIVE
 14 Nov 2024

-

 30 Sep 2025

*Based on usage through 2/12/2025
address@example.invalid
Subscription Usage
 ${id}
$15.8
Azure for Students
Student Credit Offer - MS-AZR-0170P - Active`;

// No outer bindings survive chrome.scripting.executeScript serialization.
async function read(text, {url = azure.url, busy = false, noDom = false} = {}) {
  const context = {
    location: new URL(url), crypto: webcrypto, TextEncoder,
    document: {
      querySelector(selector) {
        assert.ok(!noDom, "unexpected access to login or non-balance page");
        assert.match(selector, /main/);
        return text == null ? null : {innerText: text, getAttribute: key => String(key === "aria-busy" && busy)};
      },
    },
  };
  const result = await runInNewContext("(" + azure.read.toString() + ")()", context);
  return structuredClone(result);
}

test("Azure reader emits only four typed fields and the normalized subscription digest", async () => {
  assert.equal(azure.id, "azure-student-credit");
  assert.equal(azure.title, "Azure for Students");
  const value = await read(report);
  assert.deepEqual(value, {
    status: "ok",
    identity: createHash("sha256").update(id.toLowerCase(), "utf8").digest("hex"),
    balance: {total_usd: "80.00", remaining_usd: "64.20", expires_on: "2025-09-30", observed_on: "2025-02-12"},
  });
  const compact = report.replace(/\s+/g, "\u00a0");
  assert.deepEqual(await read(compact, {url: "https://www.microsoftazuresponsorships.com/balance/"}), value);
});

test("whole USD, exhausted and fractional balances remain exact", async () => {
  for (const [total, used, remaining] of [["77", "20", "57"], ["77", "77", "0"], ["0.30", "0.10", "0.20"]]) {
    const result = await read(report.replace("80.00 USD", total + " USD")
      .replace("15.80 USD", used + " USD").replace("64.20 USD", remaining + " USD"));
    assert.equal(result.status, "ok");
    assert.equal(result.balance.remaining_usd, remaining);
  }
});

test("empty, loading and partial views do not produce a snapshot", async () => {
  for (const text of [null, "", "Loading...", "SPONSORED", "TOTAL CREDIT", report.split("Subscription Usage")[0], report + "\nLoading data..."]) {
    assert.deepEqual(await read(text), {status: "pending"});
  }
  assert.deepEqual(await read(report, {busy: true}), {status: "pending"});
});

test("wrong host and login redirects never touch the DOM", async () => {
  for (const url of ["https://login.microsoftonline.com/common/", "https://login.live.com/",
    "https://www.microsoftazuresponsorships.com/Account/Login"]) {
    assert.deepEqual(await read(report, {url, noDom: true}), {status: "auth_required"});
  }
  for (const url of [azure.url + "/other", "https://www.microsoftazuresponsorships.com/Usage",
    "https://www.microsoftazuresponsorships.com.example.invalid/Balance",
    "http://www.microsoftazuresponsorships.com/Balance"]) {
    assert.deepEqual(await read(report, {url, noDom: true}), {status: "invalid_data"});
  }
  assert.deepEqual(await read("Sign in to continue"), {status: "auth_required"});
});

test("wrong offer, inactive or ambiguous subscription fails closed", async () => {
  for (const change of [["0170P", "0144P"], ["- Active", "- Inactive"], ["1 ACTIVE", "2 ACTIVE"],
    [id, "malformed-id"], [id, id + " " + id], ["Azure for Students", "Other"]]) {
    assert.deepEqual(await read(report.replace(...change)), {status: "account_mismatch"});
  }
});

test("inconsistent data, malformed amounts and impossible dates stay private", async () => {
  for (const change of [["80.00 USD", "70 USD"], ["64.20 USD", "-64.20 USD"], ["80.00 USD", "80.000 USD"],
    ["64.20 USD", "64.20 EUR"], ["USED\n", "USED 15.80 USD USED\n"], ["2/12/2025", "2/29/2025"],
    ["30 Sep", "31 Sep"], ["30 Sep", "30 Bad"], ["2/12/2025", "10/15/2025"]]) {
    assert.deepEqual(await read(report.replace(...change)), {status: "invalid_data"});
  }
});

// Synthetic inline data only. No live account or copied page contents.
const subscription = {
  Name:"Azure for Students", OfferName:"Student Credit Offer", OfferId:"MS-AZR-0170P",
  Guid:id, Status:null,
};
const student = {
  IsActive:true, ShouldShowBalance:true, ActiveSubscriptionCount:1,
  MonetaryCap:80, ToDateRegistrationTotalPrice:15.80, RemainingBalance:64.20,
  EndDate:"2025-09-30T23:59:59",
  ProgressSnapshotEffectiveDate:"2025-02-12T23:55:07.1234567Z",
  ProgressSnapshotEffectiveDateString:"12 Feb 2025",
  SubscriptionNameGuidToDatePrice:[subscription],
};
const script = source => '<script type="text/javascript">' + source + '</script>';
const assign = model => "var modelData = " + JSON.stringify(model) + ";";
const page = (...models) => script(models.map(assign).join("\n"));
const invalid = {status:"invalid_data"};

test("Azure inline reader matches the isolated reader without running any page code", async () => {
  assert.equal(azure.readHtml, readAzureHtml);
  const expected = await read(report);
  const model = {...student, PrivateField:"DO_NOT_EXPORT"};
  const repeated = {...model, SubscriptionNameGuidToDatePrice:[{...subscription, Guid:id.toLowerCase()}]};
  const html = script("throw Error('must not run');\n" + assign(model) + "\n" + assign(repeated));
  assert.deepEqual(await readAzureHtml(html), expected);
  assert.deepEqual(await readAzureHtml(page(model)), expected);
  const byOffer = {...subscription, Name:"Other", OfferName:"Azure for Students"};
  assert.deepEqual(await readAzureHtml(page({...model,SubscriptionNameGuidToDatePrice:[byOffer]})),expected);
  assert.doesNotMatch(readAzureHtml.toString(), /\beval\b|new Function|document\.|\bfetch\(/);
});

test("Azure inline reader requires a valid active student subscription and an unambiguous assignment", async () => {
  for (const html of [null, "", "<form>Sign in</form>", report, assign(student),
    "<!--" + page(student) + "-->", script("// " + assign(student)),
    "<script type='text/template'>" + assign(student) + "</script>",
    "<script src='unrelated.js'>" + assign(student) + "</script>",
    script("var modelData = {};"), script("var modelData = {notJSON:true};"),
    script("var modelData = " + JSON.stringify(student) + " || {};"),
    script(assign(student) + " var modelData = null;"), page(student) + page({}),
    page(student, {...student,ToDateRegistrationTotalPrice:80,RemainingBalance:0}),
    page(student, {...student,SubscriptionNameGuidToDatePrice:[{...subscription,Guid:id.replace("ABCD","ABCA")}]}),
  ]) assert.deepEqual(await readAzureHtml(html),invalid);
  for (const change of [{IsActive:false},{IsActive:1},{ShouldShowBalance:false},{ShouldShowBalance:undefined},
    {ActiveSubscriptionCount:0},{ActiveSubscriptionCount:2},{ActiveSubscriptionCount:"1"},
    {SubscriptionNameGuidToDatePrice:[]},{SubscriptionNameGuidToDatePrice:[null]},
    {SubscriptionNameGuidToDatePrice:[subscription,subscription]},
  ]) assert.deepEqual(await readAzureHtml(page({...student,...change})),invalid);
  for (const change of [{Guid:"malformed"},{OfferId:"Other"},{Status:"Inactive"},{Name:"Other"}]) {
    assert.deepEqual(await readAzureHtml(page({...student,SubscriptionNameGuidToDatePrice:[{...subscription,...change}]})),invalid);
  }
});

test("Azure inline reader enforces exact USD cents and matching official calendar dates", async () => {
  for (const change of [{MonetaryCap:81},{MonetaryCap:0,RemainingBalance:0,ToDateRegistrationTotalPrice:0},
    {RemainingBalance:-1, ToDateRegistrationTotalPrice:81},{RemainingBalance:"64.20"},
    {RemainingBalance:64.201,ToDateRegistrationTotalPrice:15.799},{RemainingBalance:null},
    {EndDate:"2025-09-31T23:59:59"},{EndDate:"2025-01-01T23:59:59"},
    {ProgressSnapshotEffectiveDate:"2025-02-12T25:00:00Z"},{ProgressSnapshotEffectiveDateString:"13 Feb 2025"},
    {ProgressSnapshotEffectiveDate:"2025-02-29T00:00:00Z",ProgressSnapshotEffectiveDateString:"29 Feb 2025"},
    {ProgressSnapshotEffectiveDate:"2099-01-01T00:00:00Z",ProgressSnapshotEffectiveDateString:"1 Jan 2099",
      EndDate:"2099-01-02T23:59:59"},
  ]) assert.deepEqual(await readAzureHtml(page({...student,...change})),invalid);
  const exhausted = await readAzureHtml(page({...student,MonetaryCap:100,RemainingBalance:0,ToDateRegistrationTotalPrice:100}));
  assert.deepEqual(exhausted.balance,{total_usd:"100.00",remaining_usd:"0.00",observed_on:"2025-02-12",expires_on:"2025-09-30"});
  const result = await readAzureHtml(page({...student,MonetaryCap:0.30,RemainingBalance:0.10,ToDateRegistrationTotalPrice:0.20}));
  assert.deepEqual(result.balance,{total_usd:"0.30",remaining_usd:"0.10",observed_on:"2025-02-12",expires_on:"2025-09-30"});
});

// The native fetch function is replaced in every transport test. Responses
// use byte streams so a truncated or oversized body cannot pass as HTML.
const encode = text => new TextEncoder().encode(text);
function inlineResponse({status=200, url=azure.url, redirected=false, type="basic",
                         headers={"Content-Type":"text/html; charset=utf-8"},
                         chunks=[encode(page(student))]} = {}) {
  const body = chunks === null ? null : new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return {status, ok:status>=200 && status<300, url, redirected, type, headers:new Headers(headers), body};
}

test("the background balance fetch makes one credentialed GET without cache, referrer or redirects", async t => {
  const html = page(student, student);
  const bytes = encode(html);
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    inlineResponse({chunks:[bytes.slice(0,83), bytes.slice(83)]}));
  assert.deepEqual(await azure.fetchBalance(signal), await readAzureHtml(html));
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, azure.url);
  assert.equal(options.method ?? "GET", "GET");
  assert.equal(options.credentials, "include");
  assert.equal(options.cache, "no-store");
  assert.equal(options.redirect, "manual");
  assert.equal(options.referrerPolicy, "no-referrer");
  assert.equal(options.signal, signal);
  assert.equal(options.body, undefined);
});

test("the background reader stops at opaque login redirects, other redirects and auth failures", async t => {
  let fixture;
  const fetch = t.mock.method(globalThis, "fetch", async () => inlineResponse(fixture));
  const cases = [{type:"opaqueredirect",status:0,url:"",chunks:null},
    ...[300,301,302,303,307,308,399,401,403].map(status => ({status}))];
  for (fixture of cases) {
    assert.deepEqual(await azure.fetchBalance(), {status:"auth_required"});
  }
  assert.equal(fetch.mock.callCount(), cases.length);
});

test("a 200 response still needs the exact Azure balance URL, HTML type, body and bounded length", async t => {
  let fixture;
  t.mock.method(globalThis, "fetch", async () => inlineResponse(fixture));
  for (fixture of [
    {url:azure.url+"?other"}, {url:azure.url+"/"}, {url:"https://example.invalid/Balance"},
    {redirected:true}, {headers:{}}, {headers:{"Content-Type":"application/json"}},
    {headers:{"Content-Type":"text/html-other"}}, {chunks:null},
    {headers:{"Content-Type":"text/html","Content-Length":"2000001"}},
    {chunks:[encode("<html>Sign in</html>")]},
  ]) assert.deepEqual(await azure.fetchBalance(), invalid);
});

test("enforce the byte limit across chunks even when Content-Length is missing or understated", async t => {
  const html = page(student);
  const first = encode(html + "界");
  const padding = new Uint8Array(2_000_000 - first.byteLength).fill(32);
  const chunks = [first, padding];
  const headers = {"Content-Type":"text/html"};
  t.mock.method(globalThis, "fetch", async () => inlineResponse({chunks,headers}));
  assert.deepEqual(await azure.fetchBalance(), await readAzureHtml(html));
  chunks.push(encode(" "));
  assert.deepEqual(await azure.fetchBalance(),invalid);
  headers["Content-Length"] = "512";
  assert.deepEqual(await azure.fetchBalance(),invalid);
});

test("HTTP errors and failed requests never return upstream text or stale data", async t => {
  let status;
  t.mock.method(globalThis, "fetch", async () => {
    if (!status) throw new Error("DO_NOT_EXPORT");
    return inlineResponse({status});
  });
  for (status of [201,204,404,429,500,503,null]) {
    assert.deepEqual(await azure.fetchBalance(),{status:"network_error"});
  }
});

test("an interrupted stream cannot publish a valid-looking partial document", async t => {
  const partial = inlineResponse();
  let sent = false;
  partial.body = new ReadableStream({
    pull(controller) {
      if (sent) controller.error(new Error("DO_NOT_EXPORT"));
      else controller.enqueue(encode(page(student)));
      sent = true;
    },
  });
  t.mock.method(globalThis, "fetch", async () => partial);
  assert.deepEqual(await azure.fetchBalance(), {status:"network_error"});
});
