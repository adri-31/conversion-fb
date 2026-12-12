import calendar
import json
import math
import os
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

BOOKS = ("winamax_fr", "betclic_fr", "unibet_fr")
OUT = Path(__file__).resolve().parents[1] / "site" / "data" / "odds.json"
API_KEY = os.environ.get("THE_ODDS_API_KEY", "").strip()
MIN_START_DELAY = timedelta(minutes=5)
QUOTA_RESERVE = 10
CACHE = OUT.parents[2] / '.scan-cache' / 'odds.json'
PRIORITY = ('soccer_france_ligue_one', 'soccer_epl', 'soccer_spain_la_liga', 'soccer_germany_bundesliga', 'soccer_italy_serie_a')
SCAN_HOURS = (7, 17)
SCAN_MINUTE = 17
FRESH_AGE = timedelta(hours=24)



def atomic_json(path, payload, **kwargs):
    # Reject non-standard numeric values and replace only after a complete write.
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps(payload, ensure_ascii=False, allow_nan=False, **kwargs)
    temporary = path.with_suffix(path.suffix + ".tmp")
    try:
        temporary.write_text(data, encoding="utf-8")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def write(payload):
    atomic_json(OUT, payload, indent=2)


def parse_iso(value):
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed if parsed.tzinfo is not None else None
    except ValueError:
        return None


def request_json(url, label):
    req = Request(url, headers={"User-Agent": "conversion-fb-github/2.0"})
    try:
        with urlopen(req, timeout=30) as response:
            body = json.loads(response.read().decode("utf-8"))
            quota = {
                "remaining": response.headers.get("x-requests-remaining"),
                "used": response.headers.get("x-requests-used"),
                "last": response.headers.get("x-requests-last"),
            }
            return body, quota, None
    except HTTPError as exc:
        # Do not publish arbitrary upstream error bodies or request URLs.
        return None, {}, f"{label}: API {exc.code}"
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        return None, {}, f"{label}: {type(exc).__name__}"


def active_soccer_sports():
    params = urlencode({"apiKey": API_KEY, "all": "false"})
    url = f"https://api.the-odds-api.com/v4/sports/?{params}"
    body, quota, error = request_json(url, "sports")
    # The sports catalogue endpoint does not consume odds credits.
    # Retry only temporary transport/server failures, never auth or rate limits.
    if error and any(token in error for token in ("URLError", "TimeoutError", "API 500", "API 502", "API 503", "API 504")):
        time.sleep(2)
        body, quota, error = request_json(url, "sports")
    if error or not isinstance(body, list):
        return [], quota, error or "sports: réponse invalide"

    sports = []
    for sport in body:
        if not isinstance(sport, dict):
            return [], quota, "sports: entrée invalide"
        key = sport.get("key", "")
        if not isinstance(key, str):
            return [], quota, "sports: identifiant invalide"
        if not sport.get("active"):
            continue
        if sport.get("group") != "Soccer" and not key.startswith("soccer_"):
            continue
        if sport.get("has_outrights"):
            continue
        if not key.startswith("soccer_") or not key.replace("_", "").isalnum():
            continue
        label = sport.get("title")
        sports.append((label if isinstance(label, str) and label else key, key))
    sports = [(label, key) for key, label in {key: label for label, key in sports}.items()]
    sports.sort(key=lambda x: x[0].casefold())
    return sports, quota, None


def object_list(value):
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def normalize_event(event, label, now):
    if not isinstance(event, dict):
        return None
    start = parse_iso(event.get("commence_time"))
    if start is None or start <= now + MIN_START_DELAY:
        return None

    home, away = event.get("home_team"), event.get("away_team")
    if not all(isinstance(value, str) and value for value in (home, away, event.get("id"))):
        return None
    if home == away:
        return None

    books = {}
    book_updates = {}
    for bookmaker in object_list(event.get("bookmakers")):
        key = bookmaker.get("key")
        if key not in BOOKS:
            continue
        for market in object_list(bookmaker.get("markets")):
            if market.get("key") != "h2h":
                continue
            outcomes = {o["name"]: o.get("price") for o in object_list(market.get("outcomes"))
                        if isinstance(o.get("name"), str)}
            if home in outcomes and away in outcomes and outcomes.get("Draw") is not None:
                try:
                    values = {"1": float(outcomes[home]), "N": float(outcomes["Draw"]),
                              "2": float(outcomes[away])}
                    if not all(math.isfinite(value) and value > 1 for value in values.values()):
                        continue
                    books[key] = values
                    raw_update = market.get("last_update") or bookmaker.get("last_update")
                    stamp = parse_iso(raw_update)
                    book_updates[key] = stamp.isoformat() if stamp and stamp <= now else None
                except (TypeError, ValueError, OverflowError):
                    continue
                break

    if not books:
        return None

    return {
        "id": event.get("id"),
        "sport": label,
        "sport_key": event.get("sport_key"),
        "time": event.get("commence_time"),
        "home": home,
        "away": away,
        "title": f"{home} - {away}",
        "books": books,
        "book_updates": book_updates,
    }


def fetch_sport(label, key):
    params = urlencode({
        "apiKey": API_KEY,
        "bookmakers": ",".join(BOOKS),
        "markets": "h2h",
        "oddsFormat": "decimal",
        "dateFormat": "iso",
    })
    url = f"https://api.the-odds-api.com/v4/sports/{key}/odds?{params}"
    body, quota, error = request_json(url, label)
    if not isinstance(body, list) or any(not isinstance(item, dict) for item in body):
        return [], quota, error or f"{label}: réponse invalide"
    return body, quota, error


def read_cache():
    try:
        value = json.loads(CACHE.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def next_scan(now):
    for offset in range(2):
        day = now + timedelta(days=offset)
        for hour in SCAN_HOURS:
            slot = day.replace(hour=hour, minute=SCAN_MINUTE, second=0, microsecond=0)
            if slot > now:
                return slot
    raise RuntimeError("next scan not found")


def monthly_slots(now):
    days = calendar.monthrange(now.year, now.month)[1] - now.day
    future_today = sum(now.replace(hour=h, minute=SCAN_MINUTE, second=0, microsecond=0) > now
                       for h in SCAN_HOURS)
    return 1 + days * len(SCAN_HOURS) + future_today


def scan_budget(remaining, now, full, manual=False):
    if manual:
        return min(5, max(0, remaining))
    usable = max(0, remaining - QUOTA_RESERVE)
    slots = monthly_slots(now)
    daily = min(5, usable // slots)
    if full:
        return min(40, max(daily, usable - 5 * (slots - 1)))
    return daily


def select_sports(sports, snapshots, budget, full):
    """Refresh least recently collected competitions, preserving daily core coverage."""
    priority = {key: i for i, key in enumerate(PRIORITY)}
    def age_key(item):
        label, key = item
        return (snapshots.get(key, {}).get("updated_at", ""),
                priority.get(key, len(PRIORITY)), label.casefold(), key)
    core = sorted((item for item in sports if item[1] in priority), key=age_key)
    secondary = sorted((item for item in sports if item[1] not in priority), key=age_key)
    if full:
        return (core + secondary)[:budget]
    # Three core and two secondary slots at normal five-credit budget.
    core_count = min(len(core), (budget * 3 + 4) // 5)
    chosen = core[:core_count] + secondary[:max(0, budget - core_count)]
    keys = {key for _, key in chosen}
    chosen += [item for item in sorted(sports, key=age_key) if item[1] not in keys][:max(0, budget - len(chosen))]
    return chosen


def main():
    now = datetime.now(timezone.utc)
    generated_at = now.isoformat()
    cache = read_cache()
    snapshots = cache.get("snapshots", {})
    last_success = cache.get("last_success")
    history = cache.get("history", [])
    if not isinstance(history, list):
        history = []
    errors = []
    quota = {}
    sports = []
    succeeded = 0
    attempted = 0
    planned = []
    refreshed = set()
    failed = set()
    api_status = "unavailable"
    # Manual scans use up to five remaining credits; scheduled scans keep their reserve.
    manual = os.environ.get("SCAN_MODE") == "manual"
    full = not manual and (os.environ.get("SCAN_MODE") == "full" or not snapshots)
    reserve = 0 if manual else QUOTA_RESERVE
    if not API_KEY:
        errors.append("clé API GitHub non configurée")
    else:
        sports, quota, error = active_soccer_sports()
        if error:
            errors.append(error)
        else:
            api_status = "available"
            try:
                remaining = int(quota.get("remaining"))
            except (TypeError, ValueError):
                remaining = None
                api_status = "quota_unknown"
                errors.append("quota API inconnu : collecte suspendue par sécurité")
            if remaining is not None:
                budget = scan_budget(remaining, now, full, manual=manual)
                if budget == 0:
                    api_status = "quota_paused"
                    errors.append("Quota API épuisé : attendre son renouvellement." if manual else "Collecte suspendue pour préserver le quota API mensuel.")
                planned = select_sports(sports, snapshots, budget, full)
                for label, key in planned:
                    if remaining <= reserve:
                        errors.append("Collecte arrêtée pour préserver les crédits de sécurité.")
                        break
                    attempted += 1
                    raw, q, error = fetch_sport(label, key)
                    if q:
                        quota = q
                        try:
                            remaining = int(q.get("remaining"))
                        except (TypeError, ValueError):
                            # Assume one credit when headers are missing.
                            remaining -= 1
                    else:
                        remaining -= 1
                    if error:
                        failed.add(key)
                        errors.append(error)
                        if "API 401" in error or "API 403" in error or "API 429" in error:
                            break
                        continue
                    normalized = [normalize_event(event, label, now) for event in raw]
                    snapshots[key] = {"updated_at": generated_at, "label": label,
                                      "events": [event for event in normalized if event]}
                    refreshed.add(key)
                    succeeded += 1
                if failed:
                    api_status = "degraded" if succeeded else "unavailable"

    if succeeded:
        last_success = generated_at
    # Retain historical snapshots in the private runner cache, not in the live
    # calculation dataset. Only successful collections from the last 24h qualify.
    active_keys = {key for _, key in sports}
    fresh_events = {}
    competition_health = []
    labels = dict((key, label) for label, key in sports)
    for key in sorted(active_keys | set(snapshots)):
        snapshot = snapshots.get(key, {})
        updated = parse_iso(snapshot.get("updated_at"))
        fresh = updated is not None and timedelta(0) <= now - updated <= FRESH_AGE
        eligible = not sports or key in active_keys
        competition_health.append({
            "key": key,
            "label": labels.get(key) or snapshot.get("label") or key,
            "last_success_at": snapshot.get("updated_at"),
            "status": ("refreshed" if key in refreshed else "failed" if key in failed else
                       "cached" if fresh else "stale" if updated else "not_scanned") if eligible else "inactive",
            "matches": sum(1 for event in snapshot.get("events", [])
                           if (parse_iso(event.get("time")) or now) > now + MIN_START_DELAY) if fresh and eligible else 0,
        })
    for key, snapshot in snapshots.items():
        updated = parse_iso(snapshot.get("updated_at"))
        if updated is None or not timedelta(0) <= now - updated <= FRESH_AGE:
            continue
        if sports and key not in active_keys:
            continue
        for event in snapshot.get("events", []):
            start = parse_iso(event.get("time"))
            if start is not None and start > now + MIN_START_DELAY and event.get("id"):
                fresh_events[event["id"]] = {**event, "collected_at": snapshot.get("updated_at")}

    events = sorted(fresh_events.values(), key=lambda event: event["time"])
    history = (history + [{
        "attempted_at": generated_at,
        "api_status": api_status,
        "mode": "manual" if manual else "full" if full else "priority",
        "planned": len(planned),
        "attempted": attempted,
        "succeeded": succeeded,
        "errors": len(errors),
        "remaining": quota.get("remaining"),
        "matches": len(events),
    }])[-70:]
    atomic_json(CACHE, {"snapshots": snapshots, "last_success": last_success, "history": history})
    error = None if succeeded and events else (
        "aucun match exploitable" if succeeded else
        "aucun nouveau scan réussi ; données précédentes conservées"
    )
    write({
        "generated_at": last_success,
        "attempted_at": generated_at,
        "api_status": api_status,
        "competitions": competition_health,
        "scan_history": history,
        "freshness_limit_hours": int(FRESH_AGE.total_seconds() // 3600),
        "next_scan_at": None if manual else next_scan(now).isoformat(),
        "events": events,
        "quota": quota,
        "errors": [str(item).replace(API_KEY, "[masqué]") if API_KEY else str(item) for item in errors],
        "sports_scanned": succeeded,
        "sports_planned": len(planned),
        "sports_available": len(sports),
        "scan_mode": "manual" if manual else "full" if full else "priority",
        "complete_scan": bool(sports) and succeeded == len(sports),
        "books": list(BOOKS),
        "error": error,
    })
    print(f"Generated {len(events)} events from {succeeded}/{len(planned)} planned soccer competitions; "
          f"attempted={attempted}; available={len(sports)}; errors={len(errors)}; "
          f"remaining={quota.get('remaining', '?')}")


if __name__ == "__main__":
    main()
