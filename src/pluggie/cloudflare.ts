/**
 * Optional Cloudflare adapter: only import it from a Worker entry. The rest of the kit runs
 * on any runtime with `fetch`.
 */

type Fetch = (request: Request) => Promise<Response>;

function isCache(v: unknown): v is Cache {
  return typeof v === "object" && v !== null && "match" in v && "put" in v;
}

/** The Worker's shared cache (`caches.default`); throws off Cloudflare. */
export function defaultCache(): Cache {
  const storage: unknown = Reflect.get(globalThis, "caches");
  const cache: unknown =
    typeof storage === "object" && storage !== null ? Reflect.get(storage, "default") : undefined;
  if (!isCache(cache))
    throw new Error("caches.default is missing: defaultCache() runs only on Cloudflare Workers");
  return cache;
}

/** True when the response allows a shared cache to keep it. */
function shareable(response: Response): boolean {
  const cc = response.headers.get("cache-control") ?? "";
  if (!response.ok || /\b(private|no-store)\b/.test(cc)) return false;
  return /\bs-maxage=[1-9]/.test(cc) || /\bmax-age=[1-9]/.test(cc);
}

/**
 * A fetch that serves public GETs from the Cache API for as long as Pluggie's
 * `cache-control` allows. Requests carrying an end user's token are never cached.
 * Pass `ctx.waitUntil` so the write outlives the response.
 */
export function cachedFetch(
  cache: Cache,
  inner: Fetch = (r) => fetch(r),
  waitUntil: (p: Promise<unknown>) => void = () => {},
): Fetch {
  return async (request) => {
    if (request.method !== "GET" || request.headers.has("x-user-token")) return inner(request);
    const key = new Request(request.url);
    const hit = await cache.match(key);
    if (hit) return hit;
    const response = await inner(request);
    if (shareable(response)) waitUntil(cache.put(key, response.clone()));
    return response;
  };
}
