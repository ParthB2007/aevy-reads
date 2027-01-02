import argparse, hashlib, html, json, re, sys
from datetime import date, datetime
from io import BytesIO
from pathlib import Path
from urllib.parse import parse_qs, urljoin, urlparse
import requests
from bs4 import BeautifulSoup
from PIL import Image, ImageOps, UnidentifiedImageError

POSTS = "https://www.youtube.com/@aevytv/posts?hl=en"
DOCS = Path("docs")
DATA = DOCS / "articles.json"
STATUS = DOCS / "status.json"
THUMBS = DOCS / "thumbs"
UA = {"User-Agent": "Mozilla/5.0", "Accept-Language": "en"}
UA_ARTICLE = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}
THUMB_MAX_WIDTH = 640
THUMB_MIN_DIM = 100
THUMB_QUALITY = 75
WPM = 220
MIN_WORDS = 150
MAX_DESC = 240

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

def clean_text(value):
    if not isinstance(value, str):
        return None
    text = re.sub(r"\s+", " ", html.unescape(value)).strip()
    return text or None

def truncate_text(text, limit=MAX_DESC):
    text = clean_text(text)
    if not text or len(text) <= limit:
        return text
    cut = text[:limit].rsplit(" ", 1)[0].rstrip(" ,;:-–—")
    return (cut or text[:limit].rstrip()) + "…"

def slug_title(url):
    part = urlparse(url).path.rstrip("/").split("/")[-1]
    if not part:
        return urlparse(url).netloc.removeprefix("www.")
    return part.replace("-", " ").replace("_", " ").capitalize()

def is_pdf_url(url):
    return urlparse(url).path.lower().endswith(".pdf")

def is_homepage_or_about(url):
    path = urlparse(url).path.lower()
    return path in ("", "/") or bool(re.fullmatch(r"/about/?", path))

def parse_date(value):
    text = clean_text(value)
    if not text:
        return None
    m = re.match(r"^(\d{4}-\d{2}-\d{2})", text)
    if m:
        try:
            dt = date.fromisoformat(m.group(1))
            return dt.isoformat() if 1990 <= dt.year <= 2035 else None
        except ValueError:
            pass
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        return dt.date().isoformat() if 1990 <= dt.year <= 2035 else None
    except ValueError:
        pass
    for fmt in ("%B %d, %Y", "%b %d, %Y", "%d %B %Y", "%d %b %Y"):
        try:
            dt = datetime.strptime(text, fmt).date()
            return dt.isoformat() if 1990 <= dt.year <= 2035 else None
        except ValueError:
            continue
    return None

def json_ld_nodes(soup):
    nodes = []
    def collect_node(obj):
        if isinstance(obj, dict):
            if isinstance(obj.get("@graph"), list):
                for item in obj["@graph"]:
                    collect_node(item)
            nodes.append(obj)
        elif isinstance(obj, list):
            for item in obj:
                collect_node(item)
    for tag in soup.find_all("script", attrs={"type": re.compile(r"ld\+json", re.I)}):
        raw = tag.string or tag.get_text()
        if not raw or not raw.strip():
            continue
        try:
            collect_node(json.loads(raw))
        except json.JSONDecodeError:
            continue
    return nodes

def first_name(value):
    if isinstance(value, str):
        text = clean_text(value)
        return text if text and not re.match(r"^https?://", text, re.I) else None
    if isinstance(value, dict):
        return first_name(value.get("name"))
    if isinstance(value, list):
        names = [n for n in (first_name(item) for item in value) if n]
        return ", ".join(dict.fromkeys(names)) or None
    return None

def first_image_url(value):
    if isinstance(value, str):
        return clean_text(value)
    if isinstance(value, dict):
        return first_image_url(value.get("url") or value.get("contentUrl"))
    if isinstance(value, list):
        for item in value:
            found = first_image_url(item)
            if found:
                return found
    return None

def meta_content(soup, *selectors):
    for attr, key in selectors:
        tag = soup.find("meta", attrs={attr: re.compile(f"^{re.escape(key)}$", re.I)})
        if tag and tag.get("content"):
            text = clean_text(tag["content"])
            if text:
                return text
    return None

def extract_metadata(soup, url):
    nodes = json_ld_nodes(soup)
    article_types = {"Article", "NewsArticle", "BlogPosting", "ScholarlyArticle", "WebPage"}

    def ld_pick(field, prefer_article=True):
        if prefer_article:
            for node in nodes:
                ntype = node.get("@type")
                types = {ntype} if isinstance(ntype, str) else set(ntype or [])
                if types & article_types and node.get(field):
                    return node[field]
        for node in nodes:
            if node.get(field):
                return node[field]
        return None

    title = (
        meta_content(soup, ("property", "og:title"), ("name", "twitter:title"))
        or first_name(ld_pick("headline"))
        or (clean_text(soup.title.string) if soup.title and soup.title.string else None)
        or (clean_text(soup.find("h1").get_text(" ", strip=True)) if soup.find("h1") else None)
    )
    description = truncate_text(
        meta_content(
            soup,
            ("property", "og:description"),
            ("name", "twitter:description"),
            ("name", "description"),
        )
        or clean_text(str(ld_pick("description") or ""))
    )
    raw_img = (
        meta_content(
            soup,
            ("property", "og:image:secure_url"),
            ("property", "og:image"),
            ("name", "twitter:image"),
            ("name", "twitter:image:src"),
        )
        or first_image_url(ld_pick("image"))
    )
    image_url = None
    if raw_img and not raw_img.lower().startswith("data:"):
        candidate = urljoin(url, raw_img)
        if urlparse(candidate).scheme in ("http", "https"):
            image_url = candidate

    raw_author = (
        meta_content(soup, ("name", "author"), ("property", "article:author"))
        or first_name(ld_pick("author"))
    )
    author = raw_author if raw_author and not re.match(r"^https?://", raw_author, re.I) else None

    publication = (
        meta_content(soup, ("property", "og:site_name"), ("name", "application-name"))
        or first_name(ld_pick("publisher"))
    )

    published = None
    for raw_date in (
        meta_content(
            soup,
            ("property", "article:published_time"),
            ("property", "og:article:published_time"),
            ("name", "date"),
            ("name", "pubdate"),
            ("name", "DC.date.issued"),
            ("name", "publish-date"),
        ),
        ld_pick("datePublished"),
        (soup.find("time", attrs={"datetime": True}) or {}).get("datetime"),
    ):
        published = parse_date(raw_date)
        if published:
            break

    return {
        "title": title,
        "description": description,
        "image_url": image_url,
        "author": author,
        "publication": publication,
        "published": published,
    }

def estimate_read_time(soup, url, content_type=""):
    if is_pdf_url(url) or "pdf" in content_type.lower() or is_homepage_or_about(url):
        return None
    clone = BeautifulSoup(str(soup), "html.parser")
    for tag in clone.find_all(["script", "style", "noscript", "svg", "nav", "header",
                               "footer", "aside", "form", "button", "iframe"]):
        tag.decompose()
    articles = clone.find_all("article")
    container = None
    if len(articles) == 1:
        container = articles[0]
    if container is None:
        container = (
            clone.find("main")
            or clone.find(attrs={"role": "main"})
            or clone.select_one(".post-content, .article-content, .entry-content, .available-content, .body.markup")
            or clone.body
        )
    if container is None:
        return None
    words = re.findall(r"\b[\w'-]+\b", container.get_text(" ", strip=True))
    if len(words) < MIN_WORDS:
        return None
    return max(1, round(len(words) / WPM))

def download_thumbnail(image_url, article_url):
    if not image_url:
        return None
    THUMBS.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(article_url.encode("utf-8")).hexdigest()[:12]
    out_path = THUMBS / f"{digest}.webp"
    try:
        headers = {**UA_ARTICLE, "Referer": article_url, "Accept": "image/avif,image/webp,image/*,*/*;q=0.8"}
        r = requests.get(image_url, headers=headers, timeout=15)
        r.raise_for_status()
        ctype = (r.headers.get("Content-Type") or "").lower()
        if "svg" in ctype or (ctype and not ctype.startswith("image/") and "octet-stream" not in ctype):
            return None
        with Image.open(BytesIO(r.content)) as img:
            img = ImageOps.exif_transpose(img)
            w, h = img.size
            if w < THUMB_MIN_DIM or h < THUMB_MIN_DIM:
                return None
            if img.mode in ("RGBA", "LA", "P"):
                rgba = img.convert("RGBA")
                bg = Image.new("RGB", rgba.size, (20, 20, 20))
                bg.paste(rgba, mask=rgba.split()[-1])
                img = bg
            elif img.mode != "RGB":
                img = img.convert("RGB")
            if img.width > THUMB_MAX_WIDTH:
                new_h = max(1, round(img.height * (THUMB_MAX_WIDTH / img.width)))
                img = img.resize((THUMB_MAX_WIDTH, new_h), Image.Resampling.LANCZOS)
            img.save(out_path, format="WEBP", quality=THUMB_QUALITY, method=6)
        return f"thumbs/{out_path.name}"
    except (requests.RequestException, UnidentifiedImageError, OSError, ValueError) as exc:
        print(f"  thumb skip ({article_url}): {exc}")
        return None

def is_weak_title(title, url):
    if not title:
        return True
    cleaned = clean_text(title) or ""
    if re.search(r"\.(html?|pdf)$", cleaned, re.I):
        return True
    if cleaned.lower() == slug_title(url).lower():
        return True
    return False

def fetch_metadata(url, existing=None):
    existing = existing or {}
    entry = {
        "url": url,
        "title": clean_text(existing.get("title")) or slug_title(url),
        "found": existing.get("found") or date.today().isoformat(),
        "description": existing.get("description"),
        "image": existing.get("image"),
        "read_time": existing.get("read_time"),
        "author": existing.get("author"),
        "publication": existing.get("publication"),
        "published": existing.get("published"),
    }
    if is_pdf_url(url):
        entry.update({"description": None, "image": None, "read_time": None,
                      "author": None, "publication": entry["publication"], "published": entry["published"]})
        return entry

    try:
        r = requests.get(url, headers=UA_ARTICLE, timeout=20)
        r.raise_for_status()
    except requests.RequestException as exc:
        print(f"  fetch error ({url}): {exc}")
        return entry

    ctype = (r.headers.get("Content-Type") or "").lower()
    if "pdf" in ctype or ("html" not in ctype and "xml" not in ctype and ctype):
        return entry

    r.encoding = r.apparent_encoding or r.encoding or "utf-8"
    soup = BeautifulSoup(r.text, "html.parser")
    meta = extract_metadata(soup, r.url or url)

    if meta["title"] and not is_weak_title(meta["title"], url):
        entry["title"] = meta["title"]
    elif meta["title"] and is_weak_title(existing.get("title"), url):
        entry["title"] = meta["title"]
    entry["description"] = meta["description"] if meta["description"] is not None else entry["description"]
    entry["author"] = meta["author"] if meta["author"] is not None else entry["author"]
    entry["publication"] = meta["publication"] if meta["publication"] is not None else entry["publication"]
    entry["published"] = meta["published"] if meta["published"] is not None else entry["published"]
    entry["read_time"] = estimate_read_time(soup, r.url or url, ctype)

    thumb = download_thumbnail(meta["image_url"], url)
    if thumb:
        entry["image"] = thumb
    elif entry["image"] and not (DOCS / entry["image"]).exists():
        entry["image"] = None
    return entry

def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="Scrape Aevy TV reading list links and metadata.")
    parser.add_argument("--backfill", action="store_true",
                        help="Refresh metadata and thumbnails for existing entries in docs/articles.json.")
    args = parser.parse_args()

    old = json.loads(DATA.read_text(encoding="utf-8")) if DATA.exists() else []
    if args.backfill:
        updated = []
        for idx, item in enumerate(old, 1):
            print(f"[{idx}/{len(old)}] {item['url']}")
            enriched = fetch_metadata(item["url"], existing=item)
            print(f"  title={enriched['title']!r} img={bool(enriched['image'])} "
                  f"min={enriched['read_time']} pub={enriched['published']} "
                  f"author={enriched['author']!r} site={enriched['publication']!r}")
            updated.append(enriched)
        DATA.write_text(json.dumps(updated, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"Backfilled {len(updated)} article(s)")
        return

    seen = {a["url"] for a in old}
    new = [fetch_metadata(u) for u in collect() if u not in seen]
    DATA.write_text(json.dumps(new + old, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    STATUS.write_text(json.dumps({"last_scraped": date.today().isoformat()}, indent=2) + "\n", encoding="utf-8")
    print(f"{len(new)} new article(s)")

if __name__ == "__main__":
    main()