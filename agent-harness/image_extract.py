"""Extract product-image candidates from a JS-rendered product page.

Fast HTTP extraction lives in Next.js. This script is last-resort browser layer
for bot-protected or client-rendered shops. It reuses checkout harness Camoufox.
"""
import argparse
import json
import contextlib

from harness.browser import Browser


MARKER = "__IMAGE_CANDIDATES__ "


def extract(url: str, output: str | None = None) -> tuple[list[str], str]:
    browser = Browser(headless=True)
    candidates: list[str] = []
    try:
        page = browser.start()
        page.goto(url, wait_until="domcontentloaded", timeout=12_000)
        with contextlib.suppress(Exception):
            page.wait_for_timeout(400)
        result = page.evaluate(
            """
            () => {
              const found = [];
              const seen = new Set();
              const reject = /(logo|icon|sprite|avatar|badge|payment|favicon|tracking|pixel|spinner)/i;
              const add = (raw, score) => {
                if (!raw || typeof raw !== 'string') return;
                let value = raw.trim().replace(/&amp;/g, '&');
                if (value.includes(',')) {
                  const parts = value.split(',').map((part) => part.trim().split(/\\s+/)[0]).filter(Boolean);
                  value = parts[parts.length - 1] || value;
                }
                try { value = new URL(value, document.baseURI).href; } catch { return; }
                if (!value.startsWith('https://') || seen.has(value) || reject.test(new URL(value).pathname)) return;
                seen.add(value);
                found.push({ url: value, score });
              };

              for (const selector of [
                'meta[property="og:image:secure_url"]', 'meta[property="og:image"]',
                'meta[name="twitter:image:src"]', 'meta[name="twitter:image"]',
                'link[rel="image_src"]'
              ]) {
                for (const node of document.querySelectorAll(selector)) {
                  add(node.content || node.href, 1_000_000_000);
                }
              }

              const visitJson = (value) => {
                if (!value) return;
                if (Array.isArray(value)) { value.forEach(visitJson); return; }
                if (typeof value !== 'object') return;
                const type = value['@type'];
                const product = type === 'Product' || (Array.isArray(type) && type.includes('Product'));
                if (product) {
                  const images = Array.isArray(value.image) ? value.image : [value.image];
                  for (const image of images) add(typeof image === 'object' ? image?.url || image?.contentUrl : image, 950_000_000);
                }
                for (const child of Object.values(value)) visitJson(child);
              };
              for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
                try { visitJson(JSON.parse(script.textContent || 'null')); } catch {}
              }

              for (const image of Array.from(document.images).slice(0, 250)) {
                const rect = image.getBoundingClientRect();
                const area = Math.max(image.naturalWidth * image.naturalHeight, rect.width * rect.height);
                if (area < 18_000 || rect.width < 80 || rect.height < 80) continue;
                const inProduct = Boolean(image.closest('main, article, [class*="product" i], [class*="gallery" i], [class*="carousel" i], [data-testid*="product" i]'));
                const score = area + (inProduct ? 700_000_000 : 0);
                for (const candidate of [
                  image.currentSrc, image.src, image.srcset,
                  image.getAttribute('data-src'), image.getAttribute('data-lazy-src'),
                  image.getAttribute('data-original'), image.getAttribute('data-zoom-image'),
                  image.getAttribute('data-image'), image.getAttribute('data-srcset')
                ]) add(candidate, score);
              }

              for (const node of Array.from(document.querySelectorAll('main *, article *, [class*="product" i] *')).slice(0, 500)) {
                const background = getComputedStyle(node).backgroundImage;
                const match = background && background.match(/url\\(["']?([^"')]+)["']?\\)/);
                const rect = node.getBoundingClientRect();
                if (match && rect.width >= 120 && rect.height >= 120) add(match[1], 600_000_000 + rect.width * rect.height);
              }

              return found.sort((a, b) => b.score - a.score).slice(0, 16).map((item) => item.url);
            }
            """
        )
        if isinstance(result, list):
            candidates = [value for value in result if isinstance(value, str)][:16]
        if output:
            for candidate in candidates[:4]:
                try:
                    response = page.context.request.get(
                        candidate,
                        headers={"Referer": url, "Accept": "image/avif,image/webp,image/*,*/*;q=0.8"},
                        timeout=3_500,
                    )
                    content_type = (response.headers.get("content-type") or "").split(";", 1)[0].lower()
                    body = response.body() if response.ok else b""
                    if content_type in {"image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"} and 32 < len(body) <= 8 * 1024 * 1024:
                        with open(output, "wb") as handle:
                            handle.write(body)
                        return candidates, content_type
                except Exception:
                    continue
    finally:
        browser.close()
    return candidates, ""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", required=True)
    parser.add_argument("--output")
    args = parser.parse_args()
    try:
        candidates, image_type = extract(args.url, args.output)
        result = {"candidates": candidates, "imageType": image_type, "error": ""}
    except Exception as error:  # Browser failures must not break image response.
        result = {"candidates": [], "imageType": "", "error": str(error)[:240]}
    print(MARKER + json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
