import html, json, re, sys
from datetime import date
from pathlib import Path
from urllib.parse import parse_qs, urlparse
import requests

POSTS = "https://www.youtube.com/@aevytv/posts?hl=en"
DATA = Path("docs/articles.json")
STATUS = Path("docs/status.json")
UA = {"User-Agent": "Mozilla/5.0", "Accept-Language": "en"}

def walk(node, key):
    """Yield every value stored under `key`, at any depth."""
    if isinstance(node, dict):
        for k, v in node.items():
            if k == key:
                yield v
            yield from walk(v, key)
    elif isinstance(node, list):
        for v in node:
            yield from walk(v, key)

SKIP = ("youtube.com", "youtu.be", "aevytv.com")

def clean(url):
    """Return an outside article link, or None."""
    if url.startswith("/"):
        url = "https://www.youtube.com" + url
    p = urlparse(url)
    if p.netloc.endswith("youtube.com") and p.path == "/redirect":
        url = parse_qs(p.query).get("q", [""])[0]
        p = urlparse(url)
    if p.scheme not in ("http", "https") or p.netloc.endswith(SKIP):
        return None
    # drop tracking parameters from Substack-style links
    if "/p/" in p.path:
        return f"https://{p.netloc}{p.path}"
    return url

def initial(url):
    r = requests.get(url, headers=UA, cookies={"SOCS": "CAI"}, timeout=30)
    r.raise_for_status()
    m = re.search(r"var ytInitialData\s*=\s*", r.text)
    if not m:
        sys.exit("YouTube data not found (blocked or page layout changed)")
    return r.text, json.JSONDecoder().raw_decode(r.text, m.end())[0]

def browse(page, token):
    key = re.search(r'"INNERTUBE_API_KEY":"([^"]+)"', page).group(1)
    ver = re.search(r'"INNERTUBE_CLIENT_VERSION":"([^"]+)"', page).group(1)
    r = requests.post(
        "https://www.youtube.com/youtubei/v1/browse?key=" + key,
        headers=UA, timeout=30,
        json={"context": {"client": {"clientName": "WEB", "clientVersion": ver, "hl": "en"}},
              "continuation": token})
    r.raise_for_status()
    return r.json()

def links_in(comment):
    """Links in one comment: the real targets first, plain text as a fallback."""
    urls = [u for u in walk(comment, "url") if isinstance(u, str)]
    found = [l for l in (clean(u) for u in urls if "/redirect" in u or "/p/" in u) if l]
    if not found:
        for text in walk(comment.get("properties", {}), "content"):
            if isinstance(text, str):
                found += [l for l in map(clean, re.findall(r"https?://[^\s]+", text))
                          if l and not l.endswith(("...", "\u2026"))]
    return found

def pinned_links(post_id):
    page, data = initial(f"https://www.youtube.com/post/{post_id}?hl=en")
    token = next((c["token"]
                  for section in walk(data, "itemSectionRenderer")
                  for c in walk(section, "continuationCommand")), None)
    if not token:
        print(post_id, "no comment section found")
        return []
    links = []
    # only the channel owner's comments count, so viewers' links are ignored
    for c in walk(browse(page, token), "commentEntityPayload"):
        if c.get("author", {}).get("isCreator"):
            links += links_in(c)
    print(post_id, f"{len(links)} link(s)")
    return links

def recent(post):
    """True if the post is at most 3 weeks old, going by YouTube's "2 weeks ago" text."""
    text = " ".join(r.get("text", "") for r in post.get("publishedTimeText", {}).get("runs", []))
    m = re.search(r"(\d+) (week|month|year)", text)
    return not m or (m.group(2) == "week" and int(m.group(1)) <= 3)

def post_ids(limit=20):
    page, data = initial(POSTS)
    ids = []
    while True:
        for post in walk(data, "backstagePostRenderer"):
            if post.get("postId") and recent(post) and post["postId"] not in ids:
                ids.append(post["postId"])
        token = next((c.get("token") for c in walk(data, "continuationCommand")), None)
        older = any(not recent(p) for p in walk(data, "backstagePostRenderer"))
        if len(ids) >= limit or older or not token:
            break
        data = browse(page, token)
    if not ids:
        sys.exit("No community posts found (page layout may have changed)")
    return ids[:limit]

def collect():
    links = []
    for pid in post_ids():
        for link in pinned_links(pid):
            if link not in links:
                links.append(link)
    if not links:
        sys.exit("No links found in any creator comment (see log above)")
    return links

def title_of(url):
    try:
        r = requests.get(url, headers=UA, timeout=20)
        r.raise_for_status()
        m = re.search(r'<meta[^>]+property="og:title"[^>]+content="([^"]*)"', r.text)
        if m:
            return html.unescape(m.group(1))
    except requests.RequestException:
        pass
    return url.rstrip("/").split("/")[-1].replace("-", " ").capitalize()

def main():
    old = json.loads(DATA.read_text()) if DATA.exists() else []
    seen = {a["url"] for a in old}
    new = [{"url": u, "title": title_of(u), "found": date.today().isoformat()}
           for u in collect() if u not in seen]
    DATA.write_text(json.dumps(new + old, indent=2, ensure_ascii=False))
    STATUS.write_text(json.dumps({"last_scraped": date.today().isoformat()}, indent=2))
    print(f"{len(new)} new article(s)")

if __name__ == "__main__":
    main()