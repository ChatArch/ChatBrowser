import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

// Load the exact MV3 module independently of Node's default .js module type.
const source = await readFile(new URL("../../src/chatbrowser/extension/azure.js", import.meta.url));
const { azure } = await import("data:text/javascript;base64," + source.toString("base64"));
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
