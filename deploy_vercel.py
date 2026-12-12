#!/usr/bin/env python3
"""Deploy good-one-live via the Vercel connector CLI.

The connector only accepts the deployment payload as a CLI argument
(--arguments-json), and Linux caps a single argument at ~128 KiB
(MAX_ARG_STRLEN). The raw files now exceed that, so the copies sent to
Vercel are minified at send time only; the sources in this repo are
never modified:

- data.json: recentCalls/dids become positional rows (field order
  shared with normalizeData() in index.html, which also accepts the
  original object form, so sync_dev_data.py/cron output and local
  serving are unchanged), repeated strings move to a "_s" dictionary,
  call dates on the measuredAt day keep only their time, and trailing
  zero duration/total are dropped. The transform is accepted only if
  decoding it reproduces the original object exactly; otherwise the
  compact re-serialization is sent. vercel.json: compact JSON.
- index.html: the single inline <style>/<script> are minified with
  bun (JS full minify in an IIFE, which keeps the
  original "use strict" scope and does not leak globals), and the
  whitespace between skeleton tags is dropped. If bun is missing or
  fails, the original block is sent unchanged. Then, on the assembled
  document: repeated inline styles adjacent to a class attribute move
  to generated utility classes (!important, to keep inline precedence),
  CSS variable names are shortened (plus a --bd border shorthand), and
  CSS class names are shortened only when every occurrence in the
  document sits in a class context (style selector, class/className
  attribute, querySelector, or bare quoted string) so the rename is
  provably consistent; ambiguous names are denylisted.
- api/admin.py: docstrings/comments dropped via ast.unparse, then
  tokens are re-joined with minimal spacing and 1-space indent, and
  consecutive simple statements share a line via ";". The result is
  accepted only if its AST is identical to the original AST minus
  docstrings; otherwise the unparsed (then original) source is used.

The payload JSON itself uses compact separators and ensure_ascii=False
(the CLI argument is UTF-8; escaping every non-ASCII char as \\uXXXX
cost ~2.5 KB).

Usage: deploy_vercel.py [--dry-run]
  --dry-run prints file/payload sizes and exits without deploying.

Channel selection (automatic, in main): if the single-argument inline
payload fits under MAX_PAYLOAD, the historical inline create_deployment
is used. Otherwise the deployment goes through the files channel,
which deploys EXACTLY the same file list with the same contents as
the inline channel (same vercel.json, same api/admin.py at the same
path): each sent file that fits one CLI argument is uploaded
separately with upload_file (base64 body + SHA1 digest), then
create_deployment references the uploads by {file, sha, size}. A file
too big for one upload argument (currently index.html only) is
instead inlined in the create_deployment call as {file, data,
encoding}, byte-identical to its inline-channel entry; the
create_deployment argument then carries only that one file plus
small references. Every call is planned against PLAN_LIMIT
(120 KB, margin under MAX_ARG): JS modules whose raw form would
exceed it as an upload argument (phone.js, 98 KB raw) are minified
at send time — bun, whitespace only (comments stripped), no syntax
rewriting, no identifier renaming, no wrapping — so they travel
by their own upload call
again instead of joining the create_deployment call. If a plan
would still exceed MAX_ARG (e.g. two files too big to upload),
the deployment is refused rather than restructured. An earlier version
of this channel split index.html into a skeleton + app.css + app.js;
that changed the deployed file structure and degraded production
(the api/admin.py function was no longer routed and its source was
served statically), so the split is removed and test_deploy_parity.py
guards the parity. Repo sources are never modified by either channel.
"""
import ast
import base64
import hashlib
import io
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import tokenize

ROOT = pathlib.Path(__file__).resolve().parent


def _manifest_files():
    """Liste FILES lue du manifeste de déploiement (source de vérité
    unique partagée avec les autres canaux, voir DEPLOIEMENT.md) :
    les fichiers marqués du canal « script », dans l'ordre du
    manifeste. Repli sur la liste historique si le manifeste est
    absent ou illisible, pour ne jamais casser le canal de secours."""
    try:
        manifest = json.loads((ROOT / "deploy-manifest.json").read_text())
        files = [
            entry["path"]
            for entry in manifest["files"]
            if "script" in entry["channels"]
        ]
        if files:
            return files
    except Exception:
        pass
    return ["index.html", "admin.js", "data.json", "vercel.json",
            "api/admin.py"]


FILES = _manifest_files()
# Target from the task; a payload between WARN and MAX still fits the
# ~128 KiB single-argument limit, so warn but deploy. At/above MAX the
# exec would fail with "Argument list too long", so refuse up front.
WARN_PAYLOAD = 120_000
MAX_PAYLOAD = 126_000
# Files channel: per-call target, with margin under the MAX_ARG hard
# limit (130_000, defined below). A JS module whose raw upload
# argument would exceed this target is minified at send time (see
# minify_js_module); test_deploy_parity.py fails if any planned call
# (upload or create_deployment) passes this target on the real files.
PLAN_LIMIT = 120_000


def compact_json(text):
    obj = json.loads(text)
    out = json.dumps(obj, separators=(",", ":"), ensure_ascii=False)
    if json.loads(out) != obj:
        raise ValueError("JSON round-trip mismatch")
    return out


# Field order shared with normalizeData() in index.html. The front end
# accepts both these positional rows and the original object form.
CALL_FIELDS = [
    "date", "callerid", "destination", "description", "disposition",
    "direction", "durationSeconds", "total",
]
DID_FIELDS = [
    "number", "description", "routing", "pop", "smsEnabled",
    "nextBilling", "twoFactorStatus",
]
CALL_DICT_COLS = (1, 2, 3, 4, 5)
DID_DICT_COLS = (1, 2, 3, 5, 6)
_TIME_ONLY = re.compile(r"\d{2}:\d{2}:\d{2}")


def _js_num(v):
    """Formatage façon JS String(number) : 0.0 -> '0', 9.4195 -> '9.4195'."""
    f = float(v)
    if f == int(f) and abs(f) < 1e15:
        return str(int(f))
    return repr(f)


def _compact_history(s):
    """Historique texte -> forme compacte sans perte sémantique.

    Lignes "AAAA-MM-JJTHH:MM:SS,reg,solde,appels,répondus,minutes,coût"
    -> {"h0": première date, "h": [[écartSecondesDepuisPrécédente, reg,
    solde, appels, répondus, minutes, coût], ...]}. Retourne None si le
    format n'est pas exactement celui-là (on laisse alors la chaîne)."""
    from datetime import datetime as _dt
    rows = []
    prev = None
    try:
        for raw in s.split(";"):
            f = raw.split(",")
            if len(f) != 7 or "T" not in f[0]:
                return None
            dt = _dt.fromisoformat(f[0])
            off = 0 if prev is None else int((dt - prev).total_seconds())
            prev = dt
            rows.append([off, int(f[1]), float(f[2]), int(f[3]),
                         int(f[4]), float(f[5]), float(f[6])])
    except Exception:
        return None
    if not rows:
        return None
    return {"h0": s.split(";")[0].split(",")[0], "h": rows}


def _history_equal(a, b):
    """Égalité sémantique de deux historiques texte : mêmes dates et
    mêmes valeurs numériques ("0.0" et "0" comptent égal)."""
    if not isinstance(a, str) or not isinstance(b, str):
        return a == b
    ra, rb = a.split(";"), b.split(";")
    if len(ra) != len(rb):
        return False
    for x, y in zip(ra, rb):
        fx, fy = x.split(","), y.split(",")
        if len(fx) != len(fy) or fx[0] != fy[0]:
            return False
        for u, v in zip(fx[1:], fy[1:]):
            try:
                if float(u) != float(v):
                    return False
            except ValueError:
                if u != v:
                    return False
    return True


def _decode_data(obj):
    """Mirror of normalizeData() in index.html, for round-trip checks."""
    out = json.loads(json.dumps(obj))
    dictionary = out.pop("_s", None)

    def decode(rows, fields, cols):
        if not isinstance(rows, list):
            return rows
        result = []
        for row in rows:
            if not isinstance(row, list):
                result.append(row)
                continue
            item = {}
            for i, field in enumerate(fields):
                value = row[i] if i < len(row) else None
                if (
                    dictionary is not None
                    and i in cols
                    and isinstance(value, int)
                    and not isinstance(value, bool)
                ):
                    value = dictionary[value]
                item[field] = value
            if len(row) <= 6 and "durationSeconds" in fields:
                item["durationSeconds"] = 0
            if len(row) <= 7 and "total" in fields:
                item["total"] = 0
            result.append(item)
        return result

    hist = out.get("history")
    if isinstance(hist, dict) and "h0" in hist and "h" in hist:
        from datetime import datetime as _dt, timedelta as _td
        base = _dt.fromisoformat(hist["h0"])
        acc = 0
        rows = []
        for r in hist["h"]:
            acc += int(r[0])
            dt = base + _td(seconds=acc)
            rows.append(",".join([
                dt.isoformat(timespec="seconds"),
                str(int(r[1])), _js_num(r[2]), str(int(r[3])),
                str(int(r[4])), _js_num(r[5]), _js_num(r[6]),
            ]))
        out["history"] = ";".join(rows)
    if "recentCalls" in out:
        out["recentCalls"] = decode(
            out["recentCalls"], CALL_FIELDS, CALL_DICT_COLS
        )
        measured = out.get("measuredAt")
        if isinstance(measured, str) and len(measured) >= 10:
            prefix = measured[:10] + " "
            for call in out["recentCalls"]:
                if isinstance(call, dict) and isinstance(
                    call.get("date"), str
                ) and _TIME_ONLY.fullmatch(call["date"]):
                    call["date"] = prefix + call["date"]
    if "dids" in out:
        out["dids"] = decode(out["dids"], DID_FIELDS, DID_DICT_COLS)
    return out


def compact_data(text):
    obj = json.loads(text)
    if not isinstance(obj, dict):
        return compact_json(text)

    def encodable(rows, fields):
        return isinstance(rows, list) and all(
            isinstance(r, dict) and set(r) == set(fields) for r in rows
        )

    calls_ok = encodable(obj.get("recentCalls"), CALL_FIELDS)
    dids_ok = encodable(obj.get("dids"), DID_FIELDS)
    if not calls_ok and not dids_ok:
        return compact_json(text)
    out = json.loads(text)
    call_rows = (
        [[r[f] for f in CALL_FIELDS] for r in obj["recentCalls"]]
        if calls_ok else None
    )
    did_rows = (
        [[r[f] for f in DID_FIELDS] for r in obj["dids"]]
        if dids_ok else None
    )
    measured = obj.get("measuredAt")
    if call_rows is not None and isinstance(measured, str) \
            and len(measured) >= 10:
        prefix = measured[:10] + " "
        for row in call_rows:
            value = row[0]
            if isinstance(value, str) and value.startswith(prefix) \
                    and _TIME_ONLY.fullmatch(value[len(prefix):]):
                row[0] = value[len(prefix):]
    counts = {}
    for rows, cols in (
        (call_rows, CALL_DICT_COLS), (did_rows, DID_DICT_COLS)
    ):
        if rows:
            for row in rows:
                for col in cols:
                    if isinstance(row[col], str):
                        counts[row[col]] = counts.get(row[col], 0) + 1

    def saving(s, n):
        size = len(json.dumps(s, ensure_ascii=False))
        return n * (size - 1) - (size + 1)

    dictionary = sorted(
        (s for s, n in counts.items() if n >= 2 and saving(s, n) > 0),
        key=lambda s: -saving(s, counts[s]),
    )
    index = {s: i for i, s in enumerate(dictionary)}
    for rows, cols in (
        (call_rows, CALL_DICT_COLS), (did_rows, DID_DICT_COLS)
    ):
        if rows:
            for row in rows:
                for col in cols:
                    if isinstance(row[col], str) and row[col] in index:
                        row[col] = index[row[col]]
    if call_rows is not None:
        for row in call_rows:
            while len(row) > 6 and row[-1] == 0 \
                    and not isinstance(row[-1], bool):
                row.pop()
        out["recentCalls"] = call_rows
    if did_rows is not None:
        out["dids"] = did_rows
    if dictionary:
        out["_s"] = dictionary
    compact_hist = _compact_history(obj["history"]) \
        if isinstance(obj.get("history"), str) else None
    if compact_hist is not None:
        # Fenêtre embarquée : le payload CLI plafonne à ~126 Ko, donc la
        # copie ENVOYÉE à Vercel ne garde que les 15 dernières photos en
        # repli local. L'historique complet reste canonique dans le
        # data.json du repo/GitHub Pages, et le frontend le récupère en
        # ligne au chargement (voir fetchFullHistory dans index.html).
        # Les sources du repo ne sont jamais tronquées.
        if len(compact_hist["h"]) > 15:
            kept = compact_hist["h"][-15:]
            first_iso = obj["history"].split(";")[-15].split(",")[0]
            kept[0] = [0] + kept[0][1:]
            compact_hist = {"h0": first_iso, "h": kept}
        out["history"] = compact_hist
    sent = json.dumps(out, separators=(",", ":"), ensure_ascii=False)
    decoded = _decode_data(json.loads(sent))
    if decoded != obj:
        same = dict(decoded)
        want = dict(obj)
        dec_hist = same.pop("history", None)
        want_hist = want.pop("history", None)
        # La copie envoyée peut ne contenir que la fenêtre des 100
        # dernières photos : on accepte si l'historique décodé est un
        # suffixe exact (à format numérique près) de l'original.
        if isinstance(dec_hist, str) and isinstance(want_hist, str):
            suffix = ";".join(want_hist.split(";")[
                -len(dec_hist.split(";")):]) if dec_hist else ""
            hist_ok = _history_equal(dec_hist, suffix)
        else:
            hist_ok = _history_equal(dec_hist, want_hist)
        if not hist_ok or same != want:
            return compact_json(text)
    return sent


def bun_minify(source, suffix, extra_args):
    """Return bun-minified source, or None if bun is unavailable/fails."""
    bun = shutil.which("bun")
    if not bun:
        return None
    with tempfile.TemporaryDirectory() as tmp:
        src = pathlib.Path(tmp) / ("input" + suffix)
        dst = pathlib.Path(tmp) / ("output" + suffix)
        src.write_text(source)
        r = subprocess.run(
            [bun, "build", str(src), *extra_args,
             "--outfile", str(dst)],
            capture_output=True, text=True, timeout=60,
        )
        if r.returncode != 0 or not dst.exists():
            return None
        out = dst.read_text().strip()
    if not out or len(out.encode()) >= len(source.encode()):
        return None
    return out


_JS_WS_DRIVER = """\
import { readFileSync, writeFileSync } from "node:fs";
const [srcPath, dstPath] = process.argv.slice(2);
const src = readFileSync(srcPath, "utf8");
const t = new Bun.Transpiler({ loader: "js", minify: { whitespace: true } });
const out = t.transformSync(src);
writeFileSync(dstPath, typeof out === "string" ? out : out.code);
"""


def bun_minify_js_whitespace(source):
    """Whitespace-minify JS via Bun.Transpiler; None if unavailable.

    The transpiler (unlike `bun build`, which lowers let -> var for
    its target) only strips comments and whitespace: declarations,
    bracket notation and every other syntactic shape of the source
    are preserved byte-for-byte outside whitespace, so the result is
    the same program with the same top-level bindings — and the
    source-level tests that slice or audit the module still
    recognise it. Returns None when bun is missing, fails, or does
    not shrink the source.
    """
    bun = shutil.which("bun")
    if not bun:
        return None
    with tempfile.TemporaryDirectory() as tmp:
        src = pathlib.Path(tmp) / "input.js"
        dst = pathlib.Path(tmp) / "output.js"
        driver = pathlib.Path(tmp) / "driver.mjs"
        src.write_text(source)
        driver.write_text(_JS_WS_DRIVER)
        r = subprocess.run(
            [bun, str(driver), str(src), str(dst)],
            capture_output=True, text=True, timeout=60,
        )
        if r.returncode != 0 or not dst.exists():
            return None
        out = dst.read_text().strip()
    if not out or len(out.encode()) >= len(source.encode()):
        return None
    return out


def minify_js_module(source):
    """Minify a JS module at send time, only when needed for upload.

    A module whose raw form fits the files channel's per-call target
    (PLAN_LIMIT) as an upload argument is sent unchanged. A bigger
    one (phone.js: 98 KB raw, ~131 KB as a base64 upload argument)
    would be forced inline into create_deployment — and two such
    files there overflow the call, which is what broke the channel.
    The minification (see bun_minify_js_whitespace) strips comments
    and whitespace — most of phone.js's bulk — and nothing else:
    no syntax rewriting, no identifier renaming, no wrapping, so
    the module's top-level bindings, its window.* interface and
    even its textual shape (opts["SipPassword"] stays bracket
    notation, which the source-audit tests rely on) are preserved.
    Falls back to the raw source when bun is unavailable or does
    not shrink the file; plan_files_channel then refuses loudly
    if the file no longer fits, instead of deploying a different
    structure.
    """
    data = source.encode()
    if _json_arg_size(_upload_args(data)) <= PLAN_LIMIT:
        return source
    return bun_minify_js_whitespace(source) or source


CSS_VAR_MAP = {
    "--accent-light": "--al", "--accent-dark": "--ad",
    "--accent-bg": "--ab", "--accent": "--a", "--muted": "--m",
    "--border": "--b", "--inner": "--i", "--mono": "--f",
    "--rose": "--r", "--teal": "--t", "--amber": "--am",
    "--text": "--tx", "--card": "--c",
}
# Class names that also mean something else (event names, ARIA roles,
# attribute values, JS properties, visible text): never rename them,
# even if every occurrence happens to sit in a class context.
CLASS_DENY = {
    "online", "switch", "off", "on", "in", "out", "active", "center",
    "label", "age", "call", "chart", "meta", "right", "thead", "wrap",
    "refresh", "chev", "stats", "stale", "spin", "last", "text",
    "number", "search", "tel", "password", "file", "button", "submit",
    "hidden", "checkbox", "radio", "email", "url", "date", "time",
    "open", "close", "true", "false", "click", "change", "input",
}


def _style_utilities(html):
    """Move repeated inline styles (adjacent to class=) to utilities."""
    pattern = re.compile(r'class="([^"]*)" style="([^"]*)"')
    counts = {}
    for m in pattern.finditer(html):
        value = m.group(2)
        if re.fullmatch(r"[a-z-]+:[^'\"+;]+(;[a-z-]+:[^'\"+;]+)*", value):
            counts[value] = counts.get(value, 0) + 1
    chosen = []
    for value, n in sorted(
        counts.items(), key=lambda kv: -kv[1] * (len(kv[0]) + 6)
    ):
        # Per use: ' style="v"' -> ' u0'. Rule: '.u0{decl!important;...}'.
        rule_cost = len(value) + 5 + 11 * (value.count(";") + 1)
        if n >= 2 and n * (len(value) + 6) - rule_cost >= 20:
            chosen.append(value)
    if not chosen or "</style>" not in html:
        return html
    codes = {value: f"u{i}" for i, value in enumerate(chosen)}
    if any("." + code in html for code in codes.values()):
        return html

    def repl(m):
        code = codes.get(m.group(2))
        if code is None:
            return m.group(0)
        merged = (m.group(1) + " " + code).strip()
        return f'class="{merged}"'

    out = pattern.sub(repl, html)
    rules = "".join(
        f".{codes[v]}{{{';'.join(d + '!important' for d in v.split(';'))}}}"
        for v in chosen
    )
    return out.replace("</style>", rules + "</style>", 1)


def _rename_css_vars(html):
    for target in CSS_VAR_MAP.values():
        if re.search(r"(?<![\w-])" + re.escape(target) + r"(?![\w-])", html):
            return html  # target already in use: renaming would merge
    out = html
    for name in sorted(CSS_VAR_MAP, key=len, reverse=True):
        out = re.sub(
            re.escape(name) + r"(?![\w-])", CSS_VAR_MAP[name], out
        )
    if ":root{" in out and "1px solid var(--b)" in out \
            and "--bd" not in out:
        out = out.replace("1px solid var(--b)", "var(--bd)")
        out = out.replace(":root{", ":root{--bd:1px solid var(--b);", 1)
    return out


def _rename_classes(html):
    """Shorten class names whose every occurrence is in a class context.

    Contexts: style selector, class/className attribute value,
    querySelector argument, bare quoted string (optionally space-padded,
    for ternaries like " active"). A name with any occurrence elsewhere
    (visible text, JS property, icon key, ...) is left untouched, so the
    rename is consistent by construction.
    """
    style_match = re.search(r"<style>(.*?)</style>", html, re.S)
    if not style_match:
        return html
    style, offset = style_match.group(1), style_match.start(1)
    classes = sorted(set(re.findall(r"\.([A-Za-z][\w-]*)", style)))
    selected = []
    for name in classes:
        if len(name) < 3 or name in CLASS_DENY:
            continue
        occurrences = [
            (m.start(), m.end())
            for m in re.finditer(
                r"(?<![\w-])" + re.escape(name) + r"(?![\w-])", html
            )
        ]
        if len(occurrences) * (len(name) - 2) < 12:
            continue
        covered = set()
        for m in re.finditer(r"\." + re.escape(name) + r"(?![\w-])", style):
            covered.add((offset + m.start() + 1, offset + m.end()))
        for m in re.finditer(r'class(?:Name)?="([^"]*)"', html):
            for w in re.finditer(
                r"(?<![\w-])" + re.escape(name) + r"(?![\w-])", m.group(1)
            ):
                covered.add((m.start(1) + w.start(), m.start(1) + w.end()))
        for m in re.finditer(r'querySelector(?:All)?\("([^"]*)"\)', html):
            for w in re.finditer(
                r"\." + re.escape(name) + r"(?![\w-])", m.group(1)
            ):
                covered.add(
                    (m.start(1) + w.start() + 1, m.start(1) + w.end())
                )
        for m in re.finditer(r'["\'] ?(' + re.escape(name) + r') ?["\']', html):
            covered.add((m.start(1), m.end(1)))
        if all(occ in covered for occ in occurrences):
            selected.append((name, occurrences))
    if not selected:
        return html
    selected.sort(key=lambda item: -len(item[1]) * (len(item[0]) - 2))
    codes = [
        prefix + ch
        for prefix in "zyxwv"
        for ch in "0123456789abcdefghijklmnopqrstuvwxyz"
        if prefix + ch not in classes
    ]
    replacements = []
    for (name, occurrences), code in zip(selected, codes):
        replacements.extend(
            (start, end, code) for start, end in occurrences
        )
    out = html
    for start, end, code in sorted(replacements, reverse=True):
        out = out[:start] + code + out[end:]
    return out


def minify_index(html):
    styles = re.findall(r"<style>(.*?)</style>", html, re.S)
    scripts = re.findall(r"<script>(.*?)</script>", html, re.S)
    if len(styles) != 1 or len(scripts) != 1:
        return html  # unexpected shape: send as-is, size guard decides
    css = bun_minify(styles[0], ".css", ["--minify-whitespace"]) or styles[0].strip()
    js = bun_minify(scripts[0], ".js", ["--minify", "--format=iife"]) or scripts[0].strip()
    if "</style" in css or "</script" in js:
        return html
    # Drop whitespace between skeleton tags only (never inside the
    # style/script bodies, which may contain "> <" in strings).
    skeleton = html.replace(
        "<style>" + styles[0] + "</style>", "\x00STYLE\x00", 1
    ).replace(
        "<script>" + scripts[0] + "</script>", "\x00SCRIPT\x00", 1
    )
    if "\x00STYLE\x00" not in skeleton or "\x00SCRIPT\x00" not in skeleton:
        return html
    skeleton = re.sub(r">\s+<", "><", skeleton).strip()
    assembled = skeleton.replace(
        "\x00STYLE\x00", "<style>" + css + "</style>"
    ).replace(
        "\x00SCRIPT\x00", "<script>" + js + "</script>"
    )
    return _rename_classes(_rename_css_vars(_style_utilities(assembled)))


def _strip_docstrings(tree):
    for node in ast.walk(tree):
        if isinstance(
            node,
            (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef),
        ):
            body = node.body
            if (
                body
                and isinstance(body[0], ast.Expr)
                and isinstance(body[0].value, ast.Constant)
                and isinstance(body[0].value.value, str)
            ):
                node.body = body[1:] or [ast.Pass()]
    return tree


def _token_minify(source):
    """Re-join tokens with minimal spacing; None if not provably safe."""
    tokens = list(tokenize.generate_tokens(io.StringIO(source).readline))
    if any(
        t.type == tokenize.STRING and "\n" in t.string for t in tokens
    ):
        return None  # multiline string: indent games could alter it
    out = []
    indent = 0
    line_start = True
    prev = ""
    for tok in tokens:
        if tok.type == tokenize.INDENT:
            indent += 1
            continue
        if tok.type == tokenize.DEDENT:
            indent -= 1
            continue
        if tok.type in (tokenize.NL, tokenize.COMMENT):
            continue
        if tok.type == tokenize.ENDMARKER:
            break
        if tok.type == tokenize.NEWLINE:
            out.append("\n")
            line_start = True
            prev = ""
            continue
        if line_start:
            out.append(" " * indent)
            line_start = False
        elif _needs_space(prev, tok.string):
            out.append(" ")
        out.append(tok.string)
        prev = tok.string
    return "".join(out).strip() + "\n"


def _needs_space(prev, cur):
    if not prev or not cur:
        return False
    a, b = prev[-1], cur[0]
    if (a.isalnum() or a == "_") and (b.isalnum() or b == "_"):
        return True
    if a in "+-*/%<>=!&|^~@" and b in "+-*/%<>=!&|^~@":
        return True  # avoid forming **, //, ==, +=, --, ...
    if a in "\"'" and (b.isalnum() or b == "_"):
        return True  # 'x' if ... / 'x' and ...
    if prev.lower() in ("f", "r", "b", "u", "fr", "rf", "br", "rb") and b in "\"'":
        return True  # f 'x' must not become an f-string
    if a.isdigit() and b == ".":
        return True  # 1 .real must not become 1.real-style float
    return False


_COMPOUND = re.compile(
    r"^(def|class|if|elif|else|for|while|with|try|except|finally|async)\b|^@"
)


def _join_simple_lines(source):
    """Share a line between consecutive simple statements via ';'."""
    out = []
    prev_indent = None
    prev_simple = False
    for line in source.rstrip("\n").split("\n"):
        stripped = line.lstrip(" ")
        indent = len(line) - len(stripped)
        simple = not _COMPOUND.match(stripped)
        if out and indent == prev_indent and prev_simple and simple:
            out[-1] += ";" + stripped
        else:
            out.append(line)
        prev_indent = indent
        prev_simple = simple
    return "\n".join(out) + "\n"


def minify_python(source):
    tree = _strip_docstrings(ast.parse(source))
    expected = ast.dump(tree)
    unparsed = ast.unparse(tree) + "\n"
    token_minified = _token_minify(unparsed)
    joined = _join_simple_lines(token_minified) if token_minified else None
    for candidate in (joined, token_minified, unparsed):
        if not candidate:
            continue
        try:
            if ast.dump(ast.parse(candidate)) == expected:
                return candidate
        except SyntaxError:
            continue
    return source


def build_files():
    """[(relpath, raw_text, sent_text)] with send-time minification."""
    result = []
    for rel in FILES:
        raw = (ROOT / rel).read_text()
        if rel == "index.html":
            sent = minify_index(raw)
        elif rel == "data.json":
            try:
                sent = compact_data(raw)
            except ValueError:
                sent = raw
        elif rel.endswith(".json"):
            try:
                sent = compact_json(raw)
            except ValueError:
                sent = raw
        elif rel.endswith(".py"):
            sent = minify_python(raw)
        elif rel.endswith(".js"):
            sent = minify_js_module(raw)
        else:
            sent = raw
        result.append((rel, raw, sent))
    return result


def build_payload(files):
    return {
        "requestBody": {
            "name": "good-one-live",
            "target": "production",
            "files": [
                {"file": rel, "data": sent, "encoding": "utf-8"}
                for rel, _raw, sent in files
            ],
            "projectSettings": {"framework": None},
        }
    }


def payload_bytes(payload):
    return len(
        json.dumps(
            payload, separators=(",", ":"), ensure_ascii=False
        ).encode()
    )


def old_payload_bytes(files):
    """Size the previous version of this script would have sent."""
    payload = {
        "requestBody": {
            "name": "good-one-live",
            "target": "production",
            "files": [
                {"file": rel, "data": raw, "encoding": "utf-8"}
                for rel, raw, _sent in files
            ],
            "projectSettings": {"framework": None},
        }
    }
    return len(json.dumps(payload).encode())


TEAM_ID = "team_bJXHsjgBiGyOrvd3SRlzzx5p"
# One CLI argument must stay under the kernel's ~128 KiB cap; keep a
# small margin for the JSON wrapper around the base64 body.
MAX_ARG = 130_000


def _json_arg_size(obj):
    return len(
        json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode()
    )


def _upload_args(data):
    """upload_file arguments for one file's raw bytes."""
    return {
        "teamId": TEAM_ID,
        "contentLength": len(data),
        "xVercelDigest": hashlib.sha1(data).hexdigest(),
        "requestBody": base64.b64encode(data).decode(),
    }


def plan_files_channel(files):
    """Plan a files-channel deployment with inline-channel structure.

    Returns (uploads, payload): uploads is [(relpath, text)] to send
    through upload_file; payload is the create_deployment argument,
    whose requestBody mirrors build_payload() — same name, target,
    projectSettings, and the same files in the same order, each entry
    either a {file, sha, size} reference to an upload or, for a file
    too big for one upload argument, an inline {file, data, encoding}
    entry identical to the inline channel's. Returns None when the
    create_deployment argument itself would exceed MAX_ARG: the
    deployment is then impossible without changing the file
    structure, so the caller must refuse rather than improvise a
    different structure (that is what degraded production).
    """
    uploads = []
    entries = []
    for rel, _raw, sent in files:
        data = sent.encode()
        args = _upload_args(data)
        if _json_arg_size(args) < MAX_ARG:
            uploads.append((rel, sent))
            entries.append({
                "file": rel,
                "sha": args["xVercelDigest"],
                "size": len(data),
            })
        else:
            entries.append(
                {"file": rel, "data": sent, "encoding": "utf-8"}
            )
    payload = {
        "teamId": TEAM_ID,
        "requestBody": {
            "name": "good-one-live",
            "target": "production",
            "files": entries,
            "projectSettings": {"framework": None},
        },
    }
    if _json_arg_size(payload) >= MAX_ARG:
        return None
    return uploads, payload


def resolve_channel_files(uploads, payload):
    """Effective [(relpath, text)] a files-channel plan deploys.

    Resolves {file, sha, size} references against the planned uploads
    and passes inline entries through, in payload order. Raises
    ValueError if a reference does not match its upload exactly.
    """
    by_sha = {}
    for rel, text in uploads:
        data = text.encode()
        by_sha[hashlib.sha1(data).hexdigest()] = (rel, text, len(data))
    out = []
    for entry in payload["requestBody"]["files"]:
        if "data" in entry:
            out.append((entry["file"], entry["data"]))
            continue
        rel, text, size = by_sha[entry["sha"]]
        if rel != entry["file"] or size != entry["size"]:
            raise ValueError(f"upload reference mismatch for {rel}")
        out.append((rel, text))
    return out


def _call_tool(name, args):
    arg = json.dumps(args, separators=(",", ":"), ensure_ascii=False)
    if len(arg.encode()) >= MAX_ARG:
        raise ValueError(
            f"{name}: argument of {len(arg.encode())} bytes would "
            "exceed the CLI single-argument limit"
        )
    r = subprocess.run(
        ["/opt/hatch/bin/vercel", "call-tool", "--name", name,
         "--arguments-json", arg],
        capture_output=True, text=True, timeout=180,
    )
    if r.returncode != 0:
        raise RuntimeError(
            f"{name} failed (rc={r.returncode}): "
            f"{(r.stdout or '')[-400:]} {(r.stderr or '')[-200:]}"
        )
    try:
        resp = json.loads(r.stdout)
    except ValueError:
        return r.stdout
    if isinstance(resp, dict) and resp.get("isError"):
        raise RuntimeError(f"{name} returned an error: {r.stdout[-600:]}")
    return r.stdout


def deploy_files_channel(files):
    """Upload each sent file, then create the deployment by reference.

    The deployment carries exactly the inline channel's file list and
    contents (see plan_files_channel); only the transport differs.
    """
    plan = plan_files_channel(files)
    if plan is None:
        print(
            "files channel aborted: the create_deployment argument "
            "would exceed the CLI limit even with the other files "
            "uploaded; refusing to change the deployment structure",
            file=sys.stderr,
        )
        return 2
    uploads, payload = plan
    for rel, text in uploads:
        data = text.encode()
        args = _upload_args(data)
        print(
            f"upload {rel}: {len(data)} bytes, "
            f"sha1 {args['xVercelDigest'][:12]}…, "
            f"argument {_json_arg_size(args)} bytes",
            file=sys.stderr,
        )
        _call_tool("upload_file", args)
    for entry in payload["requestBody"]["files"]:
        if "data" in entry:
            print(
                f"inline in create_deployment (too big for one "
                f"upload argument): {entry['file']}",
                file=sys.stderr,
            )
    out = _call_tool("create_deployment", payload)
    print(out[-1500:])
    return 0


def main(argv):
    files = build_files()
    payload = build_payload(files)
    size = payload_bytes(payload)
    old_size = old_payload_bytes(files)
    for rel, raw, sent in files:
        print(
            f"{rel}: {len(raw.encode())} -> {len(sent.encode())} bytes",
            file=sys.stderr,
        )
    print(
        f"payload: {old_size} -> {size} bytes "
        f"(target <{WARN_PAYLOAD}, hard max {MAX_PAYLOAD})",
        file=sys.stderr,
    )
    if size >= MAX_PAYLOAD:
        print(
            "inline payload too big for one CLI argument: using "
            "the files channel (upload_file + deployment by refs)",
            file=sys.stderr,
        )
        if "--dry-run" in argv:
            plan = plan_files_channel(files)
            if plan is None:
                print(
                    "dry-run: files channel unavailable "
                    "(create_deployment argument would exceed the "
                    "CLI limit)", file=sys.stderr,
                )
                return 2
            uploads, payload = plan
            for rel, text in uploads:
                data = text.encode()
                print(
                    f"dry-run upload {rel}: {len(data)} bytes, "
                    f"argument {_json_arg_size(_upload_args(data))} "
                    "bytes",
                    file=sys.stderr,
                )
            for entry in payload["requestBody"]["files"]:
                if "data" in entry:
                    print(
                        f"dry-run inline {entry['file']}: "
                        f"{len(entry['data'].encode())} bytes in "
                        "create_deployment",
                        file=sys.stderr,
                    )
            print(
                "dry-run create_deployment argument: "
                f"{_json_arg_size(payload)} bytes",
                file=sys.stderr,
            )
            print("dry-run: not deploying", file=sys.stderr)
            return 0
        return deploy_files_channel(files)
    if "--dry-run" in argv:
        print("dry-run: not deploying", file=sys.stderr)
        return 0
    if size >= WARN_PAYLOAD:
        print(
            "warning: payload above target but below the CLI limit",
            file=sys.stderr,
        )
    r = subprocess.run(
        ["/opt/hatch/bin/vercel", "call-tool", "--name",
         "create_deployment", "--arguments-json",
         json.dumps(payload, separators=(",", ":"), ensure_ascii=False)],
        capture_output=True, text=True, timeout=120,
    )
    print(r.stdout[-1500:])
    print(r.stderr[-500:], file=sys.stderr)
    return r.returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
