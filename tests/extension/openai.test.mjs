import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../../src/chatbrowser/extension/openai.js", import.meta.url));
const { openai } = await import("data:text/javascript;base64," + source.toString("base64"));
const digest = id => createHash("sha256").update(id, "utf8").digest("hex");
const id = "proj_DemoCaseSensitive";
const expected = digest(id);
const invalid = {status: "invalid_data"};
const auth = {status: "auth_required"};
const projects = ["Project name", "Project ID", "Created"];
const billing = ["Received", "Status", "Balance", "Expires"];
const active = ["2025-05-22", "Available", "$153.27 / $200.00", "2025-06-22"];
const past = ["2025-04-22", "Inactive", "$0 / $127", "2025-05-22"];
const fakeNow = "2025-05-31T16:30:00Z";
const expectedBalance = {
  total_usd: "200.00", remaining_usd: "153.27", observed_on: "2025-06-01", expires_on: "2025-06-22",
};

function table(columns, rows, visible = true) {
  const cells = values => values.map(innerText => ({innerText}));
  const getClientRects = () => visible ? [{}] : [];
  return {
    getClientRects,
    querySelectorAll(selector) {
      if (selector.startsWith("th,")) return cells(columns);
      assert.match(selector, /^tr,/);
      return rows.map(row => ({
        getClientRects,
        querySelectorAll(selector) {
          assert.match(selector, /^td,/);
          return cells(row);
        },
      }));
    },
  };
}

// Serialize each world separately, matching executeScript's lack of a closure.
async function inject(method, {url, tables = [], text = "Credit grants\n$73.42 / $200.00", identity = expected,
  noDom = false, busy = false, timestamp = fakeNow} = {}) {
  const context = {
    location: new URL(url ?? (method === "verify" ? openai.verifyUrl : openai.url)),
    crypto: webcrypto, TextEncoder, identity,
    Date: class extends Date { static now() {return Date.parse(timestamp);} },
    document: {
      querySelector(selector) {
        assert.ok(!noDom, "unexpected DOM access");
        assert.match(selector, /main/);
        if (text == null) return null;
        return {
          innerText: text,
          getAttribute: key => String(key === "aria-busy" && busy),
          querySelectorAll(selector) {
            assert.match(selector, /^table,/);
            return tables;
          },
        };
      },
    },
  };
  return structuredClone(await runInNewContext("(" + openai[method].toString() + ")(identity)", context));
}

test("reader scope excludes all other settings, organizations, login forms and credential pages", async () => {
  assert.equal(openai.id, "openai-api-credit");
  assert.equal(openai.verifyUrl, "https://platform.openai.com/settings/organization/projects");
  assert.equal(openai.url, "https://platform.openai.com/settings/organization/billing/credit-grants");
  for (const method of ["verify", "read"]) {
    for (const url of [method === "verify" ? openai.url : openai.verifyUrl,
      "https://platform.openai.com/api-keys", "https://platform.openai.com/settings/organization/billing/overview",
      openai.url.replace("openai.com", "openai.com.example.invalid"), openai.verifyUrl.replace("https:", "http:")]) {
      assert.deepEqual(await inject(method, {url, noDom: true}), invalid);
    }
    for (const url of ["https://auth.openai.com/", "https://platform.openai.com/login"]) {
      assert.deepEqual(await inject(method, {url, noDom: true}), auth);
    }
    for (const text of [null, "", "Loading...", "加载中"]) {
      assert.deepEqual(await inject(method, {text}), {status: "pending"});
    }
    assert.deepEqual(await inject(method, {busy: true}), {status: "pending"});
    assert.deepEqual(await inject(method, {text: "Log in to the platform"}), auth);
    assert.deepEqual(await inject(method, {text: "请登录"}), auth);
  }
});

test("identity is the case-sensitive digest of a complete displayed project ID", async () => {
  const tables = [table(projects, [["First", "proj_other", "2025"], ["Test", " " + id + " ", "2025"]])];
  assert.deepEqual(await inject("verify", {tables}), {status: "ok", identity: expected});
  const lower = digest(id.toLowerCase());
  assert.deepEqual(await inject("verify", {tables, identity: lower}), {status: "account_mismatch"});
  assert.deepEqual(await inject("verify", {identity: id, noDom: true}), invalid);
  assert.deepEqual(await inject("verify", {tables: [table(["项目名称", "项目 ID"], [["测试", id]])]}),
    {status: "ok", identity: expected});
});

test("unrelated text, masked projects, hidden tables and project names never identify an organization", async () => {
  const rows = [[id, "proj_someoneElse", "2025"]];
  assert.deepEqual(await inject("verify", {text: id, tables: [table(projects, rows)]}), {status: "account_mismatch"});
  for (const tables of [[], [table(projects, [["Demo", "proj_Abcd…", "2025"]])], [table(projects, [["Demo", id, "2025"]], false)]]) {
    assert.deepEqual(await inject("verify", {text: id, tables}), invalid);
  }
});

test("ignore the summary and historical grants and return only the four visible balance fields", async () => {
  const tables = [table(billing, [past, active])];
  assert.deepEqual(await inject("read", {tables}), {status: "ok", balance: expectedBalance});
  const timestamp = "2025-05-31T15:59:59Z";
  assert.deepEqual(await inject("read", {tables, timestamp}),
    {status: "ok", balance: {...expectedBalance, observed_on: "2025-05-31"}});
  const chinese = table(["到期日", "状态", "授予日期", "余额"], [["2025年6月22日", "可用", "2025年5月22日", "$200/$200"]]);
  assert.deepEqual(await inject("read", {tables: [chinese]}),
    {status: "ok", balance: {...expectedBalance, total_usd: "200", remaining_usd: "200"}});
  const english = table(billing, [["May 22, 2025", "Available", "$0 / $200", "Jun 22, 2025"]]);
  assert.deepEqual(await inject("read", {tables: [english]}),
    {status: "ok", balance: {...expectedBalance, total_usd: "200", remaining_usd: "0"}});
});

test("only an explicit, unambiguous USD empty view can clear the prior grant", async () => {
  const text = "Promotions\nCredit Grants\nUSD\nNo credit grants found.";
  assert.deepEqual(await inject("read", {text}),
    {status: "ok", balance: {observed_on: "2025-06-01", no_grants: true}});
  assert.deepEqual(await inject("read", {text, busy: true}), {status: "pending"});
  for (const ambiguous of ["No credit grants found.", "Credit Grants\nUSD", text.replace("USD", "EUR"),
    text.replace("Credit Grants", "Other"), text + "\nError", "US$1.91\n" + text, text + "\n" + text]) {
    assert.deepEqual(await inject("read", {text: ambiguous}), invalid);
  }
  for (const rows of [[], [active], [past]]) {
    assert.deepEqual(await inject("read", {text, tables: [table(billing, rows)]}), invalid);
  }
});

test("an explicitly exhausted grant requires a single dated row with zero remaining", async () => {
  const spent = [active[0], "Exhausted", "$0.00 / $100.00", active[3]];
  const read = rows => inject("read", {tables: [table(billing, rows)]});
  assert.deepEqual(await read([spent]),
    {status: "ok", balance: {...expectedBalance, total_usd: "100.00", remaining_usd: "0.00"}});
  for (const rows of [[spent, spent], [spent, past], [[spent[0], "Inactive", spent[2], spent[3]]],
    [[spent[0], spent[1], "$0.01 / $100", spent[3]]], [[...spent.slice(0, 3), "2025-05-31"]]]) {
    assert.deepEqual(await read(rows), invalid);
  }
});

test("reject ambiguous, missing and inactive grants, spent amounts and summary-only pages", async () => {
  for (const tables of [[], [table(billing, [past])], [table(billing, [active, active])],
    [table(billing, [active]), table(billing, [active])], [table(billing, [active], false)],
    [table(["Date", "Status", "Used", "Expires"], [active])]]) {
    assert.deepEqual(await inject("read", {tables}), invalid);
  }
});

test("reject impossible dates, future and expired grants, inconsistent amounts or a different grant amount", async () => {
  for (const [column, value] of [[0, "2025-06-02"], [0, "2025-02-29"], [3, "2025-05-31"], [3, "2025-06-31"],
    [3, "Invalid date"], [1, "Expired"], [2, "$1 / $127"], [2, "€35 / €200"], [2, "$25 / $2000"], [2, "$200.01 / $200.00"],
    [2, "$1.005 / $200"], [2, "-$0.01 / $200"]]) {
    const row = [...active];
    row[column] = value;
    assert.deepEqual(await inject("read", {tables: [table(billing, [row])]}), invalid);
  }
});

test("US dollar localization and the State column use only the available row", async () => {
  const columns = ["Received", "State", "Balance", "Expires"];
  const available = ["May 22, 2025", "Available", "US$153.27\u00a0 / \u00a0US$200.00", "Jun 22, 2025"];
  const history = ["Apr 22, 2025", "Inactive", "US$0.00 / US$127.00", "-"];
  const options = {tables: [table(columns, [available, history])], text: "Credit Grants USD\nUS$173.73 / US$327.00"};
  assert.deepEqual(await inject("read", options), {status: "ok", balance: expectedBalance});
  for (const amount of ["CA$100 / CA$200", "US$10 / CA$200", "US$200.01 / US$200.00"]) {
    const row = [...available];
    row[2] = amount;
    assert.deepEqual(await inject("read", {tables:[table(columns, [row])]}), invalid);
  }
});

test("use the single active grant after a change of face value and bound its balance", async () => {
  const columns = ["Received", "State", "Balance", "Expires"];
  const current = ["May 22, 2025", "Available", "US$2.41 / US$100.00", "Jun 22, 2025"];
  const inactive = ["Apr 22, 2025", "Inactive", "US$0.00 / US$200.00", "-"];
  const read = rows => inject("read", {tables: [table(columns, rows)]});
  assert.deepEqual(await read([current, inactive]), {
    status: "ok", balance: {...expectedBalance, total_usd: "100.00", remaining_usd: "2.41"},
  });
  assert.deepEqual(await read([current, active]), invalid);
  assert.deepEqual(await read([[current[0], current[1], "$100.01 / $100", current[3]]]), invalid);
});
