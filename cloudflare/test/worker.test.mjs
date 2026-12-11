// Local offline tests: node --test test/   (fetch is mocked, no network)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { handleRequest, torontoNow, _resetSnapCache } from "../src/index.js";

const ENV = {
  VOIPMS_API_USERNAME: "user@example.com",
  VOIPMS_API_PASSWORD: "fake-api-password",
  VOIPMS_SIP_ACCOUNT: "100000",
  ADMIN_PASSWORD: "fake-admin-password",
};
const DID = "5145550100";

let responses, calls;
function mockFetch(url) {
  const method = new URL(url).searchParams.get("method");
  calls.push(method);
  return Promise.resolve({
    json: () => Promise.resolve(responses[method] ?? { status: "success" }),
  });
}
beforeEach(() => {
  _resetSnapCache();
  calls = [];
  responses = {
    getBalance: { status: "success", balance: { current_balance: "12.3400" } },
    getDIDsInfo: { status: "success", dids: [{
      did: DID, description: "Montreal, QC", routing: "account:100000",
      pop: "105", sms_enabled: "1", next_billing: "2027-01-10",
      sms_email_enabled: "1", sms_email: "user@example.com",
      sms_sipaccount_enabled: "1", sms_sipaccount: "100000",
    }]},
    getCDR: { status: "success", cdr: [
      { date: "2026-12-10 11:42:26", callerid: "8195550100", destination: DID,
        description: "Inbound DID", disposition: "NO ANSWER", seconds: "0", total: "0" },
      { date: "2026-12-10 10:00:00", callerid: DID, destination: "8195550100",
        description: "Outbound", disposition: "ANSWERED", seconds: "120", total: "0.018" },
    ]},
    getRegistrationStatus: { status: "success", registrations: [{
      registered: "yes", server_hostname: "ca.voip.ms", server_pop: "105",
      useragent: "Acrobits SIPIS", transport: "UDP",
      register_next: "2026-12-10 21:57:57",
    }]},
    getSubAccounts: { status: "no_account" },
    getIP: { status: "success", ip: "203.0.113.7" },
    setSMS: { status: "success" },
  };
});

test("snapshot shape, no credentials", async () => {
  const [code, payload] = await handleRequest(
    ENV, "GET", {}, "", "/api/admin?action=snapshot", mockFetch);
  assert.equal(code, 200, JSON.stringify(payload));
  assert.equal(payload.status, "ok");
  assert.equal(payload.account.registered, true);
  assert.equal(payload.account.server, "ca.voip.ms");
  assert.equal(payload.balance, 12.3400);
  assert.equal(payload.dids[0].number, DID);
  assert.equal(payload.dids[0].smsEnabled, true);
  assert.equal(payload.cdr.total, 2);
  assert.equal(payload.cdr.answered, 1);
  assert.equal(payload.cdr.noAnswer, 1);
  assert.equal(payload.cdr.inbound, 1);
  assert.equal(payload.cdr.minutes, 2);
  assert.equal(payload.recentCalls[0].direction, "inbound");
  const blob = JSON.stringify(payload);
  assert.ok(!blob.includes(ENV.VOIPMS_API_PASSWORD));
  assert.ok(!blob.includes(ENV.ADMIN_PASSWORD));
  assert.ok(!blob.includes("api_password"));
});

test("snapshot cached 60s", async () => {
  await handleRequest(ENV, "GET", {}, "", "/api/admin?action=snapshot", mockFetch);
  const first = [...calls];
  await handleRequest(ENV, "GET", {}, "", "/api/admin?action=snapshot", mockFetch);
  assert.deepEqual(calls, first);
});

test("plain GET is config status only", async () => {
  const [code, payload] = await handleRequest(ENV, "GET", {}, "", "/api/admin", mockFetch);
  assert.equal(code, 200);
  assert.equal(payload.configured, true);
  assert.deepEqual(payload.missing, []);
});

test("snapshot not configured -> 503, no API call", async () => {
  const [code] = await handleRequest({}, "GET", {}, "", "/api/admin?action=snapshot", mockFetch);
  assert.equal(code, 503);
  assert.deepEqual(calls, []);
});

test("ip_not_enabled surfaces as 502 with code", async () => {
  responses.getBalance = { status: "ip_not_enabled" };
  const [code, payload] = await handleRequest(
    ENV, "GET", {}, "", "/api/admin?action=snapshot", mockFetch);
  assert.equal(code, 502);
  assert.equal(payload.error, "ip_not_enabled");
});

test("wrong admin password -> 401, no API call", async () => {
  const [code] = await handleRequest(ENV, "POST",
    { "x-admin-password": "wrong" },
    JSON.stringify({ action: "ip", params: {} }), "/api/admin", mockFetch);
  assert.equal(code, 401);
  assert.deepEqual(calls, []);
});

test("forbidden action rejected, no API call", async () => {
  const [code, payload] = await handleRequest(ENV, "POST",
    { "x-admin-password": ENV.ADMIN_PASSWORD },
    JSON.stringify({ action: "orderDID", params: {} }), "/api/admin", mockFetch);
  assert.equal(code, 400);
  assert.equal(payload.error, "action_not_allowed");
  assert.deepEqual(calls, []);
});

test("status normalizes no_account subaccounts to empty", async () => {
  const [code, payload] = await handleRequest(ENV, "POST",
    { "x-admin-password": ENV.ADMIN_PASSWORD },
    JSON.stringify({ action: "status", params: {} }), "/api/admin", mockFetch);
  assert.equal(code, 200, JSON.stringify(payload));
  assert.equal(payload.result.subaccounts.ok, true);
  assert.equal(payload.result.subaccounts.empty, true);
});

test("set_sms preserves email+SIP delivery", async () => {
  let setSmsUrl = "";
  const spy = (url) => {
    if (new URL(url).searchParams.get("method") === "setSMS") setSmsUrl = url;
    return mockFetch(url);
  };
  const [code] = await handleRequest(ENV, "POST",
    { "x-admin-password": ENV.ADMIN_PASSWORD },
    JSON.stringify({ action: "set_sms", params: { did: DID, enable: true } }),
    "/api/admin", spy);
  assert.equal(code, 200);
  const q = new URL(setSmsUrl).searchParams;
  assert.equal(q.get("email_enabled"), "1");
  assert.equal(q.get("email_address"), "user@example.com");
  assert.equal(q.get("sms_sipaccount_enabled"), "1");
  assert.equal(q.get("sms_sipaccount"), "100000");
});

test("set_sms refuses when delivery state absent", async () => {
  responses.getDIDsInfo.dids[0] = { did: DID, sms_enabled: "1" };
  const [code, payload] = await handleRequest(ENV, "POST",
    { "x-admin-password": ENV.ADMIN_PASSWORD },
    JSON.stringify({ action: "set_sms", params: { did: DID, enable: false } }),
    "/api/admin", mockFetch);
  assert.equal(code, 409);
  assert.equal(payload.error, "sms_delivery_state_unknown");
  assert.ok(!calls.includes("setSMS"));
});

test("torontoNow winter offset -05:00, summer -04:00", () => {
  const winter = torontoNow(new Date("2026-12-10T03:00:00Z"));
  assert.equal(winter.date, "2026-12-09");
  assert.ok(winter.iso.endsWith("-05:00"), winter.iso);
  assert.equal(winter.offsetHours, -5);
  const summer = torontoNow(new Date("2026-07-10T03:00:00Z"));
  assert.equal(summer.date, "2026-07-09");
  assert.ok(summer.iso.endsWith("-04:00"), summer.iso);
  assert.equal(summer.offsetHours, -4);
});
