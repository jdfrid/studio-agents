# X outreach engine

Finds-to-drafts pipeline for Reelmino's X outreach. **It never posts to X.**
Every reply is a draft that the owner approves by hand.

## Flow

1. **Leads** (outside this repo): an agent searches recent X posts for small
   businesses that just opened or ask for marketing help, scores them and writes
   `/root/x-outreach/data/leads-YYYY-MM-DD.json` (UTC date). Format:
   ```json
   {"leads": [{"post_id": "...", "post_url": "...", "author": "handle",
     "business_name": "...", "business_type": "...", "location": "...",
     "description": "one sentence for the video prompt", "occasion": "...",
     "slogan": "...", "why": "...", "score": 9,
     "reply_template": "Congrats! I made a quick promo video for {name}, free to use: {url}"}]}
   ```
2. **Samples**: `x_outreach.py submit` sends a 20 s, 9:16, budget-mode brief for
   the highest-scored new leads to `POST /api/runs` (studio_session cookie from
   `REELMINO_SESSION` in `infra/hetzner/.env`). Capped at
   `X_OUTREACH_DAILY_CAP` (default 3) per UTC day; extra leads wait.
3. **Share pages**: `x_outreach.py collect` downloads each finished video to
   `/srv/reelmino-share/s/<slug>/video.mp4`, grabs a poster frame with the worker
   container's ffmpeg, and writes `index.html` (video, download link,
   "Make yours free" CTA to `https://reelmino.com/?utm_source=x&utm_medium=reply&utm_campaign=sample&utm_content=<slug>`, GA4 event `sample_cta_click`).
4. **Output**: `/root/x-outreach/data/outreach-latest.json` (and a dated copy)
   lists each lead with `status`, `share_url`, `video_url` and `reply_text`
   (under 240 X-counted characters).

## Commands

```bash
python3 /root/x-outreach/bin/x_outreach.py run --leads /root/x-outreach/data/leads-2026-12-09.json   # submit + wait
/root/x-outreach/bin/daily.sh                      # submit today's leads, collect once
python3 /root/x-outreach/bin/x_outreach.py collect  # pull finished renders (cron every 10 min)
python3 /root/x-outreach/bin/x_outreach.py status
```

Install: copy `x_outreach.py` and `daily.sh` to `/root/x-outreach/bin/`.

## Hosting (Caddy, host config)

`/s/*` on reelmino.com is served straight from the host by Caddy, so no web
image rebuild is needed. Inside the `reelmino.com, www.reelmino.com` block of
`/etc/caddy/Caddyfile`:

```
handle /s/* {
    root * /srv/reelmino-share
    header X-Robots-Tag "noindex"
    file_server
}
handle {
    reverse_proxy localhost:8080 { ... existing headers ... }
}
```

If `infra/hetzner/setup-domain.sh` rewrites the Caddyfile, add this block again.

## Cost

A completed budget-mode run cost $0.69 to $1.03 in the last two days
(image, HeyGen clip, music, text, TTS). At the cap of 3 per day: about
$2 to $3 per day. Failed renders that retry cost extra.
