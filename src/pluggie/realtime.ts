// Browser helper over the `centrifuge` client for Pluggie Realtime (spec 85). It is not part of
// ./index, which is server-side: import it where the sockets are, from "./pluggie/realtime".
import { Centrifuge, type Options } from "centrifuge";
import { z } from "zod";

/** The engine disconnect code (DISCONNECT_REBUILD) sent when a namespace preset changed. */
export const PRESET_REBUILD_CODE = 4009;
/** Disconnect codes after which the connect token is refetched: bad token, expired, preset drift. */
export const TOKEN_REFRESH_CODES: readonly number[] = [4401, 3005, PRESET_REBUILD_CODE];
/** The connection limit was hit: wait before connecting again. */
export const CONNECTION_LIMIT_CODE = 4429;
const TERMINAL_CODES = { from: 4500, to: 4999 };
const LIMIT_BACKOFF_MS = 5_000;
const LIMIT_BACKOFF_MAX_MS = 60_000;
/** The proxy error code (CODE_PRESET_DRIFT) answering a subscribe whose channel prefix is stale. */
export const PRESET_DRIFT_ERROR = 409;

const ADDRESS = /^_?[a-z][a-z0-9_-]{0,31}:[A-Za-z0-9_.=@-]{1,160}$/;
const DEFAULT_REFRESH_MARGIN_MS = 60_000;

export class RealtimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RealtimeError";
  }
}

const prefixesSchema = z.object({
  default: z.string().min(1),
  namespaces: z.record(z.string(), z.string().min(1)),
});

/** The answer of `realtime.tokens.connect`; the app's backend returns it as is. */
export const connectGrantSchema = z.object({
  token: z.string().min(1),
  url: z.string().min(1),
  expiresAt: z.iso.datetime({ offset: true }),
  user: z.string().min(1),
  personalChannel: z.string().nullable(),
  prefixes: prefixesSchema,
});
export type ConnectGrant = z.infer<typeof connectGrantSchema>;

/** The answer of `realtime.tokens.subscribe`. */
export const subscribeGrantSchema = z.object({
  token: z.string().min(1),
  channel: z.string().min(1),
  engineChannel: z.string().min(1),
  expiresAt: z.iso.datetime({ offset: true }),
});
export type SubscribeGrant = z.infer<typeof subscribeGrantSchema>;

export type Prefixes = z.infer<typeof prefixesSchema>;

/** The engine channel for an address, from the connect token's prefix map. */
export function engineChannel(address: string, prefixes: Prefixes): string {
  if (!ADDRESS.test(address)) throw new RealtimeError(`not a channel address: ${address}`);
  const at = address.indexOf(":");
  const namespace = address.slice(0, at);
  const name = address.slice(at + 1);
  const prefix = prefixes.namespaces[namespace] ?? prefixes.default;
  const base = prefix.endsWith("/") ? prefix : `${prefix}/`;
  return base.endsWith(`/${namespace}/`) ? `${base}${name}` : `${base}${namespace}/${name}`;
}

const ENGINE_CHANNEL = /^[a-z0-9]+:[^/]+\/(_?[a-z][a-z0-9_-]*)\/(.+)$/;

/** The address behind an engine channel, or the text itself when it is not one of ours. */
export function addressOf(engine: string): string {
  const match = ENGINE_CHANNEL.exec(engine);
  return match?.[1] !== undefined && match[2] !== undefined ? `${match[1]}:${match[2]}` : engine;
}

export interface Publication<T> {
  /** The channel address, `namespace:name`. */
  channel: string;
  data: T;
  /** The position in the channel's history, when the namespace keeps one. */
  offset: number | undefined;
}

export interface PresenceClient {
  clientId: string;
  userId: string;
}

export interface PresenceStats {
  numClients: number;
  numUsers: number;
}

export interface HistoryPage<T> {
  publications: Publication<T>[];
  offset: number;
  epoch: string;
}

export interface HistoryOptions {
  limit?: number;
  reverse?: boolean;
  since?: { offset: number; epoch: string };
}

export interface SubscribedEvent {
  recovered: boolean;
  /** The client tried to recover and the history no longer reached back: re-read from the app. */
  gap: boolean;
}

export interface SubscribeOptions<T> {
  /** Parses what the channel carries; a publication that fails it is reported and dropped. */
  schema: z.ZodType<T>;
  /** Fetches `realtime.tokens.subscribe` from the app's backend, for channels that need one. */
  getSubToken?: () => Promise<unknown>;
  onPublication: (publication: Publication<T>) => void;
  onJoin?: (client: PresenceClient) => void;
  onLeave?: (client: PresenceClient) => void;
  onSubscribed?: (event: SubscribedEvent) => void;
  onError?: (error: RealtimeError) => void;
}

export interface RealtimeSubscription<T> {
  readonly channel: string;
  presence(): Promise<PresenceClient[]>;
  presenceStats(): Promise<PresenceStats>;
  history(options?: HistoryOptions): Promise<HistoryPage<T>>;
  unsubscribe(): void;
}

export type ConnectionState = "connecting" | "connected" | "disconnected";

export interface ConnectRealtimeOptions {
  /** Asks the app's own backend for `realtime.tokens.connect`; called again whenever a token is due. */
  fetchToken: () => Promise<unknown>;
  /**
   * Disconnect codes after which the connect token is refetched (channels are renamed when the
   * new token's prefixes differ). Defaults to [4401, 3005, 4009]. Codes 4000-4499 reconnect on
   * their own; 4500-4999 are terminal, unless listed here.
   */
  driftCodes?: readonly number[];
  /** A cached token is reused until this long before it expires. */
  refreshMarginMs?: number;
  onState?: (state: ConnectionState) => void;
  onError?: (error: RealtimeError) => void;
  /** First wait after the connection limit (4429), doubled on each repeat. Default 5000. */
  limitBackoffMs?: number;
  /** Engine client tuning (reconnect delays, timeouts); tokens and data are managed here. */
  engine?: Partial<Omit<Options, "token" | "getToken" | "data" | "getData">>;
  now?: () => number;
}

export interface RealtimeClient {
  /** The end user this connection belongs to, as Realtime knows them. */
  readonly user: string;
  readonly state: ConnectionState;
  subscribe<T>(address: string, options: SubscribeOptions<T>): RealtimeSubscription<T>;
  /** Subscribes to the user's own channel. The engine name is used as the token gives it. */
  personal<T>(options: SubscribeOptions<T>): RealtimeSubscription<T>;
  /** Messages for channels the server subscribed this connection to, such as `_u:<user>`. */
  onServerPublication(handler: (publication: Publication<unknown>) => void): () => void;
  close(): void;
}

const publicationContext = z.object({
  channel: z.string().optional(),
  data: z.unknown(),
  offset: z.number().optional(),
});
const infoContext = z.object({ info: z.object({ client: z.string(), user: z.string() }) });
const subscribedContext = z.object({
  recovered: z.boolean().optional(),
  wasRecovering: z.boolean().optional(),
});
const errorContext = z.object({
  error: z.object({ code: z.number().optional(), message: z.string().optional() }).optional(),
});
const codeContext = z.object({ code: z.number() });
const presenceResult = z.object({
  clients: z.record(z.string(), z.object({ client: z.string(), user: z.string() })),
});
const statsResult = z.object({ numClients: z.number(), numUsers: z.number() });
const historyResult = z.object({
  publications: z.array(publicationContext),
  offset: z.number(),
  epoch: z.string(),
});

/** Keeps one connect token fresh: one fetch at a time, reused until it is nearly expired. */
function tokenSource(
  fetchToken: () => Promise<unknown>,
  margin: number,
  now: () => number,
): { get(): Promise<ConnectGrant>; current(): ConnectGrant | null; invalidate(): void } {
  let grant: ConnectGrant | null = null;
  let inflight: Promise<ConnectGrant> | null = null;
  const load = async (): Promise<ConnectGrant> => {
    const parsed = connectGrantSchema.safeParse(await fetchToken());
    if (!parsed.success) {
      throw new RealtimeError(`the connect token answer is not valid: ${parsed.error.message}`);
    }
    grant = parsed.data;
    return parsed.data;
  };
  return {
    get() {
      if (grant !== null && Date.parse(grant.expiresAt) - now() > margin) {
        return Promise.resolve(grant);
      }
      inflight ??= load().finally(() => {
        inflight = null;
      });
      return inflight;
    },
    current: () => grant,
    invalidate() {
      grant = null;
    },
  };
}

type EngineSubscription = ReturnType<Centrifuge["newSubscription"]>;

interface Entry {
  address: string;
  engineFor: (grant: ConnectGrant) => string;
  engine: string;
  /** Whether a drift refresh was already tried since the last good subscribe. */
  retried: boolean;
  sub: EngineSubscription;
  attach: () => EngineSubscription;
}

/** Connects with a token the app's backend minted. Rejects when the first token is not valid. */
export async function connectRealtime(options: ConnectRealtimeOptions): Promise<RealtimeClient> {
  const now = options.now ?? Date.now;
  const drift = options.driftCodes ?? TOKEN_REFRESH_CODES;
  const source = tokenSource(
    options.fetchToken,
    options.refreshMarginMs ?? DEFAULT_REFRESH_MARGIN_MS,
    now,
  );
  const report = (error: RealtimeError): void => options.onError?.(error);
  const first = await source.get();

  // The token travels in the connect data, never as the engine's own JWT (spec 85 §6.1); the
  // data is asked for on every connect, so a reconnect always carries a token that is still good.
  const client = new Centrifuge(first.url, {
    ...options.engine,
    getData: async () => ({ token: (await source.get()).token }),
  });
  let state: ConnectionState = "connecting";
  const entries = new Map<string, Entry>();
  const serverHandlers = new Set<(publication: Publication<unknown>) => void>();
  const setState = (next: ConnectionState): void => {
    state = next;
    options.onState?.(next);
  };

  const remap = (entry: Entry, grant: ConnectGrant): void => {
    entry.sub.unsubscribe();
    client.removeSubscription(entry.sub);
    entry.engine = entry.engineFor(grant);
    entry.sub = entry.attach();
  };
  let limitHits = 0;
  let limitTimer: ReturnType<typeof setTimeout> | undefined;
  const backOff = (): void => {
    if (limitTimer !== undefined) return;
    const wait = Math.min(
      (options.limitBackoffMs ?? LIMIT_BACKOFF_MS) * 2 ** limitHits,
      LIMIT_BACKOFF_MAX_MS,
    );
    limitHits += 1;
    client.disconnect();
    limitTimer = setTimeout(() => {
      limitTimer = undefined;
      client.connect();
    }, wait);
    report(new RealtimeError(`the connection limit was reached; retrying in ${wait} ms`));
  };
  const codeOf = (ctx: unknown): number | undefined => {
    const code = codeContext.safeParse(ctx);
    return code.success ? code.data.code : undefined;
  };
  client.on("connecting", (ctx) => {
    const code = codeOf(ctx);
    if (code !== undefined && drift.includes(code)) source.invalidate();
    setState("connecting");
    if (code === CONNECTION_LIMIT_CODE) backOff();
  });
  client.on("disconnected", (ctx) => {
    const code = codeOf(ctx);
    setState("disconnected");
    if (code === undefined) return;
    if (drift.includes(code)) {
      // The engine client does not retry a terminal code: reconnect with a new token.
      source.invalidate();
      client.connect();
    } else if (code >= TERMINAL_CODES.from && code <= TERMINAL_CODES.to) {
      report(new RealtimeError(`the connection was refused for good (code ${code})`));
    }
  });
  client.on("connected", () => {
    setState("connected");
    limitHits = 0;
    const grant = source.current();
    if (grant === null) return;
    for (const entry of entries.values()) {
      if (entry.engineFor(grant) !== entry.engine) remap(entry, grant);
    }
  });
  client.on("error", (ctx) => {
    const parsed = errorContext.safeParse(ctx);
    report(new RealtimeError(parsed.data?.error?.message ?? "the connection failed"));
  });
  client.on("publication", (ctx) => {
    const parsed = publicationContext.safeParse(ctx);
    if (!parsed.success)
      return report(new RealtimeError("a server-side publication was malformed"));
    const publication: Publication<unknown> = {
      channel: addressOf(parsed.data.channel ?? ""),
      data: parsed.data.data,
      offset: parsed.data.offset,
    };
    for (const handler of serverHandlers) handler(publication);
  });

  function open<T>(
    address: string,
    key: string,
    engineFor: (grant: ConnectGrant) => string,
    opts: SubscribeOptions<T>,
  ): RealtimeSubscription<T> {
    if (entries.has(key)) throw new RealtimeError(`already subscribed to ${address}`);
    const fail = (message: string): void => {
      const error = new RealtimeError(`${address}: ${message}`);
      (opts.onError ?? report)(error);
    };
    const read = (raw: unknown): Publication<T> | null => {
      const ctx = publicationContext.safeParse(raw);
      const data = ctx.success ? opts.schema.safeParse(ctx.data.data) : null;
      if (!ctx.success || !data?.success) {
        fail("a publication did not match its schema");
        return null;
      }
      return { channel: address, data: data.data, offset: ctx.data.offset };
    };
    const entry: Entry = {
      address,
      engineFor,
      engine: engineFor(source.current() ?? first),
      retried: false,
      sub: undefined as never,
      attach: () => {
        const sub = client.newSubscription(
          entry.engine,
          opts.getSubToken === undefined
            ? {}
            : {
                getData: async () => {
                  const grant = subscribeGrantSchema.parse(await opts.getSubToken?.());
                  if (grant.channel !== address || grant.engineChannel !== entry.engine) {
                    throw new RealtimeError(`the subscribe token is not for ${address}`);
                  }
                  return { token: grant.token };
                },
              },
        );
        sub.on("publication", (ctx) => {
          const publication = read(ctx);
          if (publication !== null) opts.onPublication(publication);
        });
        const member = (handler: ((c: PresenceClient) => void) | undefined) => (ctx: unknown) => {
          const info = infoContext.safeParse(ctx);
          if (info.success) {
            handler?.({ clientId: info.data.info.client, userId: info.data.info.user });
          }
        };
        sub.on("join", member(opts.onJoin));
        sub.on("leave", member(opts.onLeave));
        sub.on("subscribed", (ctx) => {
          const parsed = subscribedContext.safeParse(ctx);
          entry.retried = false;
          const recovered = parsed.data?.recovered ?? false;
          opts.onSubscribed?.({
            recovered,
            gap: (parsed.data?.wasRecovering ?? false) && !recovered,
          });
        });
        sub.on("error", (ctx) => {
          const error = errorContext.safeParse(ctx).data?.error;
          if (error?.code === PRESET_DRIFT_ERROR && !entry.retried) {
            entry.retried = true;
            source.invalidate();
            source.get().then(
              (grant) => {
                if (entries.get(key) === entry) remap(entry, grant);
              },
              (cause: unknown) =>
                fail(cause instanceof Error ? cause.message : "token refresh failed"),
            );
            return;
          }
          fail(error?.message ?? "the subscription failed");
        });
        sub.subscribe();
        return sub;
      },
    };
    entry.sub = entry.attach();
    entries.set(key, entry);
    return {
      channel: address,
      async presence() {
        const result = presenceResult.parse(await entry.sub.presence());
        return Object.values(result.clients).map((c) => ({ clientId: c.client, userId: c.user }));
      },
      async presenceStats() {
        return statsResult.parse(await entry.sub.presenceStats());
      },
      async history(historyOptions = {}) {
        const result = historyResult.parse(await entry.sub.history(historyOptions));
        const publications = result.publications.flatMap((raw) => {
          const publication = read(raw);
          return publication === null ? [] : [publication];
        });
        return { publications, offset: result.offset, epoch: result.epoch };
      },
      unsubscribe() {
        entry.sub.unsubscribe();
        client.removeSubscription(entry.sub);
        entries.delete(key);
      },
    };
  }

  client.connect();

  return {
    user: first.user,
    get state() {
      return state;
    },
    subscribe<T>(address: string, opts: SubscribeOptions<T>) {
      return open(address, address, (g) => engineChannel(address, g.prefixes), opts);
    },
    personal<T>(opts: SubscribeOptions<T>) {
      const own = (g: ConnectGrant): string => {
        if (g.personalChannel === null)
          throw new RealtimeError("this user has no personal channel");
        return g.personalChannel;
      };
      return open(addressOf(own(source.current() ?? first)), "_personal", own, opts);
    },
    onServerPublication(handler) {
      serverHandlers.add(handler);
      return () => void serverHandlers.delete(handler);
    },
    close() {
      if (limitTimer !== undefined) clearTimeout(limitTimer);
      limitTimer = undefined;
      for (const entry of entries.values()) entry.sub.unsubscribe();
      entries.clear();
      client.disconnect();
    },
  };
}
