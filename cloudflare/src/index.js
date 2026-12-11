// Good won — Cloudflare Worker port of ../api/admin.py (Vercel Python).
// Credentials come ONLY from Worker secrets/vars set by the owner:
//   VOIPMS_API_USERNAME, VOIPMS_API_PASSWORD, VOIPMS_SIP_ACCOUNT, ADMIN_PASSWORD
// Never hardcode or log them. Same contract as the Python version:
//   GET  /api/admin?action=snapshot  public live snapshot, CORS *, cache 60 s
//   GET  /api/admin                  config status (names of missing vars only)
//   POST /api/admin                  {"action":..., "params":{...}} + X-Admin-Password
// Allowlisted actions only; no order/cancel/delete/billing, no passthrough.
// Everything else is served from static assets (public/index.html, unchanged).

const API_URL = "https://voip.ms/api/v1/rest.php";
const REQUIRED_ENV = ["VOIPMS_API_USERNAME", "VOIPMS_API_PASSWORD", "ADMIN_PASSWORD"];
const ALL_ENV = [...REQUIRED_ENV, "VOIPMS_SIP_ACCOUNT"];
const MAX_BODY = 16384;
const DID_RE = /^\d{10}$/;
const DST_RE = /^1?\d{10}$/;
const POP_RE = /^\d{1,4}$/;
const ROUTING_RE =
  /^(account|subaccount|queue|ringgroup|ivr|voicemail|callback|forwarding|trunk):[A-Za-z0-9_.\-]{1,64}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const SIP_RE = /^[A-Za-z0-9_.\-]{1,64}$/;
const STATUS_CODE_RE = /^[a-z0-9_]{1,64}$/;

const VOIPMS_ERROR_MESSAGES = {
  ip_not_enabled:
    "IP de sortie Cloudflare non autorisée chez VoIP.ms (ip_not_enabled) : " +
    "autorise l'IP de sortie du Worker dans le portail VoIP.ms " +
    "(Enable IP Addresses), puis réessaie. " +
    "Cette IP n'est pas garantie fixe ni unique (egress Cloudflare distribué).",
};

export class VoipmsError extends Error {
  constructor(code) {
    super(VOIPMS_ERROR_MESSAGES[code] || "VoIP.ms a retourné une erreur : " + code);
    this.code = code;
  }
}
export class BadParams extends Error {}
export class SmsDeliveryStateUnknown extends Error {}

const envVal = (env, name) => String((env && env[name]) || "").trim();
const missingEnv = (env) => REQUIRED_ENV.filter((n) => !envVal(env, n));

export function sanitize(value) {
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (!["api_password", "password", "api_username"].includes(k.toLowerCase()))
        out[k] = sanitize(v);
    }
    return out;
  }
  return value;
}

export async function apiCall(env, method, params = {}, fetchImpl = fetch) {
  const query = new URLSearchParams({
    api_username: envVal(env, "VOIPMS_API_USERNAME"),
    api_password: envVal(env, "VOIPMS_API_PASSWORD"),
    method,
  });
  for (const [k, v] of Object.entries(params))
    if (v !== null && v !== undefined) query.set(k, String(v));
  const resp = await fetchImpl(API_URL + "?" + query.toString(), {
    headers: { "User-Agent": "good-one-admin/1.0" },
  });
  const result = sanitize(await resp.json());
  if (result && typeof result === "object") {
    const status = result.status;
    if (status !== undefined && status !== null && status !== "success") {
      const code = String(status);
      throw new VoipmsError(STATUS_CODE_RE.test(code) ? code : "voipms_error");
    }
  }
  return result;
}

// --- America/Toronto clock (Workers run in UTC) ---
export function torontoNow(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  // Offset: difference between Toronto wall time read as UTC and real UTC.
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const offsetMin = Math.round((asUtc - date.getTime()) / 60000);
  const sign = offsetMin < 0 ? "-" : "+";
  const abs = Math.abs(offsetMin);
  const offset =
    sign + String(Math.floor(abs / 60)).padStart(2, "0") + ":" +
    String(abs % 60).padStart(2, "0");
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    iso: `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${offset}`,
    offsetHours: Math.trunc(offsetMin / 60),
  };
}

function needDid(params) {
  const did = String(params.did ?? "").trim();
  if (!DID_RE.test(did)) throw new BadParams("did doit contenir exactement 10 chiffres");
  return did;
}
function asBool(value, name) {
  if (typeof value === "boolean") return value;
  if ([1, "1", "true", "yes", "on"].includes(value)) return true;
  if ([0, "0", "false", "no", "off", null, undefined].includes(value)) return false;
  throw new BadParams(name + " doit être booléen");
}

async function callTolerant(env, method, params, fetchImpl) {
  try {
    return { ok: true, result: await apiCall(env, method, params, fetchImpl) };
  } catch (exc) {
    if (exc instanceof VoipmsError)
      return { ok: false, error: exc.code, message: exc.message };
    return {
      ok: false,
      error: (exc.constructor.name + ": " + String(exc.message || exc)).slice(0, 200),
    };
  }
}

async function callSubaccounts(env, fetchImpl) {
  // getSubAccounts without params = all subaccounts. No subaccount (main
  // SIP account only) returns status "no_account": normal empty state.
  const part = await callTolerant(env, "getSubAccounts", {}, fetchImpl);
  if (!part.ok && part.error === "no_account")
    return {
      ok: true, empty: true,
      result: { status: "success", subaccounts: [] },
      message: "Aucun sous-compte (compte principal seulement).",
    };
  return part;
}

const ACTIONS = {
  ip: (env, _p, f) => apiCall(env, "getIP", {}, f),
  status: async (env, _p, f) => {
    const sip = envVal(env, "VOIPMS_SIP_ACCOUNT");
    const [balance, dids, registration, subaccounts] = await Promise.all([
      callTolerant(env, "getBalance", {}, f),
      callTolerant(env, "getDIDsInfo", {}, f),
      sip
        ? callTolerant(env, "getRegistrationStatus", { account: sip }, f)
        : Promise.resolve({ ok: false, error: "VOIPMS_SIP_ACCOUNT manquant" }),
      callSubaccounts(env, f),
    ]);
    const result = { balance, dids, registration, subaccounts };
    if (Object.values(result).some((p) => p && p.error === "ip_not_enabled")) {
      result.error = "ip_not_enabled";
      result.message = VOIPMS_ERROR_MESSAGES.ip_not_enabled;
    }
    return result;
  },
  cdr: (env, _p, f) => {
    const today = torontoNow().date;
    return apiCall(env, "getCDR", {
      date_from: today, date_to: today,
      answered: 1, noanswer: 1, busy: 1, failed: 1, timezone: -5,
    }, f);
  },
  set_sms: async (env, params, f) => {
    const did = needDid(params);
    if (!("enable" in params)) throw new BadParams("enable requis");
    const enable = asBool(params.enable, "enable");
    // Client delivery params ignored on purpose: current delivery re-read
    // server-side and resent unchanged; unknown state -> refuse the write.
    const delivery = await currentSmsDelivery(env, did, f);
    return apiCall(env, "setSMS", {
      did,
      enable: enable ? 1 : 0,
      email_enabled: delivery.email_enabled ? 1 : 0,
      email_address: delivery.email_address || null,
      sms_sipaccount: delivery.sms_sipaccount || null,
      sms_sipaccount_enabled: delivery.sms_sipaccount_enabled ? 1 : 0,
    }, f);
  },
  set_routing: (env, params, f) => {
    const did = needDid(params);
    const routing = String(params.routing ?? "").trim();
    if (!ROUTING_RE.test(routing))
      throw new BadParams("routing invalide (format attendu : account:<id>)");
    return apiCall(env, "setDIDRouting", { did, routing }, f);
  },
  set_pop: (env, params, f) => {
    const did = needDid(params);
    const pop = String(params.pop ?? "").trim();
    if (!POP_RE.test(pop)) throw new BadParams("pop doit être numérique");
    return apiCall(env, "setDIDPOP", { did, pop }, f);
  },
  send_sms: (env, params, f) => {
    const did = needDid(params);
    const dst = String(params.dst ?? "").trim();
    if (!DST_RE.test(dst))
      throw new BadParams("dst doit contenir 10 chiffres (ou 11 avec le 1)");
    const message = String(params.message ?? "");
    if (!message.trim() || message.length > 320)
      throw new BadParams("message requis, 320 caractères max");
    return apiCall(env, "sendSMS", { did, dst, message }, f);
  },
};

// SMS delivery field aliases in getDIDsInfo are undocumented; require a
// complete, unambiguous current state before writing (same rule as Python).
const SMS_EMAIL_ENABLED_FIELDS = ["sms_email_enabled", "email_enabled"];
const SMS_EMAIL_FIELDS = ["sms_email", "email_address", "sms_email_address"];
const SMS_SIP_ENABLED_FIELDS = ["sms_sipaccount_enabled", "sms_sip_enabled"];
const SMS_SIP_FIELDS = ["sms_sipaccount", "sms_sip_account"];

function parseBoolStrict(value) {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === "1") return true;
  if (value === 0 || value === "0") return false;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (["true", "yes", "on"].includes(v)) return true;
    if (["false", "no", "off"].includes(v)) return false;
  }
  return null;
}
const unknownDelivery = (detail) =>
  new SmsDeliveryStateUnknown(
    "État de livraison SMS actuel illisible pour ce numéro (" + detail +
    ") : écriture refusée pour ne pas couper la livraison existante " +
    "(courriel/SIP). Aucun changement envoyé à VoIP.ms.");

function currentFlag(row, fields, label) {
  const parsed = [];
  for (const name of fields) {
    if (name in row && row[name] !== null && row[name] !== "") {
      const value = parseBoolStrict(row[name]);
      if (value === null) throw unknownDelivery(label + " illisible");
      parsed.push(value);
    }
  }
  if (!parsed.length) throw unknownDelivery(label + " absent de getDIDsInfo");
  if (new Set(parsed).size > 1) throw unknownDelivery(label + " contradictoire");
  return parsed[0];
}
function currentText(row, fields, label, pattern, required) {
  const values = new Set(
    fields
      .filter((n) => n in row && row[n] !== null && row[n] !== "" && String(row[n]).trim())
      .map((n) => String(row[n]).trim()));
  if (values.size > 1) throw unknownDelivery(label + " contradictoire");
  const value = values.size ? [...values][0] : "";
  if (value && !pattern.test(value)) throw unknownDelivery(label + " illisible");
  if (required && !value)
    throw unknownDelivery(label + " absent alors que la livraison est activée");
  return value;
}

export async function currentSmsDelivery(env, did, fetchImpl = fetch) {
  const info = await apiCall(env, "getDIDsInfo", {}, fetchImpl);
  const rows = rowsOf(info && info.dids);
  if (!rows.length && !(info && (Array.isArray(info.dids) || typeof info.dids === "object")))
    throw unknownDelivery("réponse getDIDsInfo sans liste de numéros");
  const row = rows.find((r) => String(r.did ?? "").trim() === did);
  if (!row) throw unknownDelivery("numéro absent de getDIDsInfo");
  const emailEnabled = currentFlag(row, SMS_EMAIL_ENABLED_FIELDS, "livraison courriel");
  const sipEnabled = currentFlag(row, SMS_SIP_ENABLED_FIELDS, "livraison SIP");
  return {
    email_enabled: emailEnabled,
    email_address: currentText(row, SMS_EMAIL_FIELDS, "adresse courriel SMS", EMAIL_RE, emailEnabled),
    sms_sipaccount_enabled: sipEnabled,
    sms_sipaccount: currentText(row, SMS_SIP_FIELDS, "compte SIP SMS", SIP_RE, sipEnabled),
  };
}

// --- Public live snapshot (same shape as data.json / Python build_snapshot) ---
const rowsOf = (value) =>
  (Array.isArray(value) ? value : value && typeof value === "object" ? Object.values(value) : [])
    .filter((r) => r && typeof r === "object");
const firstOf = (value) => rowsOf(value)[0] || (value && typeof value === "object" ? value : {});
const num = (value, dflt = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : dflt;
};
const truthy = (value) => ["1", "yes", "true", "y", "on"].includes(String(value).trim().toLowerCase());
const round4 = (n) => Math.round(n * 10000) / 10000;

export async function buildSnapshot(env, fetchImpl = fetch, now = torontoNow()) {
  const sip = envVal(env, "VOIPMS_SIP_ACCOUNT");
  const [balanceResp, didsResp, cdrResp, regResp] = await Promise.all([
    apiCall(env, "getBalance", {}, fetchImpl),
    apiCall(env, "getDIDsInfo", {}, fetchImpl),
    apiCall(env, "getCDR", {
      date_from: now.date, date_to: now.date,
      answered: 1, noanswer: 1, busy: 1, failed: 1, timezone: now.offsetHours,
    }, fetchImpl),
    sip ? apiCall(env, "getRegistrationStatus", { account: sip }, fetchImpl) : {},
  ]);
  const bal = firstOf(balanceResp.balance ?? balanceResp);
  const dids = rowsOf(didsResp.dids).map((d) => ({
    number: String(d.did ?? ""),
    description: String(d.description ?? ""),
    routing: String(d.routing ?? ""),
    pop: String(d.pop ?? ""),
    smsEnabled: truthy(d.sms_enabled ?? 0),
    nextBilling: String(d.next_billing ?? ""),
    twoFactorStatus: "unknown",
  }));
  const didNumbers = new Set(dids.map((d) => d.number));
  const c = { answered: 0, noAnswer: 0, failed: 0, busy: 0, inbound: 0, outbound: 0 };
  let secondsTotal = 0, costTotal = 0;
  const recent = [];
  for (const row of rowsOf(cdrResp.cdr)) {
    const disposition = String(row.disposition ?? "").toUpperCase();
    const key = { ANSWERED: "answered", "NO ANSWER": "noAnswer", NOANSWER: "noAnswer", BUSY: "busy" }[disposition] || "failed";
    c[key] += 1;
    if (key === "busy") c.failed += 1;
    const destination = String(row.destination ?? "");
    const description = String(row.description ?? "");
    const isInbound = description.toUpperCase().startsWith("IN") || didNumbers.has(destination);
    c[isInbound ? "inbound" : "outbound"] += 1;
    const seconds = Math.trunc(num(row.seconds ?? row.duration ?? 0));
    const total = num(row.total ?? 0);
    secondsTotal += seconds;
    costTotal += total;
    recent.push({
      date: String(row.date ?? ""),
      callerid: String(row.callerid ?? ""),
      destination, description,
      disposition: disposition || "UNKNOWN",
      durationSeconds: seconds,
      total,
      direction: isInbound ? "inbound" : "outbound",
    });
  }
  recent.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const reg = firstOf(regResp.registrations ?? regResp.registration ?? regResp);
  return {
    status: "ok",
    measuredAt: now.iso,
    account: {
      sipAccount: sip,
      registered: truthy(reg.registered ?? regResp.registered ?? "no"),
      server: String(reg.server_hostname ?? reg.server ?? ""),
      pop: String(reg.server_pop ?? reg.pop ?? ""),
      clientApp: String(reg.useragent ?? ""),
      protocol: String(reg.transport ?? reg.protocol ?? ""),
      registerNext: String(reg.register_next ?? ""),
    },
    balance: num(bal.current_balance ?? balanceResp.current_balance ?? 0),
    dids,
    cdr: { total: recent.length, minutes: round4(secondsTotal / 60), cost: round4(costTotal), ...c },
    recentCalls: recent.slice(0, 50),
  };
}

let snapCache = { at: 0, payload: null };
export function _resetSnapCache() { snapCache = { at: 0, payload: null }; }
export async function publicSnapshot(env, fetchImpl = fetch) {
  if (snapCache.payload && Date.now() - snapCache.at < 60000) return snapCache.payload;
  const payload = sanitize(await buildSnapshot(env, fetchImpl));
  snapCache = { at: Date.now(), payload };
  return payload;
}

function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const ba = enc.encode(a), bb = enc.encode(b);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < Math.max(ba.length, bb.length); i++)
    diff |= (ba[i] || 0) ^ (bb[i] || 0);
  return diff === 0;
}

// Pure-ish core for unit tests. Returns [statusCode, payloadObject].
export async function handleRequest(env, method, headers, bodyText, path = "", fetchImpl = fetch) {
  const hdrs = {};
  for (const [k, v] of Object.entries(headers || {})) hdrs[String(k).toLowerCase()] = String(v);
  if (method === "GET") {
    if ((path || "").includes("action=snapshot")) {
      if (!envVal(env, "VOIPMS_API_USERNAME") || !envVal(env, "VOIPMS_API_PASSWORD"))
        return [503, { ok: false, error: "not_configured" }];
      try {
        return [200, await publicSnapshot(env, fetchImpl)];
      } catch (exc) {
        if (exc instanceof VoipmsError)
          return [502, { ok: false, error: exc.code, message: exc.message }];
        return [502, { ok: false, error: "voipms_error",
          message: (exc.constructor.name + ": " + String(exc.message || exc)).slice(0, 300) }];
      }
    }
    const missing = ALL_ENV.filter((n) => !envVal(env, n));
    return [200, { ok: true, configured: missingEnv(env).length === 0, missing }];
  }
  if (method !== "POST") return [405, { ok: false, error: "method_not_allowed" }];
  const missing = missingEnv(env);
  if (missing.length) return [503, { ok: false, error: "not_configured", missing }];
  if (!timingSafeEqual(hdrs["x-admin-password"] || "", envVal(env, "ADMIN_PASSWORD")))
    return [401, { ok: false, error: "unauthorized" }];
  if (bodyText === null || bodyText === undefined || bodyText.length > MAX_BODY)
    return [400, { ok: false, error: "invalid_body" }];
  let payload;
  try { payload = JSON.parse(bodyText); }
  catch { return [400, { ok: false, error: "invalid_json" }]; }
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return [400, { ok: false, error: "invalid_json" }];
  const action = payload.action;
  const params = payload.params || {};
  if (!(action in ACTIONS))
    return [400, { ok: false, error: "action_not_allowed", action }];
  if (!params || typeof params !== "object" || Array.isArray(params))
    return [400, { ok: false, error: "invalid_params" }];
  try {
    const result = await ACTIONS[action](env, params, fetchImpl);
    return [200, { ok: true, action, result: sanitize(result) }];
  } catch (exc) {
    if (exc instanceof BadParams)
      return [400, { ok: false, error: "invalid_params", message: exc.message }];
    if (exc instanceof SmsDeliveryStateUnknown)
      return [409, { ok: false, error: "sms_delivery_state_unknown", message: exc.message }];
    if (exc instanceof VoipmsError)
      return [502, { ok: false, error: exc.code, message: exc.message }];
    return [502, { ok: false, error: "voipms_error",
      message: (exc.constructor.name + ": " + String(exc.message || exc)).slice(0, 300) }];
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/admin") {
      const headers = Object.fromEntries(request.headers.entries());
      const body = request.method === "POST" ? await request.text() : "";
      const [code, payload] = await handleRequest(
        env, request.method, headers, body, url.pathname + url.search);
      const respHeaders = {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      };
      if (url.searchParams.get("action") === "snapshot")
        respHeaders["Access-Control-Allow-Origin"] = "*";
      return new Response(JSON.stringify(payload), { status: code, headers: respHeaders });
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Not found", { status: 404 });
  },
};
