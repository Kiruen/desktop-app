"""Render local verification evidence from a JSON manifest; --watch tracks active runs."""

import argparse
import hashlib
import html
import json
import os
import re
import statistics
import time
from datetime import datetime
from pathlib import Path

STATUS = {
    "pending": "待测",
    "progress": "进行中",
    "partial": "待续测",
    "failed": "失败",
    "passed": "通过",
    "blocked": "受阻",
}
escape = html.escape


def time_label(t):
    return datetime.fromtimestamp(t).strftime("%m-%d %H:%M:%S")


def read_file(path):
    data = path.read_bytes()
    return data.decode(
        "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig",
        errors="replace",
    ).replace("\r\n", "\n")


def inspect_stage(stage, directory):
    path = (directory / stage["path"]).resolve()
    goal = stage.get("expected", 0)
    status, note, checked, failures = "pending", "等待证据文件", 0, []
    modified = path.stat().st_mtime if path.is_file() else 0
    if stage.get("blocked"):
        status, note = "blocked", stage["blocked"]
    elif modified:
        status = "progress" if time.time() - modified < 600 else "partial"
        raw = read_file(path)
        kind = stage["kind"]
        if kind in ("scripts", "scores"):
            source_hashes = {}
            if stage.get("scripts"):
                scripts_path = (directory / stage["scripts"]).resolve()
                if scripts_path.is_file():
                    for entry in read_file(scripts_path).splitlines():
                        try:
                            script = json.loads(entry)
                        except json.JSONDecodeError:
                            continue
                        source_key = tuple(
                            script.get(k) for k in ("book", "group", "page", "round")
                        )
                        source_hashes[source_key] = hashlib.sha256(
                            script["script"].encode("utf8")
                        ).hexdigest()
            rows = {}
            for line in raw.splitlines():
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                key = row.get("key") or [
                    row.get(k) for k in ("book", "group", "page", "round")
                ]
                if not isinstance(key, list) or not key or key[0] == "calibration":
                    continue
                if stage.get("scripts") and (
                    tuple(key) not in source_hashes
                    or row.get("sha256") != source_hashes[tuple(key)]
                ):
                    continue
                rows[tuple(key)] = row
            checked = len(rows)
            if kind == "scores":
                for key, row in rows.items():
                    if row.get("pass", row.get("passed")) is False:
                        failures.append(
                            " / ".join(map(str, key))
                            + " · "
                            + row.get("explanation", "")
                        )
            last = next(reversed(rows), None)
            note = "最新记录 " + " / ".join(map(str, last)) if last else "等待记录"
            if kind == "scripts":
                latencies = [
                    row["firstMs"]
                    for row in rows.values()
                    if isinstance(row.get("firstMs"), (int, float))
                ]
                if latencies:
                    note += f" · 首句中位 {statistics.median(latencies) / 1000:.2f} 秒 · 最慢 {max(latencies) / 1000:.2f} 秒"
            elif not rows and stage.get("scripts"):
                status = "pending"
            if failures:
                status = "failed"
            elif goal and checked >= goal:
                status = "passed"
        elif kind == "audio":
            samples = []
            for line in raw.splitlines():
                if not line.startswith(("zf_", "zm_")):
                    continue
                try:
                    samples.extend(json.loads(line[line.index("[") :]))
                except (ValueError, TypeError):
                    continue
            checked = len(samples)
            note = (
                (
                    "首字节中位 "
                    + str(round(statistics.median(x["first_ms"] for x in samples)))
                    + " ms"
                )
                if samples
                else "等待合成记录"
            )
            if "Traceback" in raw:
                status = "failed"
                failures.append(raw[-700:])
            elif goal and checked >= goal:
                status = "passed"
        else:
            ok = re.search(
                stage.get("success", r"^\s*(\d+) passed(?:\s|$)"), raw, re.MULTILINE
            )
            failed = re.search(
                stage.get("failure", r"^\s*(?:[1-9]\d* failed|FAILED \(|Traceback \()"),
                raw,
                re.MULTILINE,
            )
            if failed:
                status = "failed"
                failures.append(
                    raw[max(0, failed.start() - 200) : failed.start() + 420]
                )
            elif ok:
                status = "passed"
            announced = re.search(r"Running (\d+) tests?", raw)
            completed = re.search(r"Ran (\d+) tests?", raw)
            if announced:
                goal = int(announced[1])
            checked = (
                len(re.findall(r"^\s*(?:ok|✓|✘|x)\s+\d+", raw, re.MULTILINE))
                if goal
                else 0
            )
            if status == "passed" and ok:
                if ok.lastindex and ok[1] and ok[1].isdigit():
                    checked = int(ok[1])
                elif completed:
                    checked = int(completed[1])
                if goal and checked < goal:
                    status = "partial"
            lines = [line.strip() for line in raw.splitlines() if line.strip()]
            note = (
                ok[0].strip()
                if status == "passed" and ok
                else lines[-1][:160]
                if lines
                else "已创建日志"
            )
    return {
        "name": stage["name"],
        "path": path,
        "status": status,
        "note": note,
        "checked": checked,
        "goal": goal,
        "updated": modified,
        "failures": failures,
        "detail": stage.get("detail", ""),
    }


def render(manifest):
    spec = json.loads(read_file(manifest))
    data = [inspect_stage(stage, manifest.parent) for stage in spec["stages"]]
    panels = []
    for row in data:
        n, goal = row["checked"], row["goal"]
        progress = (
            f"<progress value='{n}' max='{goal}'></progress> <small>{n} / {goal}</small>"
            if goal
            else ""
        )
        failure = "".join(
            "<li>" + escape(problem) + "</li>" for problem in row["failures"][:25]
        )
        link = (
            f"<a href='{escape(row['path'].as_uri(), quote=True)}'>查看证据</a>"
            if row["updated"]
            else ""
        )
        panels.append(f"""<article><header><h2>{escape(row["name"])}</h2><b class="{row["status"]}">{STATUS[row["status"]]}</b></header>
<p>{escape(row["detail"])}</p>{progress}<p>{escape(row["note"])}</p>
{("<details><summary>失败证据 · " + str(len(row["failures"])) + "</summary><ul>" + failure + "</ul></details>") if failure else ""}
<footer>{time_label(row["updated"]) if row["updated"] else "尚无更新"} {link}</footer></article>""")
    clips = []
    for audio in spec.get("audio", []):
        file = (manifest.parent / audio["path"]).resolve()
        if file.is_file():
            clips.append(
                f"<label>{escape(audio['name'])}<audio controls preload='none' src='{escape(file.as_uri(), quote=True)}'></audio></label>"
            )
    latest = max((row["updated"] for row in data), default=0)
    css = """*{box-sizing:border-box}body{background:#f6f4ee;color:#282c2d;font:15px Inter,'Microsoft YaHei',sans-serif;margin:0}main{max-width:1050px;margin:auto;padding:36px 20px}h1{font-size:2rem;margin:0 0 8px}h2{font-size:1rem;margin:0}p,small,footer{color:#535b5c}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:14px}article,label{border:1px solid #d9dad3;border-radius:12px;background:white;padding:16px;min-width:0}article p,li{overflow-wrap:anywhere}header,footer{display:flex;align-items:center;justify-content:space-between;gap:12px}b{padding:3px 8px;border-radius:12px;background:#eee;font-size:12px}.passed{color:#085a41;background:#e0f4e8}.failed,.blocked{color:#92342e;background:#ffede6}.progress,.partial{color:#735616;background:#fbf1d4}progress{width:72%;accent-color:#147660}a{color:#0c635c}details{margin:10px 0}label{display:grid;gap:8px}audio{width:100%}footer{border-top:1px solid #eee;padding-top:8px;font-size:.8rem}"""
    refresh = """setTimeout(function update(){if(!document.hidden&&!document.querySelector('details[open]')&&[...document.querySelectorAll('audio')].every(a=>a.paused)){location.reload()}else{setTimeout(update,8000)}},8000)"""
    page = f"""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>阅读器长测</title><style>{css}</style><main><h1>阅读器长测</h1><p>最近活动 {time_label(latest) if latest else "尚无"} · 本地证据</p><section>{"".join(panels)}</section><h3>发音对照</h3><section>{"".join(clips)}</section></main><script>{refresh}</script></html>"""
    output = manifest.parent / "index.html"
    if not output.exists() or output.read_text(encoding="utf8") != page:
        tmp = output.with_suffix(".tmp")
        tmp.write_text(page, encoding="utf8")
        os.replace(tmp, output)
    return data


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument(
        "--watch", action="store_true", help="Refresh index.html every five seconds"
    )
    parser.add_argument(
        "--init",
        action="store_true",
        help="Create a sample manifest and local dashboard",
    )
    args = parser.parse_args()
    if args.init:
        args.manifest.parent.mkdir(parents=True, exist_ok=True)
        example = {
            "stages": [
                {
                    "name": "语音合成",
                    "kind": "audio",
                    "path": "speech.log",
                    "expected": 24,
                },
                {"name": "播放器回录", "kind": "log", "path": "asr.log"},
                {"name": "界面自动化", "kind": "log", "path": "playwright.log"},
                {"name": "连续讲稿", "kind": "scripts", "path": "scripts.jsonl"},
                {
                    "name": "独立评审",
                    "kind": "scores",
                    "path": "scores.jsonl",
                    "scripts": "scripts.jsonl",
                },
            ],
            "audio": [],
        }
        with args.manifest.open("x", encoding="utf8") as output:
            json.dump(example, output, ensure_ascii=False, indent=2)
    while True:
        try:
            stages = render(args.manifest.resolve())
        except (PermissionError, FileNotFoundError, json.JSONDecodeError):
            if not args.watch:
                raise
            # Editors and log writers may replace files while this observer reads them.
            time.sleep(5)
            continue
        if not args.watch:
            for row in stages:
                print(
                    STATUS[row["status"]], row["name"], row["checked"], "/", row["goal"]
                )
            break
        time.sleep(5)
