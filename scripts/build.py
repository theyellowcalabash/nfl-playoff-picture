"""Rewrites js/snapshot.js from downloaded ESPN scoreboards, then bundles the page into one file.

Usage: python scripts/build.py [season feed_dir]
With no arguments it only rebuilds the single-file copy, nfl-playoff-picture.html.
"""
import datetime
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SNAPSHOT = ROOT / "js" / "snapshot.js"


def read(path):
    return path.read_text(encoding="utf-8")


def write(path, text):
    path.write_text(text, encoding="utf-8", newline="\n")


def team_index():
    abbrs = re.findall(r"^\s*\['([A-Z]{2,3})', '", read(ROOT / "js" / "engine.js"), re.M)
    assert len(abbrs) == 32, f"expected 32 teams in engine.js, found {len(abbrs)}"
    return {abbr: i for i, abbr in enumerate(abbrs)}


def parse(feed, teams):
    """The same compact form as parseScoreboard() in js/engine.js."""
    games = []
    for season_type, weeks in ((2, range(1, 19)), (3, (1, 2, 3, 5))):
        for week in weeks:
            board = json.loads(read(feed / f"{season_type}_{week}.json"))
            for event in board.get("events", []):
                game = event["competitions"][0]
                side = {c["homeAway"]: c for c in game["competitors"]}
                home, away = side["home"], side["away"]
                h, a = (teams.get(c["team"].get("abbreviation")) for c in (home, away))
                status = game["status"]
                kind = status["type"]
                if h is None or a is None or "CANCEL" in kind["name"]:
                    continue
                state = 2 if kind["state"] == "post" and kind["completed"] else 1 if kind["state"] == "in" else 0
                period = status.get("period", 0)
                left = 0 if state == 2 else 1
                if state == 1:
                    left = 0.06 if period > 4 else max(0.004, ((4 - period) * 900 + status.get("clock", 0)) / 3600)
                spread = ((game.get("odds") or [None])[0] or {}).get("spread")
                games.append({
                    "id": str(event["id"]), "type": event["season"]["type"], "week": event["week"]["number"],
                    "date": event["date"], "h": h, "a": a,
                    "hs": int(home.get("score") or 0) if state else 0,
                    "as": int(away.get("score") or 0) if state else 0,
                    "st": state, "left": left,
                    "line": -spread if isinstance(spread, (int, float)) else None,
                    "neutral": bool(game.get("neutralSite")), "tbd": game.get("timeValid") is False,
                    "clock": kind.get("shortDetail", "") if state == 1 else "",
                })
    return games


def update_snapshot(season, feed):
    games = parse(feed, team_index())
    assert len(games) >= 256, f"only {len(games)} games found, keeping the old snapshot"
    # ESPN drops the spread once a game ends, so keep the last one seen
    old = json.loads(read(SNAPSHOT).removeprefix("const SNAPSHOT = ").rstrip().rstrip(";")) if SNAPSHOT.exists() else {}
    lines = {g["id"]: g["line"] for g in old.get("games", [])}
    for g in games:
        if g["line"] is None:
            g["line"] = lines.get(g["id"])
    at = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    data = json.dumps({"season": season, "at": at, "games": games}, separators=(",", ":"))
    write(SNAPSHOT, "const SNAPSHOT = " + data.replace("<", "\\u003c").replace("},{", "},\n{") + ";\n")
    print(f"{len(games)} games, {sum(g['st'] == 2 for g in games)} final, {sum(g['st'] == 1 for g in games)} in progress")


def bundle():
    page = read(ROOT / "index.html")
    page = re.sub(r' *<link rel="stylesheet" href="(css/[^"]+)" />',
                  lambda m: "<style>\n" + read(ROOT / m[1]) + "</style>", page)
    page = re.sub(r' *<script src="(js/[^"]+)"></script>',
                  lambda m: "<script>\n" + read(ROOT / m[1]) + "</script>", page)
    out = ROOT / "nfl-playoff-picture.html"
    write(out, page)
    print(f"wrote {out.name}")


if __name__ == "__main__":
    if len(sys.argv) == 3:
        update_snapshot(int(sys.argv[1]), Path(sys.argv[2]))
    bundle()
