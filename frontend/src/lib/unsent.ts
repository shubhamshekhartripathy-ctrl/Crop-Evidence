/** Reports still only on this phone. Distinct ids, not a sum of outbox rows. */
import { db } from "../db";

export async function countUnsentReports(): Promise<number> {
  const ids = new Set<string>();
  const drafts = await db.drafts.toArray();
  for (const draft of drafts) {
    if (!draft.receipt && draft.state !== "gone") ids.add(draft.id);
  }
  const pending = await db.outbox.where("done").equals(0).toArray();
  for (const op of pending) {
    // A docket recorded after the receipt is not an unsent report.
    if (op.type === "intimation") continue;
    ids.add(op.reportId);
  }
  return ids.size;
}

export function watchUnsent(onChange: (count: number) => void): () => void {
  let stopped = false;
  const refresh = () => {
    void countUnsentReports().then((n) => {
      if (!stopped) onChange(n);
    });
  };
  refresh();
  const timer = setInterval(refresh, 1000);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
