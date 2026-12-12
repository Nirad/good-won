#!/usr/bin/env python3
"""Garde-fou de parité entre les deux canaux de deploy_vercel.py.

Le canal par fichiers (upload_file + create_deployment par références)
a déjà dégradé la production : il déployait une structure différente
du canal inline éprouvé (index.html splitté en squelette + app.css +
app.js), et la fonction api/admin.py n'était plus routée (son code
source était servi en statique, /api/admin?action=snapshot → 404).

Ces tests comparent, hors-ligne et sans aucun appel Vercel, la
structure produite par les deux canaux à partir des mêmes fichiers
envoyés (build_files) :

- même liste de fichiers, dans le même ordre;
- contenu effectif identique fichier par fichier (les références
  {sha, size} du canal par fichiers sont résolues contre les uploads
  planifiés et doivent retomber sur les octets exacts du canal
  inline);
- vercel.json identique (octets et objet JSON parsé);
- fonction api routée à l'identique : api/admin.py présent au même
  chemin, avec le même contenu, dans les deux canaux, et aucun autre
  écart sous api/;
- aucun artefact de split (app.css / app.js) dans le canal par
  fichiers;
- chaque argument CLI du canal par fichiers (uploads et
  create_deployment) reste sous la cible PLAN_LIMIT (120 Ko, marge
  sous le MAX_ARG dur de 130 Ko), sinon le canal redevient
  inutilisable dès qu'un fichier grossit et le test doit le dire;
- le plan refuse (None) plutôt que d'émettre un appel trop gros :
  deux fichiers trop gros pour un upload chacun doivent être
  refusés, jamais inlinés ensemble dans create_deployment (c'est
  exactement la panne du 2026-12-11 : index.html et phone.js
  inlinés ensemble = ~205 Ko d'argument, canal mort).

Si un de ces tests échoue, NE PAS déployer par le canal par fichiers.
"""
import hashlib
import json
import pathlib
import re
import tempfile
import unittest

import deploy_vercel as d


class ChannelParityTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.files = d.build_files()
        cls.inline_payload = d.build_payload(cls.files)
        cls.inline_files = [
            (entry["file"], entry["data"])
            for entry in cls.inline_payload["requestBody"]["files"]
        ]
        cls.plan = d.plan_files_channel(cls.files)
        if cls.plan is None:
            raise AssertionError(
                "plan_files_channel a refusé le plan : le canal par "
                "fichiers ne peut pas déployer la même structure que "
                "le canal inline dans les limites d'argument CLI"
            )
        cls.uploads, cls.channel_payload = cls.plan
        cls.channel_files = d.resolve_channel_files(
            cls.uploads, cls.channel_payload
        )

    def test_same_file_list_same_order(self):
        self.assertEqual(
            [rel for rel, _ in self.inline_files],
            [rel for rel, _ in self.channel_files],
        )

    def test_no_split_artifacts(self):
        names = [rel for rel, _ in self.channel_files]
        self.assertNotIn("app.css", names)
        self.assertNotIn("app.js", names)

    def test_contents_byte_identical(self):
        self.assertEqual(dict(self.inline_files), dict(self.channel_files))
        for rel, text in self.inline_files:
            channel_text = dict(self.channel_files)[rel]
            self.assertEqual(
                hashlib.sha1(text.encode()).hexdigest(),
                hashlib.sha1(channel_text.encode()).hexdigest(),
                f"contenu différent entre canaux pour {rel}",
            )

    def test_vercel_json_identical(self):
        inline_vj = dict(self.inline_files)["vercel.json"]
        channel_vj = dict(self.channel_files)["vercel.json"]
        self.assertEqual(inline_vj, channel_vj)
        self.assertEqual(json.loads(inline_vj), json.loads(channel_vj))

    def test_api_function_routed_identically(self):
        inline_api = {
            rel: text for rel, text in self.inline_files
            if rel.startswith("api/")
        }
        channel_api = {
            rel: text for rel, text in self.channel_files
            if rel.startswith("api/")
        }
        self.assertIn("api/admin.py", inline_api)
        self.assertEqual(inline_api, channel_api)

    def test_create_payload_shape_matches_inline(self):
        inline_rb = self.inline_payload["requestBody"]
        channel_rb = self.channel_payload["requestBody"]
        self.assertEqual(inline_rb["name"], channel_rb["name"])
        self.assertEqual(inline_rb["target"], channel_rb["target"])
        self.assertEqual(
            inline_rb["projectSettings"], channel_rb["projectSettings"]
        )
        self.assertEqual(
            len(inline_rb["files"]), len(channel_rb["files"])
        )
        for inline_entry, channel_entry in zip(
            inline_rb["files"], channel_rb["files"]
        ):
            self.assertEqual(inline_entry["file"], channel_entry["file"])
            if "data" in channel_entry:
                # Fichier inliné dans create_deployment : entrée
                # strictement identique à celle du canal inline.
                self.assertEqual(inline_entry, channel_entry)
            else:
                # Référence : elle doit désigner exactement les
                # octets que le canal inline envoie.
                data = inline_entry["data"].encode()
                self.assertEqual(
                    channel_entry["sha"],
                    hashlib.sha1(data).hexdigest(),
                )
                self.assertEqual(channel_entry["size"], len(data))

    def test_all_cli_arguments_within_limit(self):
        # Cible PLAN_LIMIT (120 Ko), pas seulement le MAX_ARG dur
        # (130 Ko) : un appel qui ne tient qu'à quelques octets près
        # casse au prochain fichier qui grossit — c'est arrivé le
        # 2026-12-11 (arguments d'upload à 130 660 et 130 800).
        for rel, text in self.uploads:
            size = d._json_arg_size(d._upload_args(text.encode()))
            self.assertLess(
                size, d.PLAN_LIMIT,
                f"argument upload_file pour {rel} trop gros : "
                f"{size} (cible {d.PLAN_LIMIT}, dur {d.MAX_ARG})",
            )
        create_size = d._json_arg_size(self.channel_payload)
        self.assertLess(
            create_size, d.PLAN_LIMIT,
            f"argument create_deployment trop gros : {create_size} "
            f"(cible {d.PLAN_LIMIT}, dur {d.MAX_ARG})",
        )

    def test_phone_js_travels_by_upload(self):
        # Réparation du 2026-12-11 : phone.js (98 Ko brut) est
        # minifié à l'envoi (commentaires + espaces, voir
        # minify_js_module) et voyage par son propre upload_file;
        # seul index.html — trop gros même minifié — reste inliné
        # dans create_deployment, seul.
        uploaded = [rel for rel, _ in self.uploads]
        self.assertIn("phone.js", uploaded)
        inline = [
            entry["file"]
            for entry in self.channel_payload["requestBody"]["files"]
            if "data" in entry
        ]
        self.assertEqual(inline, ["index.html"])


class FilesChannelPlanTest(unittest.TestCase):
    """Le planificateur face aux fichiers synthétiques trop gros :
    il doit refuser plutôt qu'émettre un appel au-dessus de la
    limite. (Régression permanente de la panne du 2026-12-11.)"""

    @staticmethod
    def _files(*specs):
        return [(rel, "", "x" * size) for rel, size in specs]

    def test_two_oversized_files_are_refused_not_bundled(self):
        files = self._files(
            ("gros-a.js", 100_000), ("gros-b.js", 100_000),
            ("vercel.json", 50),
        )
        self.assertIsNone(d.plan_files_channel(files))

    def test_one_oversized_file_rides_inline_alone(self):
        files = self._files(
            ("petit.js", 500), ("gros.js", 100_000),
            ("vercel.json", 50),
        )
        plan = d.plan_files_channel(files)
        self.assertIsNotNone(plan)
        uploads, payload = plan
        self.assertEqual([rel for rel, _ in uploads],
                         ["petit.js", "vercel.json"])
        inline = [
            entry["file"]
            for entry in payload["requestBody"]["files"]
            if "data" in entry
        ]
        self.assertEqual(inline, ["gros.js"])
        self.assertLess(d._json_arg_size(payload), d.MAX_ARG)
        resolved = d.resolve_channel_files(uploads, payload)
        self.assertEqual(
            resolved, [(rel, sent) for rel, _raw, sent in files]
        )

    def test_oversized_upload_alone_is_refused(self):
        # Un fichier qui ne tient ni en upload ni, seul, dans
        # create_deployment : refus propre, pas d'appel impossible.
        files = self._files(("enorme.js", 200_000), ("vercel.json", 50))
        self.assertIsNone(d.plan_files_channel(files))


# ------------------------------------------------------------------
# Parité manifeste (dette D1) : deploy-manifest.json est la source de
# vérité unique des fichiers déployables pour les trois canaux
# (Vercel Git, deploy_vercel.py, GitHub Pages). Ces tests échouent si
# un fichier servi existe au repo sans être au manifeste, si un
# fichier du manifeste a disparu, ou si un fichier revendique le
# canal « pages » alors que le cron de synchro ne le pousse pas.
# ------------------------------------------------------------------

REPO_ROOT = pathlib.Path(__file__).resolve().parent

# Miroir du périmètre du cron de synchro Pages (job
# good-one-vercel-live) : il ne pousse que ces fichiers vers
# gh-pages. Tout nouveau fichier « pages » exige d'abord une mise à
# jour du cron, à demander à Jean-Martin — ce test est le garde-fou
# qui force la question.
PAGES_SYNCED = [
    "index.html", "admin.js", "phone.js", "data.json",
    "sw.js", "manifest.webmanifest", "checkup.js", "views.js",
    "attention.js", "trial.js",
]

# Fichiers racine qui ne sont PAS servis (outillage, exemples) et que
# le balayage doit ignorer.
_NOT_SERVED_ROOT = {
    "deploy_vercel.py", "sync_dev_data.py",
    "build_snapshot_payload.py", "server.py", "autorun.py",
    "data.example.json", "deploy-manifest.json",
}
_SERVED_SUFFIXES = (".html", ".css", ".webmanifest", ".png", ".ico")
_SERVED_NAMES = {"sw.js", "data.json", "vercel.json"}


def served_candidates(root):
    """Fichiers du repo qui ont l'air servis : assets racine
    (html/css/js/webmanifest/images), fichiers nommés connus, et
    toutes les fonctions api/*.py (Vercel les expose)."""
    found = set()
    for p in sorted(root.iterdir()):
        if not p.is_file():
            continue
        name = p.name
        if name.startswith("test_") or name in _NOT_SERVED_ROOT:
            continue
        if (
            name.endswith(_SERVED_SUFFIXES)
            or name in _SERVED_NAMES
            or name.endswith(".js")
        ):
            found.add(name)
    api = root / "api"
    if api.is_dir():
        for p in sorted(api.glob("*.py")):
            found.add("api/" + p.name)
    return found


def manifest_problems(root):
    """Liste des incohérences manifeste <-> repo sous `root`
    (vide = parité). Fonction pure, testable sur un répertoire
    temporaire sans salir le repo."""
    mpath = root / "deploy-manifest.json"
    if not mpath.exists():
        return ["deploy-manifest.json absent du repo"]
    try:
        entries = json.loads(mpath.read_text())["files"]
    except Exception as exc:  # manifeste illisible = parité rompue
        return [f"deploy-manifest.json illisible : {exc}"]
    problems = []
    listed = {}
    # Fichiers volontairement locaux, documentés au manifeste :
    # les PNG sources des icônes (servis en prod par api/icon.py,
    # binaires non poussés par le connecteur GitHub) et la variante
    # locale api/autorun.py (jamais déployée). Leur absence d'un
    # clone frais n'est pas une rupture de parité.
    LOCAL_ONLY = {
        "api/autorun.py",
        "icon-192.png",
        "icon-512.png",
        "icon-maskable-512.png",
    }
    for entry in entries:
        path, channels = entry["path"], entry["channels"]
        listed[path] = channels
        if path not in LOCAL_ONLY and not (root / path).exists():
            problems.append(f"{path} : au manifeste mais absent du repo")
        if "pages" in channels and path not in PAGES_SYNCED:
            problems.append(
                f"{path} : canal « pages » revendiqué, mais le cron "
                f"de synchro ne pousse que {PAGES_SYNCED} — mettre "
                "le cron à jour (à demander à Jean-Martin) avant "
                "d'accorder ce canal"
            )
    for candidate in sorted(served_candidates(root)):
        if candidate not in listed:
            problems.append(
                f"{candidate} : fichier servi présent au repo mais "
                "absent de deploy-manifest.json"
            )
    return problems


class ManifestParityTest(unittest.TestCase):
    def test_manifest_matches_repo(self):
        self.assertEqual(manifest_problems(REPO_ROOT), [])

    def test_script_channel_matches_deploy_files(self):
        manifest = json.loads(
            (REPO_ROOT / "deploy-manifest.json").read_text()
        )
        script_files = [
            entry["path"]
            for entry in manifest["files"]
            if "script" in entry["channels"]
        ]
        self.assertEqual(script_files, d.FILES)

    def test_unlisted_served_file_fails(self):
        """Preuve dans l'autre sens, en répertoire temporaire : le
        contrôle passe sur un repo conforme, puis échoue dès qu'un
        fichier servi hors manifeste apparaît. (L'exemple était
        phone.js avant la Phase 4; le module téléphone est depuis
        inscrit au manifeste, l'exemple est devenu générique.)"""
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            text = (REPO_ROOT / "deploy-manifest.json").read_text()
            (root / "deploy-manifest.json").write_text(text)
            for entry in json.loads(text)["files"]:
                target = root / entry["path"]
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text("x")
            self.assertEqual(manifest_problems(root), [])
            (root / "hors-manifeste.js").write_text("// fichier servi fictif")
            problems = manifest_problems(root)
            self.assertTrue(
                any("hors-manifeste.js" in p for p in problems),
                f"fichier hors manifeste non détecté : {problems}",
            )


# ------------------------------------------------------------------
# Budget payload d'index.html (Phase 5, item PLAFOND — volet mesure;
# l'extraction de vue est un lot séparé). Le canal par fichiers
# refuse tout argument >= 130 000 octets (MAX_ARG) et index.html
# est de loin le plus gros fichier du payload : ce budget rend le
# mur visible AVANT le push. Alerte à 90 % du plafond, échec à
# 97 % — la marge entre 97 % et 100 % est le coussin d'un correctif
# d'urgence, pas un espace de croissance.
# ------------------------------------------------------------------

PAYLOAD_LIMIT = 130_000
PAYLOAD_WARN_AT = int(PAYLOAD_LIMIT * 0.90)   # 117 000
PAYLOAD_FAIL_AT = int(PAYLOAD_LIMIT * 0.97)   # 126 100


def payload_breakdown(text):
    """Ventile index.html en trois sections (octets UTF-8) : le bloc
    <script> inline, le bloc <style>, et le reste (squelette HTML).
    La somme des trois égale la taille totale du fichier."""
    total = len(text.encode())
    script = style = 0
    m = re.search(r"<script>([\s\S]*)</script>", text)
    if m:
        script = len(m.group(1).encode()) + len("<script></script>")
    m = re.search(r"<style>([\s\S]*)</style>", text)
    if m:
        style = len(m.group(1).encode()) + len("<style></style>")
    return {
        "total": total,
        "script": script,
        "style": style,
        "markup": total - script - style,
    }


def payload_budget(root):
    """Retourne (problèmes, alertes, ventilation) pour l'index.html
    sous `root`. Fonction pure, testable en répertoire temporaire."""
    path = root / "index.html"
    if not path.exists():
        return ["index.html absent du repo"], [], {}
    parts = payload_breakdown(path.read_text(encoding="utf-8"))
    total = parts["total"]
    pct = 100.0 * total / PAYLOAD_LIMIT
    detail = (
        f"index.html : {total} octets = {pct:.1f} % du plafond de "
        f"{PAYLOAD_LIMIT} (script {parts['script']}, style "
        f"{parts['style']}, squelette {parts['markup']})"
    )
    if total >= PAYLOAD_FAIL_AT:
        return [
            f"{detail} — ÉCHEC : >= 97 % du plafond, extraction "
            "d'une vue en module externe requise avant tout ajout"
        ], [], parts
    if total >= PAYLOAD_WARN_AT:
        return [], [
            f"{detail} — ALERTE : >= 90 % du plafond, le prochain "
            "ajout dans index.html doit être précédé de l'extraction "
            "PLAFOND"
        ], parts
    return [], [], parts


class PayloadBudgetTest(unittest.TestCase):
    def test_index_within_hard_budget(self):
        problems, warnings, parts = payload_budget(REPO_ROOT)
        for warning in warnings:
            print("\n" + warning)
        self.assertEqual(problems, [])
        self.assertGreater(parts["total"], 0)

    def test_breakdown_sums_to_total(self):
        parts = payload_breakdown(
            (REPO_ROOT / "index.html").read_text(encoding="utf-8"))
        self.assertEqual(
            parts["script"] + parts["style"] + parts["markup"],
            parts["total"],
        )
        self.assertGreater(parts["script"], parts["style"])

    def test_bloated_index_fails_and_midrange_warns(self):
        """Preuve dans les deux sens, en répertoire temporaire :
        120 000 octets = alerte sans échec; 127 000 = échec."""
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            (root / "index.html").write_text(
                "<script>" + "x" * 120_000 + "</script>")
            problems, warnings, _ = payload_budget(root)
            self.assertEqual(problems, [])
            self.assertEqual(len(warnings), 1)
            (root / "index.html").write_text(
                "<script>" + "x" * 127_000 + "</script>")
            problems, warnings, _ = payload_budget(root)
            self.assertEqual(len(problems), 1)
            self.assertIn("97 %", problems[0])


if __name__ == "__main__":
    unittest.main()
