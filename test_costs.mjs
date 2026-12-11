// Tests unitaires des tendances de coûts (fonction costTrends de
// index.html, onglet Santé, Lot B). La fonction est extraite du HTML
// et évaluée avec photos/measuredPhotos/parseDate/state stubés :
// aucun DOM requis. Lancer : node --test test_costs.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const start = html.indexOf("function costTrends()");
const end = html.indexOf("function viewSante", start);
assert.ok(start >= 0 && end > start, "costTrends introuvable dans index.html");
const code = html.slice(start, end);

const parseDate = (s) => {
  if (!s) return null;
  const d = new Date(String(s).replace(" ", "T"));
  return isNaN(d) ? null : d;
};

function makeEnv(rows, data) {
  const state = { data };
  const photos = () => rows;
  const measuredPhotos = (ps) => ps.filter((p) => !p.archive);
  return new Function(
    "photos", "measuredPhotos", "parseDate", "state",
    code + ";return{costTrends}"
  )(photos, measuredPhotos, parseDate, state);
}

const photo = (measuredAt, cost) => ({ measuredAt, cost, archive: false });

test("deux jours : max par jour, total, moyenne, projection", () => {
  const rows = [
    photo("2026-12-10T08:00:00-05:00", 0.10),
    photo("2026-12-10T20:00:00-05:00", 0.30), // max du 10
    photo("2026-12-11T08:00:00-05:00", 0.05),
    photo("2026-12-11T09:00:00-05:00", 0.25), // max du 11
  ];
  const { costTrends } = makeEnv(rows, {
    balance: 5.50, measuredAt: "2026-12-11T09:00:00-05:00",
  });
  const ct = costTrends();
  assert.ok(ct);
  assert.equal(ct.n, 2);
  assert.deepEqual(ct.days.map((d) => d.k), ["2026-12-10", "2026-12-11"]);
  assert.deepEqual(ct.days.map((d) => d.cost), [0.30, 0.25]);
  assert.ok(Math.abs(ct.total - 0.55) < 1e-9);
  assert.ok(Math.abs(ct.rate - 0.275) < 1e-9);
  assert.ok(Math.abs(ct.daysLeft - 20) < 1e-9);
  const expected = new Date("2026-12-11T09:00:00-05:00").getTime() + 20 * 864e5;
  assert.equal(ct.exhaust, expected);
});

test("coût descendant dans la journée : le max gagne, pas la dernière", () => {
  const rows = [
    photo("2026-12-10T08:00:00-05:00", 0.40),
    photo("2026-12-10T20:00:00-05:00", 0.10),
    photo("2026-12-11T08:00:00-05:00", 0.20),
    photo("2026-12-11T09:00:00-05:00", 0.20),
  ];
  const { costTrends } = makeEnv(rows, {
    balance: 3, measuredAt: "2026-12-11T09:00:00-05:00",
  });
  const ct = costTrends();
  assert.equal(ct.days[0].cost, 0.40);
  assert.ok(Math.abs(ct.total - 0.60) < 1e-9);
});

test("aucune dépense mesurée : total 0, projection null (rien d'inventé)", () => {
  const rows = [
    photo("2026-12-10T08:00:00-05:00", 0),
    photo("2026-12-11T08:00:00-05:00", 0),
  ];
  const { costTrends } = makeEnv(rows, {
    balance: 9.42, measuredAt: "2026-12-11T08:00:00-05:00",
  });
  const ct = costTrends();
  assert.ok(ct);
  assert.equal(ct.total, 0);
  assert.equal(ct.daysLeft, null);
  assert.equal(ct.exhaust, null);
});

test("données insuffisantes : null", () => {
  const one = [photo("2026-12-11T08:00:00-05:00", 0.5)];
  assert.equal(
    makeEnv(one, { balance: 9, measuredAt: "2026-12-11T08:00:00-05:00" })
      .costTrends(),
    null
  );
  const noCost = [
    photo("2026-12-10T08:00:00-05:00", null),
    photo("2026-12-11T08:00:00-05:00", null),
  ];
  assert.equal(
    makeEnv(noCost, { balance: 9, measuredAt: "2026-12-11T08:00:00-05:00" })
      .costTrends(),
    null
  );
});

test("photos d'archive exclues du calcul", () => {
  const rows = [
    { measuredAt: "2026-12-01T08:00:00-05:00", archive: true },
    photo("2026-12-10T08:00:00-05:00", 0.20),
    photo("2026-12-11T08:00:00-05:00", 0.10),
  ];
  const { costTrends } = makeEnv(rows, {
    balance: 3, measuredAt: "2026-12-11T08:00:00-05:00",
  });
  const ct = costTrends();
  assert.equal(ct.n, 2);
  assert.ok(Math.abs(ct.total - 0.30) < 1e-9);
});
