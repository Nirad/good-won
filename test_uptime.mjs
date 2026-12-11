// Tests unitaires du calcul de disponibilité (fonction uptime + fmtDur
// de index.html, onglet Santé). La fonction est extraite du fichier HTML
// et évaluée avec photos/parseDate/state stubés : aucun DOM requis.
// Lancer : node --test test_uptime.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const start = html.indexOf("function uptime()");
const fmtAt = html.indexOf("const fmtDur", start);
assert.ok(start >= 0 && fmtAt > start, "uptime/fmtDur introuvables dans index.html");
const code = html.slice(start, html.indexOf("};", fmtAt) + 2);

const parseDate = (s) => {
  if (!s) return null;
  const d = new Date(String(s).replace(" ", "T"));
  return isNaN(d) ? null : d;
};

function makeEnv(rows, measuredAt) {
  const state = { data: { measuredAt } };
  const photos = () => rows;
  return new Function("photos", "parseDate", "state", code + ";return{uptime,fmtDur}")(
    photos,
    parseDate,
    state
  );
}

// Lignes de photos espacées de `stepMin` minutes entre start et end,
// registered=false dans les intervalles [a,b) donnés en minutes avant end.
function series(endIso, days, stepMin, downRanges = []) {
  const end = new Date(endIso).getTime();
  const rows = [];
  for (let t = end - days * 86400e3; t <= end; t += stepMin * 6e4) {
    const before = (end - t) / 6e4; // minutes avant la fin
    const down = downRanges.some(([a, b]) => before < a && before >= b);
    rows.push({ measuredAt: new Date(t).toISOString(), registered: !down });
  }
  return rows;
}

const END = "2026-12-11T17:00:00.000Z";

test("toujours enregistré : 100 % partout, aucune chute", () => {
  const { uptime } = makeEnv(series(END, 8, 2), END);
  const u = uptime();
  assert.ok(u && u.w24 && u.w7);
  assert.equal(u.w24.p, 100);
  assert.equal(u.w7.p, 100);
  assert.equal(u.w7.f, 0);
  assert.equal(u.w7.d, 0);
  assert.equal(u.l, null);
});

test("chute de 30 min il y a 2 h : % pondéré, 1 chute, durée retrouvée", () => {
  const { uptime, fmtDur } = makeEnv(series(END, 8, 2, [[120, 90]]), END);
  const u = uptime();
  assert.ok(u && u.w24 && u.w7);
  assert.ok(Math.abs(u.w24.p - (1410 / 1440) * 100) < 0.01, "w24.p=" + u.w24.p);
  assert.equal(u.w7.f, 1);
  assert.equal(u.w7.d, 30 * 6e4);
  assert.ok(u.l && u.l.d === 30 * 6e4);
  assert.equal(fmtDur(u.l.d), "30 min");
});

test("chute en cours : durée null, état désenregistré prolongé jusqu'à measuredAt", () => {
  const { uptime } = makeEnv(series(END, 8, 2, [[45, 0]]), END);
  const u = uptime();
  assert.ok(u && u.l);
  assert.equal(u.l.d, null);
  assert.equal(u.w24.d, 44 * 6e4); // chute détectée à la ligne de 44 min avant la fin
});

test("historique trop court pour 7 j : w7 null, w24 valide", () => {
  const { uptime } = makeEnv(series(END, 2, 2), END);
  const u = uptime();
  assert.ok(u);
  assert.equal(u.w7, null);
  assert.ok(u.w24 && Math.abs(u.w24.p - 100) < 0.01);
});

test("une seule photo : uptime null (rien d'inventé)", () => {
  const { uptime } = makeEnv([{ measuredAt: END, registered: true }], END);
  assert.equal(uptime(), null);
});

test("fmtDur : formats lisibles", () => {
  const { fmtDur } = makeEnv([], END);
  assert.equal(fmtDur(45 * 6e4), "45 min");
  assert.equal(fmtDur(60 * 6e4), "1 h 00");
  assert.equal(fmtDur(83 * 6e4), "1 h 23");
  assert.equal(fmtDur(26 * 3600e3 + 10 * 6e4), "26 h 10");
});
