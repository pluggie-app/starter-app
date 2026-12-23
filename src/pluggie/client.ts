import createClient, { type Client, type Middleware } from "openapi-fetch";
import type { paths as ContentPaths } from "./schema/content";
import { serviceClients, type ServiceClients } from "./services";

/** How the kit reaches Pluggie. Read it with `configFromEnv`, or build it yourself. */
export interface PluggieConfig {
  /** Your Pluggie host, e.g. `https://pluggi.cipherox.com`. */
  baseUrl: string;
  /** An environment token (`plg_…`). Server-side only: never ship it to a browser. */
  token: string;
  /** An end user's token, sent as `X-User-Token`; the gateway verifies it. */
  userToken?: string;
  /** Defaults to the runtime's `fetch`; pass one to cache, trace or test. */
  fetch?: (request: Request) => Promise<Response>;
}

/** The kit's error for a missing or malformed setting, raised before any request. */
export class PluggieConfigError extends Error {
  override name = "PluggieConfigError";
}

/** A refused call: branch on `code` (the platform's append-only `E_*` vocabulary). */
export class PluggieError extends Error {
  override name = "PluggieError";
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId: string | null,
  ) {
    super(message);
  }
}

/** A typed client per surface: `content` (your collections) and one per Pluggie service. */
export type Pluggie = { content: Client<ContentPaths> } & ServiceClients;

function baseUrlOf(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PluggieConfigError(`PLUGGIE_API_URL is not a URL: "${raw}"`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new PluggieConfigError(`PLUGGIE_API_URL must be http(s), got "${url.protocol}"`);
  }
  return url.origin;
}

/** The config from an env object: a Worker's `env`, `process.env`, `Deno.env.toObject()`. */
export function configFromEnv(env: Record<string, unknown>): PluggieConfig {
  const baseUrl = env.PLUGGIE_API_URL;
  const token = env.PLUGGIE_TOKEN;
  if (typeof baseUrl !== "string" || baseUrl === "") {
    throw new PluggieConfigError(
      "PLUGGIE_API_URL is not set: your Pluggie host, e.g. https://pluggi.cipherox.com",
    );
  }
  if (typeof token !== "string" || token === "") {
    throw new PluggieConfigError(
      "PLUGGIE_TOKEN is not set: the environment token from apps.create (services) or a delivery token from Settings → Tokens (collections)",
    );
  }
  return { baseUrl, token };
}

/** Every Pluggie surface behind one token. Cheap to call per request. */
export function createPluggie(config: PluggieConfig): Pluggie {
  const base = baseUrlOf(config.baseUrl);
  if (config.token === "") throw new PluggieConfigError("token is empty");
  const auth: Middleware = {
    onRequest({ request }) {
      request.headers.set("authorization", `Bearer ${config.token}`);
      if (config.userToken) request.headers.set("x-user-token", config.userToken);
      return request;
    },
  };
  const make = <P extends object>(prefix: string): Client<P> => {
    const client = createClient<P>({ baseUrl: base + prefix, fetch: config.fetch });
    client.use(auth);
    return client;
  };
  return { content: make<ContentPaths>("/api/v1"), ...serviceClients(make) };
}

const errorBody = (v: unknown): { error?: unknown; code?: unknown } =>
  typeof v === "object" && v !== null ? v : {};

/** A call's data, or a `PluggieError` with the platform's code and message. */
export async function unwrap<T, E>(
  call: Promise<{ data?: T; error?: E; response: Response }>,
): Promise<T> {
  const { data, error, response } = await call;
  const requestId = response.headers.get("x-request-id");
  if (!response.ok || error !== undefined) {
    const body = errorBody(error);
    const code = typeof body.code === "string" ? body.code : `HTTP_${response.status}`;
    const message =
      typeof body.error === "string" ? body.error : response.statusText || "request failed";
    throw new PluggieError(response.status, code, message, requestId);
  }
  if (data === undefined) {
    throw new PluggieError(
      response.status,
      "E_NO_BODY",
      "the call answered without a body",
      requestId,
    );
  }
  return data;
}
