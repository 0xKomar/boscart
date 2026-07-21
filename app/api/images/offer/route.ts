import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { extractImagesWithCamoufox } from "@/lib/camoufox-image";

export const runtime = "nodejs";
export const maxDuration = 50;

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PAGE_BYTES = 700 * 1024;
const MAX_REDIRECTS = 3;
const MEMORY_CACHE_TTL = 15 * 60_000;
const MAX_MEMORY_ENTRIES = 24;
const MAX_MEMORY_IMAGE_BYTES = 2 * 1024 * 1024;

type LoadedImage = { bytes: Uint8Array; type: string; source: "direct" | "page-http" | "camoufox" };

const imageCache = new Map<string, { image: LoadedImage; expiresAt: number }>();
const imageInFlight = new Map<string, Promise<LoadedImage>>();

function privateIpv4(address: string) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function privateIp(address: string) {
  const normalized = address.toLowerCase().split("%")[0];
  if (isIP(normalized) === 4) return privateIpv4(normalized);
  if (isIP(normalized) !== 6) return true;
  if (normalized === "::" || normalized === "::1") return true;
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
  if (/^fe[89ab]/.test(normalized)) return true;
  const mapped = normalized.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  return mapped ? privateIpv4(mapped) : false;
}

async function safeRemoteUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) {
    throw new Error("Unsupported image URL");
  }
  const hostname = url.hostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new Error("Private image host");
  }
  const addresses = isIP(hostname) ? [{ address: hostname }] : await lookup(hostname, { all: true, verbatim: true });
  if (addresses.length === 0 || addresses.some(({ address }) => privateIp(address))) {
    throw new Error("Private image host");
  }
  return url;
}

async function limitedBytes(response: Response, limit: number) {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > limit) throw new Error("Remote payload too large");
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Error("Remote payload too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function fetchRemote(value: string, headers: HeadersInit) {
  let current = await safeRemoteUrl(value);
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    const response = await fetch(current, {
      cache: "no-store",
      redirect: "manual",
      headers,
      signal: AbortSignal.timeout(7_000),
    });
    if (response.status < 300 || response.status >= 400) return { response, url: current };
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location || redirect === MAX_REDIRECTS) throw new Error("Too many image redirects");
    current = await safeRemoteUrl(new URL(location, current).toString());
  }
  throw new Error("Too many image redirects");
}

function rasterType(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));
  if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(4, 12) === "ftypavif" || ascii(4, 12) === "ftypavis") return "image/avif";
  return "";
}

function imageDimensions(bytes: Uint8Array, type: string) {
  const u16le = (offset: number) => bytes[offset] | (bytes[offset + 1] << 8);
  const u24le = (offset: number) => bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
  const u32be = (offset: number) => ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
  if (type === "image/png" && bytes.length >= 24) return { width: u32be(16), height: u32be(20) };
  if (type === "image/gif" && bytes.length >= 10) return { width: u16le(6), height: u16le(8) };
  if (type === "image/webp" && bytes.length >= 30) {
    const chunk = String.fromCharCode(...bytes.slice(12, 16));
    if (chunk === "VP8X") return { width: 1 + u24le(24), height: 1 + u24le(27) };
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      return {
        width: 1 + (bytes[21] | ((bytes[22] & 0x3f) << 8)),
        height: 1 + ((bytes[22] >> 6) | (bytes[23] << 2) | ((bytes[24] & 0x0f) << 10)),
      };
    }
    for (let index = 20; index < Math.min(bytes.length - 7, 80); index += 1) {
      if (bytes[index] === 0x9d && bytes[index + 1] === 0x01 && bytes[index + 2] === 0x2a) {
        return { width: u16le(index + 3) & 0x3fff, height: u16le(index + 5) & 0x3fff };
      }
    }
  }
  if (type === "image/jpeg") {
    let offset = 2;
    while (offset + 8 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset += 1; continue; }
      const marker = bytes[offset + 1];
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        return { height: (bytes[offset + 5] << 8) | bytes[offset + 6], width: (bytes[offset + 7] << 8) | bytes[offset + 8] };
      }
      if (marker === 0xd8 || marker === 0xd9) { offset += 2; continue; }
      const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (length < 2) break;
      offset += 2 + length;
    }
  }
  return { width: 0, height: 0 };
}

function absoluteImage(value: string, pageUrl: string) {
  try {
    const normalized = value.replace(/&amp;/g, "&").trim();
    const url = new URL(normalized.startsWith("//") ? `https:${normalized}` : normalized, pageUrl);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function pageImageCandidates(html: string, pageUrl: string) {
  const patterns = [
    /<meta[^>]+(?:property|name)=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:image(?::secure_url)?["']/gi,
    /<meta[^>]+name=["']twitter:image(?::src)?["'][^>]+content=["']([^"']+)["']/gi,
    /<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']/gi,
    /<link[^>]+rel=["'][^"']*preload[^"']*["'][^>]+as=["']image["'][^>]+href=["']([^"']+)["']/gi,
    /["']image["']\s*:\s*["']([^"']+)["']/gi,
    /<img[^>]+(?:data-zoom-image|data-original|data-lazy-src|data-src|src)=["']([^"']+)["']/gi,
  ];
  const candidates: string[] = [];
  for (const pattern of patterns) {
    for (const match of html.matchAll(pattern)) {
      const resolved = match[1] ? absoluteImage(match[1], pageUrl) : "";
      if (resolved && !/(?:logo|icon|sprite|avatar|badge|payment|favicon|tracking|pixel|spinner)/i.test(new URL(resolved).pathname) && !candidates.includes(resolved)) {
        candidates.push(resolved);
      }
      if (candidates.length >= 12) return candidates;
    }
  }

  for (const script of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const root = JSON.parse(script[1]) as unknown;
      const visit = (value: unknown) => {
        if (!value || candidates.length >= 12) return;
        if (Array.isArray(value)) return value.forEach(visit);
        if (typeof value !== "object") return;
        const item = value as Record<string, unknown>;
        const types = Array.isArray(item["@type"]) ? item["@type"] : [item["@type"]];
        if (types.includes("Product")) {
          const images = Array.isArray(item.image) ? item.image : [item.image];
          for (const image of images) {
            const raw = typeof image === "string"
              ? image
              : image && typeof image === "object"
                ? String((image as Record<string, unknown>).url ?? (image as Record<string, unknown>).contentUrl ?? "")
                : "";
            const resolved = absoluteImage(raw, pageUrl);
            if (resolved && !candidates.includes(resolved)) candidates.unshift(resolved);
          }
        }
        Object.values(item).forEach(visit);
      };
      visit(root);
    } catch {
      // Retailers often mix invalid JSON-LD with usable meta tags.
    }
  }
  return candidates;
}

const imageHeaders = (referer: string) => ({
  accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9,pl;q=0.8",
  referer,
  "sec-fetch-dest": "image",
  "sec-fetch-mode": "no-cors",
  "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
});

async function loadImage(value: string, referer: string): Promise<LoadedImage> {
  const { response } = await fetchRemote(value, imageHeaders(referer));
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Remote image failed (${response.status})`);
  }
  const bytes = await limitedBytes(response, MAX_IMAGE_BYTES);
  const type = rasterType(bytes);
  if (!type) throw new Error("Remote response is not a supported raster image");
  return { bytes, type, source: "direct" };
}

async function bestCandidateImage(candidates: string[], referer: string) {
  const results = await Promise.allSettled(candidates.slice(0, 10).map((candidate) => loadImage(candidate, referer)));
  const images = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  images.sort((a, b) => {
    const aSize = imageDimensions(a.bytes, a.type);
    const bSize = imageDimensions(b.bytes, b.type);
    const aArea = aSize.width * aSize.height;
    const bArea = bSize.width * bSize.height;
    const aUsable = aSize.width >= 180 && aSize.height >= 180 ? 1 : 0;
    const bUsable = bSize.width >= 180 && bSize.height >= 180 ? 1 : 0;
    return bUsable - aUsable || bArea - aArea || b.bytes.byteLength - a.bytes.byteLength;
  });
  if (!images.length) throw new Error("No candidate image loaded");
  return images[0];
}

function usableDirectImage(image: LoadedImage) {
  const size = imageDimensions(image.bytes, image.type);
  if (size.width && size.height) return size.width >= 180 && size.height >= 180;
  return image.bytes.byteLength >= 20_000;
}

async function fallbackFromPage(pageUrl: string, failedImage: string) {
  const { response, url } = await fetchRemote(pageUrl, {
    accept: "text/html,application/xhtml+xml",
    "accept-language": "en-US,en;q=0.9,pl;q=0.8",
    "user-agent": imageHeaders(pageUrl)["user-agent"],
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Product page failed (${response.status})`);
  }
  const html = new TextDecoder().decode(await limitedBytes(response, MAX_PAGE_BYTES));
  const candidates = pageImageCandidates(html, url.toString()).filter((candidate) => candidate !== failedImage).slice(0, 8);
  if (candidates.length) {
    try {
      const image = await bestCandidateImage(candidates, url.toString());
      return { ...image, source: "page-http" as const };
    } catch {
      // Browser layer handles JS-only pages and anti-hotlink cookies next.
    }
  }
  throw new Error("Product page has no usable image");
}

async function fallbackFromBrowser(pageUrl: string, failedImage: string): Promise<LoadedImage> {
  const safePage = await safeRemoteUrl(pageUrl);
  const extracted = await extractImagesWithCamoufox(safePage.toString(), 22_000);
  if (extracted.image?.bytes.length) {
    const type = rasterType(extracted.image.bytes);
    if (type) return { bytes: extracted.image.bytes, type, source: "camoufox" };
  }
  const candidates = extracted.candidates.filter((candidate) => candidate !== failedImage).slice(0, 8);
  if (candidates.length) {
    try {
      const image = await bestCandidateImage(candidates, safePage.toString());
      return { ...image, source: "camoufox" };
    } catch {
      // Exhausted rendered DOM candidates.
    }
  }
  throw new Error("Camoufox found no usable product image");
}

async function resolveImage(src: string, page: string): Promise<LoadedImage> {
  let directFallback: LoadedImage | undefined;
  if (src) {
    try {
      directFallback = await loadImage(src, page || new URL(src).origin);
      if (!page || usableDirectImage(directFallback)) return directFallback;
    } catch (firstError) {
      if (!page) throw firstError;
    }
  }
  if (!page) throw new Error("No product page available");
  try {
    return await fallbackFromPage(page, src);
  } catch {
    try {
      return await fallbackFromBrowser(page, src);
    } catch (browserError) {
      if (directFallback) return directFallback;
      throw browserError;
    }
  }
}

async function cachedImage(key: string, src: string, page: string) {
  const cached = imageCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.image;
  if (cached) imageCache.delete(key);
  const pending = imageInFlight.get(key);
  if (pending) return pending;
  const task = resolveImage(src, page).then((image) => {
    if (image.bytes.byteLength <= MAX_MEMORY_IMAGE_BYTES) {
      imageCache.set(key, { image, expiresAt: Date.now() + MEMORY_CACHE_TTL });
      if (imageCache.size > MAX_MEMORY_ENTRIES) imageCache.delete(imageCache.keys().next().value ?? "");
    }
    return image;
  }).finally(() => imageInFlight.delete(key));
  imageInFlight.set(key, task);
  return task;
}

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const src = requestUrl.searchParams.get("src") ?? "";
  const page = requestUrl.searchParams.get("page") ?? "";
  if ((!src && !page) || src.length > 4_000 || page.length > 4_000) {
    return Response.json({ error: "Invalid image request" }, { status: 400 });
  }
  try {
    const image = await cachedImage(`${src}|${page}`, src, page);
    return new Response(image.bytes, {
      headers: {
        "content-type": image.type,
        "content-length": String(image.bytes.byteLength),
        "cache-control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=2592000",
        "x-content-type-options": "nosniff",
        "x-image-source": image.source,
      },
    });
  } catch (error) {
    console.warn("Offer image proxy failed", error instanceof Error ? error.message : error);
    return Response.json({ error: "Image unavailable" }, { status: 404 });
  }
}
