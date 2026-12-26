import assert from "node:assert/strict";
import {createHash, webcrypto} from "node:crypto";
import test from "node:test";
import {createContext, runInContext} from "node:vm";
import {gemini} from "../../src/chatbrowser/extension/gemini.js";

const project = "fixture-free-project-001";
const expected = createHash("sha256").update(project).digest("hex");
const url = gemini.url + "&project=" + project;
const title = "Gemini API 速率限制\n免费层级\n每个模型的峰值用量与用量限额的对比情况：过去 1 天";
const header = ["模型", "类别", "RPM", "TPM", "RPD", "图表"];
const first = ["Gemini 4 Hydrogen", "文本输出模型", "0 /  5", "0 /  250K", "0 /  20", ""];
const invalid = {status: "invalid_data"};
const visible = {getClientRects: () => [{}]};

function page({href = url, text = title, headings = header, models = [first], dialog = false,
               checked = "true", duplicates = false, label = "Toggle view all models", ref = null,
               linkedLabel = null, hiddenLabel = false, external = false, duplicateSwitch = false} = {}) {
  let clicks = 0;
  const labelNode = linkedLabel === null ? null : {
    innerText: linkedLabel, getClientRects: () => hiddenLabel ? [] : [{}],
  };
  const toggle = {...visible, getAttribute: key => ({"aria-checked":checked,"aria-label":label,
    "aria-labelledby":ref,"role":"switch"})[key] ?? null,
    click() { clicks++; }};
  const table = {...visible, querySelectorAll(selector) {
    assert.match(selector, /^tr,/);
    return [headings, ...models].map(values => ({...visible, querySelectorAll(cells) {
      assert.match(cells, /^th,/);
      return values.map(innerText => ({innerText}));
    }}));
  }};
  const main = {contains: el => !external && el === labelNode, innerText: text, getAttribute: () => null, querySelectorAll(selector) {
    if (selector.startsWith("table,")) return duplicates ? [table,table] : [table];
    assert.match(selector, /switch/);
    return duplicateSwitch ? [toggle, toggle] : [toggle];
  }};
  const context = createContext({
    crypto:webcrypto, TextEncoder, expected, URL, location:new URL(href),
    document:{getElementById: id => id === "model-label" ? labelNode : null, querySelector: () => main, querySelectorAll(selector) {
      assert.match(selector, /dialog/);
      return dialog ? [visible] : [];
    }},
  });
  const read = async (diagnose=false) => structuredClone(await runInContext("(" + gemini.read.toString() + ")(expected," + Boolean(diagnose) + ")", context));
  return {read, clicks: () => clicks, expand: () => { checked = "true"; }};
}

test("expand only the model switch once, skip all-zero and tool rows, and disclose only quota and digest", async () => {
  const models = [first, ["Gemini 3.5 Flash Lite","Live API","1 /  30","1.5K / 1M","3 / 14.4K",""],
    ["Gemma 3 27B","其他模型","-","0 /  100K","0 /  无限制",""]];
  for (let i = 3; i < 49; i++) {
    models.push(["Gemini Fixture " + i, "Live API", "0 / 0", "0 / 0", i < 30 ? "0 / 1" : "-", ""]);
  }
  const fixture = page({checked:"false",models:[...models, ["工具"], first]});
  assert.deepEqual(await fixture.read(), {status:"pending"});
  assert.deepEqual(await fixture.read(), {status:"pending"});
  assert.equal(fixture.clicks(), 1);
  fixture.expand();
  const result = await fixture.read();
  assert.deepEqual(result, {status:"ok",identity:expected,quota:{tier:"free",window_days:1,models:[
    {name:first[0],rpm:[0,5],tpm:[0,250000],rpd:[0,20]},
    {name:"Gemini 3.5 Flash Lite",rpm:[1,30],tpm:[1500,1000000],rpd:[3,14400]},
    {name:"Gemma 3 27B",rpm:null,tpm:[0,100000],rpd:[0,null]},
    ...models.slice(3,30).map(([name]) => ({name,rpm:[0,0],tpm:[0,0],rpd:[0,1]})),
  ]}});
  assert.equal(fixture.clicks(), 1);
  assert.ok(!JSON.stringify(result).includes(project));
});

test("English, grouped numbers, dashes and unlimited denominators", async () => {
  const result = await page({text:"Free Tier\nPeak usage per model over the last day",
    headings:["Model","Category","RPM","TPM","RPD","Charts"],
    models:[["Gemini Transcribe 1","Live API","0 / Unlimited","1,001 / 1T","—",""],["Tools"],first]}).read();
  assert.deepEqual(result.quota.models,[{name:"Gemini Transcribe 1",rpm:[0,null],tpm:[1001,1e12],rpd:null}]);
});

test("require exact project, free tier, one-day URL and page, unambiguous headers and safe toggle", async () => {
  for (const [options, status = "invalid_data"] of [
    [{href:gemini.url}, "pending"], [{href:url + "-other"}, "account_mismatch"],
    [{href:url + "&project=" + project}], [{href:url.replace("rate-limit","api-keys")}],
    [{href:url.replace("aistudio","other")}], [{href:url.replace("1-day","7-days")}],
    [{text:title.replace("1 天","7 天")}], [{text:title.replace("免费层级","第 1 层级")},"not_free"],
    [{text:title.replace("免费层级","查看免费层级介绍")},"not_free"], [{text:"加载中"},"pending"],
    [{text:title+"\nTier 1"}, "not_free"], [{text:"Sign in"},"auth_required"],
    [{dialog:true}], [{label:"Accept terms"}], [{duplicates:true}], [{headings:header.toReversed()}],
  ]) {
    const fixture = page({checked:"false",...options});
    assert.deepEqual(await fixture.read(), {status});
    assert.equal(fixture.clicks(), 0);
  }
});

test("invalid measurements and untrusted names never become free-tier observations", async () => {
  for (const bad of ["-1 / 5", "1 / 20.5", "1.0001K / 1M", "1,23 / 10", "0 / 2T", "- / 10",
                     "1", "1 / 2 / 3", "0 / NaN", "Unlimited / 5", "0 / 1.00000000000001"]) {
    assert.deepEqual(await page({models:[[...first.slice(0,2),bad,...first.slice(3)]]}).read(), invalid);
  }
  const renamed = name => [name,...first.slice(1)];
  for (const label of ["123456789", "v123456789012x", "Project", "/projects/example",
                       "Project ID 314", "Project-ID.bin", "projectId"]) {
    assert.deepEqual(await page({models:[renamed("Gemini " + label)]}).read(), invalid);
  }
  assert.equal((await page({models:[renamed("Gemini Preview 20261215")]}).read()).status, "ok");
  for (const models of [[first,first], [renamed("Gemini " + "x".repeat(24))], [renamed("Gemini-user")],
                        [renamed("Gemini 4 <id>")], [renamed("Other")], [first.slice(0,5)],
                        [[first[0],"Live API","0 / 0","-","0 / 0",""]],
                        Array.from({length:101}, (_,i) => renamed("Gemini " + i))]) {
    assert.deepEqual(await page({models}).read(), invalid);
  }
});


test("allow decorative sort icons and over-limit peaks, never return raw cells in diagnostics", async () => {
  const headings = ["模型", "类别", "arrow_downward RPM","TPMinfo","RPD","图表"];
  const data = await page({headings, models:[["Gemini Sample","Live API","23 / 15","144.06K / 250K","0 / 500",""],[""]]}).read(true);
  assert.deepEqual(data.quota.models[0].rpm, [23,15]);
  assert.deepEqual(data.quota.models[0].tpm, [144060,250000]);
  assert.deepEqual(await page({models:[["private text"]]}).read(true), {status:"invalid_data", stage:"columns"});
  assert.deepEqual(await page({headings:header.toReversed()}).read(true), {status:"invalid_data", stage:"width"});
});

test("compact layouts omit non-quota columns without shifting one metric into another", async () => {
  for (const keep of [[0,2,3,4], [0,2,3,4,5], [0,1,2,3,4]]) {
    const {quota} = await page({headings:keep.map(i => header[i]), models:[keep.map(i => first[i])]}).read();
    assert.deepEqual(quota.models[0],{name:first[0], rpm:[0,5], tpm:[0,250000], rpd:[0,20]});
  }
  for (const bad of [["模型","RPM","TPM","TPM"], ["模型","RPD","RPM","TPM"], header.slice(0,4)]) {
    assert.deepEqual(await page({headings:bad}).read(), invalid);
  }
});

test("distinguish the AI Studio availability redirect without accepting quota from it", async () => {
  const path = "/docs/available-regions";
  const view = page({href: "https://aistudio.google.com" + path + "/?hl=en", checked:"false"});
  assert.deepEqual(await view.read(true), {status:"availability_redirect"});
  assert.equal(view.clicks(), 0);
  assert.deepEqual(await page({href:"https://example.org" + path}).read(), invalid);
  assert.deepEqual(await page({href:"https://aistudio.google.com" + path + "-other"}).read(), invalid);
});

test("resolve the single visible model switch by its associated label", async () => {
  const options = {checked:"false", label:null, ref:"model-label", linkedLabel:"所有模型"};
  const view = page(options);
  assert.deepEqual(await view.read(), {status:"pending"});
  assert.equal(view.clicks(), 1);
  view.expand();
  assert.equal((await view.read()).status, "ok");
  assert.equal((await page({...options, checked:"true", linkedLabel:"All models"}).read()).status, "ok");
  for (const change of [{external:true}, {hiddenLabel:true}, {duplicateSwitch:true}, {label:"Apply"},
    {ref:"missing"}, {ref:"model-label extra"}, {linkedLabel:"View all models in this group"}]) {
    const unsafe = page({...options, ...change});
    assert.deepEqual(await unsafe.read(true), {status:"invalid_data", stage:"switch"});
    assert.equal(unsafe.clicks(), 0);
  }
});
