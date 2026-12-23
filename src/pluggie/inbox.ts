import type { Client } from "openapi-fetch";
import type { paths } from "./schema/notify";
import { unwrap } from "./client";

/** The channels a category can be muted on. */
export const CATEGORY_CHANNELS = ["email", "in_app", "sms", "push"] as const;
export type InboxChannel = (typeof CATEGORY_CHANNELS)[number];

type ListBody = NonNullable<
  paths["/inbox/{userId}"]["get"]["responses"][200]["content"]["application/json"]
>;
export type InboxItem = ListBody["items"][number];
export interface InboxPage {
  items: InboxItem[];
  nextCursor: string | null;
  /** All unread items, not only the ones on this page: the badge number. */
  unread: number;
}

/**
 * One user's inbox over the Notify service: list, unread badge, mark read and per-category
 * mute, with no framework or UI. Build `notify` from a client made with that user's token
 * (`createPluggie({ …, userToken }).notify`).
 */
export function createInbox(notify: Client<paths>, userId: string) {
  const path = { userId };
  return {
    /** Newest first; pass `nextCursor` back for the next page. */
    list: (
      opts: { unreadOnly?: boolean; limit?: number; cursor?: string } = {},
    ): Promise<InboxPage> =>
      unwrap(notify.GET("/inbox/{userId}", { params: { path, query: opts } })),
    /** The unread badge, without fetching the items. */
    unreadCount: async (): Promise<number> =>
      (await unwrap(notify.GET("/inbox/{userId}", { params: { path, query: { limit: 1 } } })))
        .unread,
    /** Marks the given items read and answers the unread count left. */
    markRead: async (ids: string[]): Promise<number> =>
      (await unwrap(notify.POST("/inbox/{userId}/read", { params: { path }, body: { ids } })))
        .unread,
    /** Marks everything read. */
    markAllRead: async (): Promise<number> =>
      (await unwrap(notify.POST("/inbox/{userId}/read", { params: { path }, body: {} }))).unread,
    /** Mutes a category (on every channel unless `channels` is given), or turns it back on. */
    setCategory: (
      category: string,
      enabled: boolean,
      channels: readonly InboxChannel[] = CATEGORY_CHANNELS,
    ) =>
      unwrap(
        notify.POST("/preferences/set", {
          body: { to: { userId }, category, channels: [...channels], enabled },
        }),
      ).then((r) => r.preferences),
    /** What the user has switched; a category not listed is on. */
    categories: () =>
      unwrap(notify.POST("/preferences/get", { body: { to: { userId } } })).then(
        (r) => r.preferences,
      ),
  };
}
export type Inbox = ReturnType<typeof createInbox>;
