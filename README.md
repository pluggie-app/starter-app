# {{name}}

A Pluggie app, started from the Pluggie starter kit. The kit uses only Web standards
(`fetch`, Web Crypto), so the same code runs on Cloudflare Workers, Node, Bun and Deno.

Pluggie is the backend: auth, your collections, media, notify, ledger and the other services
are reached through one gateway with one environment token. This project has no server,
database or auth of its own.

## Start

1. Put a token (`plg_…`) in `.env` as `PLUGGIE_TOKEN`: the environment token `apps_create` returned
   for the services, or a delivery token (project Settings → Tokens) for your collections.
   `pluggie init` already filled in `PLUGGIE_API_URL`; for a downloaded kit, copy `.env.example`
   to `.env` first.
2. `npm install`
3. Run it:
   - Node: `npm run dev`, then open http://localhost:8787
   - Cloudflare Workers: `npm run dev:worker` (wrangler reads `.env`, or `.dev.vars` if you
     keep one); deploy with `wrangler secret put PLUGGIE_TOKEN`, then `npm run deploy`
   - Bun: `bun --env-file=.env src/node.ts`
   - Deno: `deno run --env-file=.env --allow-net --allow-env src/node.ts`

## What is here

| Path | What |
|---|---|
| `src/pluggie/` | The kit: a typed client for every surface, webhook verification, the Cloudflare adapter |
| `src/pluggie/schema/` | Types generated from Pluggie's OpenAPI documents; don't edit, get a newer kit |
| `src/app.ts` | The example app: one `fetch(request, env)` handler |
| `src/worker.ts` | Workers entry, with public reads cached at the edge (`cloudflare.ts`) |
| `src/node.ts` | Node and Bun entry |

## Using the client

```ts
import { configFromEnv, createPluggie, unwrap } from "./pluggie";

const pluggie = createPluggie(configFromEnv(env));

// Your collections (the delivery API)
const posts = await unwrap(
  pluggie.content.GET("/{collection}", { params: { path: { collection: "posts" }, query: { limit: 10 } } }),
);

// Any Pluggie service: pluggie.<service>.<METHOD>(path, …), every path and body typed
const inbox = await unwrap(pluggie.notify.GET("/inbox/{userId}", { params: { path: { userId: "u1" } } }));
```

`unwrap` returns the data or throws `PluggieError` with the platform's `code` (`E_*`), message
and request id. For calls made on behalf of a signed-in user, pass `userToken` to `createPluggie`.

Keep the token on the server. A browser talks to this app, never to Pluggie with an
environment token.

## Working with an AI agent

Connect your agent to the environment's MCP (`/api/mcp`, with the same token) and have it start
with `get_project_info`. To pick up where earlier work stopped, it reads `get_project_brief`,
also served as the MCP resource `pluggie://project/brief`: the environment as it stands now
(services, collections and their fields, events, plugins, endpoints, auth) and its recent changes.

## Signed calls from Pluggie

Webhooks, before-write hooks and job handler calls carry `X-Pluggie-Signature`. Verify the raw
body before trusting it:

```ts
const event = await readSignedJson(request, [env.PLUGGIE_WEBHOOK_SECRET]);
```

## Updating

The kit is yours once copied. To take a newer one, run `pluggie init` into a new folder and
compare; `src/pluggie/schema/` can be replaced as a whole.

Docs: {{PLUGGIE_API_URL}}/docs/starter-kit
