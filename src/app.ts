import {
  configFromEnv,
  createPluggie,
  PluggieConfigError,
  PluggieError,
  PluggieSignatureError,
  readSignedJson,
  unwrap,
} from "./pluggie";

/**
 * The example app: one `fetch(request, env)` handler that runs on Workers, Node, Bun and Deno.
 * Replace the routes with your own; keep Pluggie calls on the server.
 */

export interface AppOptions {
  /** How the app reaches Pluggie; the Worker entry passes a cached fetch. */
  fetch?: (request: Request) => Promise<Response>;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function route(
  request: Request,
  env: Record<string, unknown>,
  options: AppOptions,
): Promise<Response> {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);

  if (request.method === "GET" && parts.length === 0) {
    return json({
      app: "pluggie starter",
      routes: ["GET /entries/:collection", "GET /inbox/:userId", "POST /hooks/pluggie"],
    });
  }

  if (
    request.method === "POST" &&
    parts[0] === "hooks" &&
    parts[1] === "pluggie" &&
    parts.length === 2
  ) {
    const secret = env.PLUGGIE_WEBHOOK_SECRET;
    if (typeof secret !== "string" || secret === "") {
      return json({ error: "PLUGGIE_WEBHOOK_SECRET is not set", code: "E_UNCONFIGURED" }, 503);
    }
    const event = await readSignedJson(request, [secret]);
    return json({ received: event });
  }

  const pluggie = createPluggie({ ...configFromEnv(env), fetch: options.fetch });

  if (request.method === "GET" && parts[0] === "entries" && parts.length === 2) {
    const limit = Number(url.searchParams.get("limit") ?? "10");
    const page = await unwrap(
      pluggie.content.GET("/{collection}", {
        params: { path: { collection: parts[1] }, query: { limit } },
      }),
    );
    return json(page);
  }

  if (request.method === "GET" && parts[0] === "inbox" && parts.length === 2) {
    const inbox = await unwrap(
      pluggie.notify.GET("/inbox/{userId}", { params: { path: { userId: parts[1] } } }),
    );
    return json(inbox);
  }

  return json(
    { error: `no route for ${request.method} ${url.pathname}`, code: "E_NOT_FOUND" },
    404,
  );
}

/** The app. Errors become `{ error, code }` answers, the same shape Pluggie uses. */
export function createApp(options: AppOptions = {}) {
  return {
    async fetch(request: Request, env: Record<string, unknown>): Promise<Response> {
      try {
        return await route(request, env, options);
      } catch (e) {
        if (e instanceof PluggieError)
          return json({ error: e.message, code: e.code, requestId: e.requestId }, e.status);
        if (e instanceof PluggieSignatureError)
          return json({ error: e.message, code: "E_AUTH" }, 401);
        if (e instanceof PluggieConfigError)
          return json({ error: e.message, code: "E_UNCONFIGURED" }, 503);
        throw e;
      }
    },
  };
}

export default createApp();
