#!/usr/bin/env python3
"""Reelmino X outreach engine.

Takes a leads file (small businesses found on X), renders a short vertical
sample ad for the best leads through the Reelmino API, publishes each one as a
share page at https://reelmino.com/s/<slug>/ and writes reply drafts.

Nothing is ever posted to X. Replies are drafts for a human to approve.

Commands
  run      submit new samples (capped per day) and wait for them to finish
  submit   submit new samples without waiting
  collect  pull finished videos, build share pages, write the output JSON
  status   print today's state

Paths (override with env vars)
  X_OUTREACH_HOME   /root/x-outreach           state, logs, outputs
  SHARE_ROOT        /srv/reelmino-share        served by Caddy at /s/*
  REELMINO_API      https://reelmino.com/api
  REELMINO_SESSION  studio_session cookie (default: read from ENV_FILE)
  ENV_FILE          /root/studio-agents/infra/hetzner/.env
  X_OUTREACH_DAILY_CAP  3
"""
from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HOME = Path(os.environ.get("X_OUTREACH_HOME", "/root/x-outreach"))
SHARE_ROOT = Path(os.environ.get("SHARE_ROOT", "/srv/reelmino-share"))
API = os.environ.get("REELMINO_API", "https://reelmino.com/api").rstrip("/")
SITE = os.environ.get("REELMINO_SITE", "https://reelmino.com").rstrip("/")
ENV_FILE = Path(os.environ.get("ENV_FILE", "/root/studio-agents/infra/hetzner/.env"))
DAILY_CAP = int(os.environ.get("X_OUTREACH_DAILY_CAP", "3"))
WORKER = os.environ.get("X_OUTREACH_FFMPEG_CONTAINER", "studio-agents-worker-1")
STATE = HOME / "data" / "state.json"
OUT_LATEST = HOME / "data" / "outreach-latest.json"
UTM = "utm_source=x&utm_medium=reply&utm_campaign=sample"
REPLY_MAX = 240
X_URL_LEN = 23  # X counts every link as 23 characters


def log(msg: str) -> None:
    print(f"[x-outreach {dt.datetime.now().strftime('%H:%M:%S')}] {msg}", file=sys.stderr, flush=True)


def today() -> str:
    return dt.date.today().isoformat()


def load_json(path: Path, default):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def save_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2))
    tmp.replace(path)


def session() -> str:
    value = os.environ.get("REELMINO_SESSION", "").strip()
    if value:
        return value
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text().splitlines():
            if line.startswith("REELMINO_SESSION="):
                return line.split("=", 1)[1].strip().strip('"')
    raise SystemExit("REELMINO_SESSION is not set (env or ENV_FILE)")


def api(path: str, method: str = "GET", body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        f"{API}{path}",
        data=data,
        method=method,
        headers={"cookie": f"studio_session={session()}", "content-type": "application/json", "user-agent": "reelmino-x-outreach"},
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            text = res.read().decode()
    except urllib.error.HTTPError as err:
        raise RuntimeError(f"{path} -> {err.code}: {err.read().decode()[:240]}") from None
    return json.loads(text) if text else {}


def slugify(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s[:40] or "business"


def brief_for(lead: dict) -> dict:
    name = lead["business_name"]
    kind = lead.get("business_type", "small business")
    where = lead.get("location", "")
    desc = lead["description"]
    return {
        "title": f"Sample ad for {name}",
        "sourceText": "\n".join(
            [
                f"A short vertical social promo ad for {name}, a {kind}{' in ' + where if where else ''}.",
                desc,
                lead.get("occasion", ""),
                f"Show what customers get at {name}: the place, the products and happy customers. End with the name {name} on screen and an inviting call to visit.",
                "Platform: Instagram Reels, TikTok and X.",
            ]
        ).strip(),
        "targetAudience": lead.get("audience", f"local customers of a {kind}"),
        "language": "en",
        "instructions": (
            f"This ad is for {name} only. Do not mention Reelmino or any software. "
            "Open on the most appealing shot in the first second. Three short lines of narration, warm and upbeat. "
            "No prices, phone numbers or addresses on screen unless given above."
        ),
        "branding": {"slogan": lead.get("slogan") or name},
        "durationSeconds": int(lead.get("duration_seconds", 20)),
        "aspectRatio": "9:16",
        "budgetMode": True,
        "approvalMode": "auto",
    }


def run_state(run_id: str) -> tuple[str, str]:
    view = api(f"/runs/{run_id}")
    status = str(view.get("status", "")).upper()
    err = ""
    for stage in view.get("stages") or []:
        if str(stage.get("status", "")).upper() == "FAILED":
            err = f"{stage.get('stage')}: {str(stage.get('error') or '')[:200]}"
    return status, err


def final_video_url(run_id: str) -> str | None:
    payload = api(f"/runs/{run_id}/artifacts")
    rows = payload if isinstance(payload, list) else payload.get("artifacts", [])
    finals = [r for r in rows if r.get("kind") == "final_video"]
    if not finals:
        return None
    signed = api(f"/artifacts/{finals[-1]['id']}/signed-url")
    return signed.get("url") or signed.get("signedUrl")


def make_poster(video: Path, poster: Path) -> bool:
    """Grab a frame at 1.5s with the worker container's ffmpeg (the host has none)."""
    try:
        with video.open("rb") as src, poster.open("wb") as dst:
            subprocess.run(
                ["docker", "exec", "-i", WORKER, "sh", "-c",
                 "cat > /tmp/xo_in.mp4 && ffmpeg -loglevel error -y -ss 1.5 -i /tmp/xo_in.mp4 -frames:v 1 -q:v 3 -f image2 pipe:1; rm -f /tmp/xo_in.mp4"],
                stdin=src, stdout=dst, check=True, timeout=120,
            )
        return poster.stat().st_size > 1000
    except Exception as exc:  # poster is optional
        log(f"poster failed: {exc}")
        poster.unlink(missing_ok=True)
        return False


def share_url(slug: str) -> str:
    return f"{SITE}/s/{slug}/"


def page_html(lead: dict, slug: str, has_poster: bool) -> str:
    name = html.escape(lead["business_name"])
    url = share_url(slug)
    cta = f"{SITE}/?{UTM}&utm_content={slug}"
    poster = f"{url}poster.jpg"
    title = f"A free promo video for {lead['business_name']}"
    desc = "Made in one sentence with Reelmino. Free to download and share."
    img_tags = (
        f'<meta property="og:image" content="{poster}">\n<meta name="twitter:image" content="{poster}">\n'
        if has_poster else ""
    )
    return f"""<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{html.escape(title)}</title>
<meta name="robots" content="noindex">
<meta name="description" content="{html.escape(desc)}">
<meta property="og:type" content="video.other">
<meta property="og:title" content="{html.escape(title)}">
<meta property="og:description" content="{html.escape(desc)}">
<meta property="og:url" content="{url}">
<meta property="og:video" content="{url}video.mp4">
<meta property="og:video:type" content="video/mp4">
<meta property="og:video:width" content="720"><meta property="og:video:height" content="1280">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{html.escape(title)}">
<meta name="twitter:description" content="{html.escape(desc)}">
{img_tags}<script async src="https://www.googletagmanager.com/gtag/js?id=G-JX95ZGHQ6Z"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){{dataLayer.push(arguments)}}gtag('js',new Date());gtag('config','G-JX95ZGHQ6Z',{{campaign_source:'x',campaign_medium:'reply',campaign_name:'sample'}});</script>
<style>
body{{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0b0b12;color:#fff;display:flex;justify-content:center}}
main{{max-width:440px;width:100%;padding:20px 16px 40px;text-align:center}}
h1{{font-size:1.35rem;margin:.2em 0 .6em}}
video{{width:100%;aspect-ratio:9/16;border-radius:16px;background:#000;box-shadow:0 10px 40px rgba(0,0,0,.5)}}
p{{color:#c9c9d6;line-height:1.5}}
.cta{{display:block;margin:18px 0 8px;padding:16px;border-radius:12px;background:linear-gradient(90deg,#7c3aed,#ec4899);color:#fff;font-weight:700;font-size:1.1rem;text-decoration:none}}
.dl{{color:#a5a5ff;font-size:.95rem}}
small{{color:#8a8a99}}
</style></head>
<body><main>
<h1>A free promo video for {name} 🎬</h1>
<video src="video.mp4" {'poster="poster.jpg" ' if has_poster else ''}controls playsinline preload="metadata"></video>
<p>We made this short ad for {name} from one sentence. It's yours, free to download and post on Reels, TikTok or X.</p>
<a class="dl" href="video.mp4" download="{slug}.mp4">⬇ Download the video</a>
<a class="cta" href="{cta}" onclick="gtag('event','sample_cta_click',{{slug:'{slug}'}})">Make yours free →</a>
<small>Your first video on Reelmino is free. No editing skills needed.</small>
</main></body></html>
"""


def reply_text(lead: dict, url: str) -> str:
    template = lead.get("reply_template") or (
        "Congrats on the opening! I made a quick promo video for {name}, free to use: {url}"
    )
    text = template.replace("{name}", lead["business_name"]).replace("{url}", url)
    counted = len(text.replace(url, "x" * X_URL_LEN))
    if counted > REPLY_MAX:
        text = f"I made a quick promo video for {lead['business_name']}, free to use: {url}"
    return text


def lead_key(lead: dict) -> str:
    return str(lead.get("post_id") or lead["post_url"])


def cmd_submit(args, state) -> None:
    leads = load_json(Path(args.leads), {}).get("leads", [])
    leads = sorted(leads, key=lambda l: -float(l.get("score", 0)))
    used = state["daily"].get(today(), 0)
    for lead in leads:
        key = lead_key(lead)
        if key in state["leads"]:
            continue
        if used >= DAILY_CAP:
            log(f"daily cap {DAILY_CAP} reached; {lead.get('author')} queued for a later day")
            break
        if args.only and lead.get("author") not in args.only and key not in args.only:
            continue
        slug = f"{slugify(lead['business_name'])}-{key[-5:]}"
        created = api("/runs", "POST", {"brief": brief_for(lead)})
        run_id = created.get("id")
        if not run_id:
            raise RuntimeError(f"no run id: {created}")
        state["leads"][key] = {"lead": lead, "slug": slug, "run_id": run_id, "status": "RENDERING", "submitted_at": dt.datetime.now().isoformat(timespec="seconds")}
        used += 1
        state["daily"][today()] = used
        save_json(STATE, state)
        log(f"submitted {lead.get('author')} -> run {run_id} slug {slug}")
        if args.max and used >= args.max:
            break


def cmd_collect(state) -> None:
    for key, row in state["leads"].items():
        if row["status"] in ("READY", "FAILED"):
            continue
        try:
            status, err = run_state(row["run_id"])
        except Exception as exc:
            log(f"{row['slug']}: status error {exc}")
            continue
        if status in ("FAILED", "CANCELLED"):
            row["status"], row["error"] = "FAILED", err
            log(f"{row['slug']}: failed {err}")
            continue
        remote = final_video_url(row["run_id"]) if status == "COMPLETED" else None
        if not remote:
            row["render_status"] = status
            continue
        folder = SHARE_ROOT / "s" / row["slug"]
        folder.mkdir(parents=True, exist_ok=True)
        video = folder / "video.mp4"
        with urllib.request.urlopen(remote, timeout=300) as res:
            video.write_bytes(res.read())
        has_poster = make_poster(video, folder / "poster.jpg")
        (folder / "index.html").write_text(page_html(row["lead"], row["slug"], has_poster))
        row.update(status="READY", share_url=share_url(row["slug"]), video_url=share_url(row["slug"]) + "video.mp4", ready_at=dt.datetime.now().isoformat(timespec="seconds"))
        log(f"{row['slug']}: ready {row['share_url']}")
    save_json(STATE, state)
    write_output(state)


def write_output(state) -> None:
    rows = []
    for key, row in state["leads"].items():
        lead = row["lead"]
        rows.append({
            "post_id": lead.get("post_id"), "post_url": lead.get("post_url"), "author": lead.get("author"),
            "business_name": lead.get("business_name"), "business_type": lead.get("business_type"),
            "why": lead.get("why"), "score": lead.get("score"), "status": row["status"],
            "run_id": row["run_id"], "share_url": row.get("share_url"), "video_url": row.get("video_url"),
            "reply_text": reply_text(lead, row["share_url"]) if row.get("share_url") else None,
            "error": row.get("error"), "submitted_at": row.get("submitted_at"),
        })
    out = {"generated_at": dt.datetime.now().isoformat(timespec="seconds"), "daily_cap": DAILY_CAP,
           "used_today": state["daily"].get(today(), 0), "items": rows}
    save_json(OUT_LATEST, out)
    save_json(HOME / "data" / f"outreach-{today()}.json", out)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("run", "submit"):
        s = sub.add_parser(name)
        s.add_argument("--leads", required=True)
        s.add_argument("--only", nargs="*", help="limit to these author handles or post ids")
        s.add_argument("--max", type=int, default=0, help="submit at most N now")
        if name == "run":
            s.add_argument("--wait-minutes", type=int, default=45)
    sub.add_parser("collect")
    sub.add_parser("status")
    args = p.parse_args()
    state = load_json(STATE, {"leads": {}, "daily": {}})
    if args.cmd in ("submit", "run"):
        cmd_submit(args, state)
    if args.cmd == "run":
        deadline = time.time() + args.wait_minutes * 60
        while True:
            cmd_collect(state)
            pending = [r for r in state["leads"].values() if r["status"] == "RENDERING"]
            if not pending or time.time() > deadline:
                break
            time.sleep(60)
    elif args.cmd == "collect":
        cmd_collect(state)
    elif args.cmd == "status":
        write_output(state)
    print(OUT_LATEST.read_text() if OUT_LATEST.exists() else "{}")


if __name__ == "__main__":
    main()
