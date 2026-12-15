/** Active-event resolution: last successful fetch -> bundled fallback. */
import { db } from "../db";
import { FALLBACK_EVENT } from "../data/fallbackEvent";
import { fetchActiveEvents } from "./api";

export interface ActiveEvent {
  id: string;
  name: string;
  startsAt: string;
  isSynthetic: boolean;
}

export async function getActiveEvent(): Promise<ActiveEvent> {
  // Refresh in the background when possible; never blocks draft creation.
  const res = await fetchActiveEvents();
  if (!res.networkError && res.status === 200 && res.body) {
    const events = (res.body.events ?? []) as Array<Record<string, unknown>>;
    if (events.length > 0 && typeof events[0].id === "string") {
      const e = events[0];
      const cached: ActiveEvent = {
        id: e.id as string,
        name: (e.name as string) ?? "Event",
        startsAt: (e.starts_at as string) ?? new Date().toISOString(),
        isSynthetic: true, // all seed/demo events are synthetic until phase 5
      };
      await db.meta.put({ key: "activeEvent", value: cached });
      return cached;
    }
  }
  const stored = await db.meta.get("activeEvent");
  if (stored?.value) return stored.value as ActiveEvent;
  return FALLBACK_EVENT;
}
