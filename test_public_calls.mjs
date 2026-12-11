// Tests de la voie publique des Appels (public_calls) dans index.html.
// Même patron que test_lotc.mjs : fonctions extraites du HTML et
// évaluées avec des stubs, aucun DOM requis.
// Lancer : node --test test_public_calls.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const slice = (from, to) => {
  const a = html.indexOf(from), b = html.indexOf(to, a);
  assert.ok(a >= 0 && b > a, "extraction impossible : " + from);
  return html.slice(a, b);
};

const code = slice("const CALLS_PAGE_SIZE", "function validateImport");
const RESULT = {
  items: [{ date: "2026-12-10 11:42:26", callerid: "8195550100",
            destination: "5145550100", description: "Inbound DID",
            disposition: "ANSWERED", durationSeconds: 120, total: 0.018 }],
  total: 51, totalMinutes: 86.8833, totalCost: 0.938,
  page: 1, pageSize: 20, pages: 3,
  from: "2026-11-12", to: "2026-12-11", rangeCapped: false,
};

function makeEnv(fetchImpl) {
  const state = { cF: { q: "", direction: "all", status: "all", period: "30d" },
                  cP: 1, cS: 20, cD: null, cL: false, cM: "", cE: "",
                  data: { dids: [] } };
  const calls = [];
  const fetch = async (url, opts) => { calls.push({ url, opts }); return fetchImpl(url, opts); };
  const env = new Function("state", "fetch", "render",
    code + ";return{loadCalls,publicCalls}")(state, fetch, () => {});
  return { state, calls, ...env };
}
const okFetch = async () => ({ ok: true, json: async () => ({ ok: true, result: RESULT }) });

test("loadCalls charge le serveur SANS mot de passe ni session admin", async () => {
  const { state, calls, loadCalls } = makeEnv(okFetch);
  await loadCalls();
  assert.equal(calls.length, 1);
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.action, "public_calls");
  assert.equal(body.params.period, "30d");
  assert.equal(body.params.page, 1);
  assert.equal(body.params.pageSize, 20);
  assert.ok(!("X-Admin-Password" in (calls[0].opts.headers || {})),
            "aucun en-tête de mot de passe sur la voie publique");
  assert.equal(state.cD.total, 51);
  assert.equal(state.cD.totalMinutes, 86.8833);
  assert.equal(state.cD.totalCost, 0.938);
  assert.equal(state.cD.pages, 3);
  assert.equal(state.cL, false);
  assert.equal(state.cE, "");
});

test("loadCalls transmet la page demandée", async () => {
  const { state, calls, loadCalls } = makeEnv(okFetch);
  state.cP = 2;
  await loadCalls();
  assert.equal(JSON.parse(calls[0].opts.body).params.page, 2);
});

test("loadCalls transmet la taille de page choisie (state.cS)", async () => {
  const { state, calls, loadCalls } = makeEnv(okFetch);
  state.cS = 50;
  await loadCalls();
  assert.equal(JSON.parse(calls[0].opts.body).params.pageSize, 50);
});

test("la vue offre taille de page, compteur X–Y sur Z et première/dernière page", () => {
  const view = slice("function viewAppels", "function healthOf");
  assert.ok(view.includes('fld("calls-size","Par page"'),
            "sélecteur de taille de page présent");
  assert.ok(view.includes('" sur "'), "compteur « X–Y sur Z » présent");
  assert.ok(view.includes("data-calls-goto"),
            "boutons première/dernière page présents");
});

test("échec serveur : état d'erreur clair, pas de repli local silencieux", async () => {
  const { state, loadCalls } = makeEnv(async () =>
    ({ ok: false, status: 502, json: async () => ({ ok: false, error: "voipms_error" }) }));
  await loadCalls();
  assert.equal(state.cD, null);
  assert.equal(state.cL, false);
  assert.ok(state.cE.includes("n'a pas répondu"), "cE=" + state.cE);
});

test("échec réseau (fetch rejeté) : même état d'erreur", async () => {
  const { state, loadCalls } = makeEnv(async () => { throw new Error("offline"); });
  await loadCalls();
  assert.equal(state.cD, null);
  assert.ok(state.cE.length > 0);
});

test("le code des Appels ne dépend plus d'une session admin", () => {
  assert.ok(!code.includes("SS_PWD"), "loadCalls ne lit plus le mot de passe");
  assert.ok(!html.includes("applyLocalCalls"), "repli local supprimé");
  assert.ok(!html.includes("journal local (dernière photo"),
            "libellé « session inactive » des appels supprimé");
});

test("la vue affiche le résumé précis et le bouton Réessayer", () => {
  const view = slice("function viewAppels", "function healthOf");
  assert.ok(view.includes('ST("Appels",cd.total)'));
  assert.ok(view.includes('ST("Minutes",nf.format(cd.totalMinutes||0))'));
  assert.ok(view.includes('ST("Coût total",money4(cd.totalCost||0))'));
  assert.ok(view.includes("data-calls-retry"));
  assert.ok(view.includes("Aucun appel pour ces filtres."));
  assert.ok(view.includes("Exporter tous les appels filtrés (CSV serveur)"));
});

test("l'export CSV complet passe par la voie publique", () => {
  const exp = slice("async function exportAllCalls", "/* Appels paginés");
  assert.ok(exp.includes("publicCalls("));
  assert.ok(exp.includes('format:"csv"'));
  assert.ok(!exp.includes("voipmsCall("));
});
