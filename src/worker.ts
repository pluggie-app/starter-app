import { createApp } from "./app";
import { cachedFetch, defaultCache } from "./pluggie/cloudflare";

interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

/** Cloudflare Workers entry (wrangler.toml `main`): the app with public reads cached at the edge. */
export default {
  fetch(request: Request, env: Record<string, unknown>, ctx: Context): Promise<Response> {
    const app = createApp({
      fetch: cachedFetch(defaultCache(), undefined, (p) => ctx.waitUntil(p)),
    });
    return app.fetch(request, env);
  },
};
