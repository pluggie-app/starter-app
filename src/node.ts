import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { buffer } from "node:stream/consumers";
import app from "./app";

/** Node and Bun entry: `npm run dev`. Bridges node:http to the app's fetch handler. */
const port = Number(process.env.PORT ?? "8787");

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      for (const v of [value ?? []].flat()) headers.append(name, v);
    }
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const request = new Request(
      new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`),
      {
        method: req.method,
        headers,
        body: hasBody ? await buffer(req) : undefined,
      },
    );
    const response = await app.fetch(request, process.env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    console.error(e);
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "internal error", code: "E_INTERNAL" }));
  }
}

createServer((req, res) => {
  void handle(req, res);
}).listen(port, () => console.log(`pluggie starter on http://localhost:${port}`));
