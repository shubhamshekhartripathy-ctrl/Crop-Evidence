import { useEffect, useState } from "react";
import { onSyncState, clearNotice, type SyncState } from "../lib/sync";
import { db } from "../db";
import { useI18n } from "../lib/i18n";

/**
 * Sync status pill — also the screen-reader live region (WCAG 4.1.2):
 * aria-live="polite" + role="status" announce Queued / Syncing / Synced /
 * Action needed whenever the outbox state changes.
 *
 * Empty + online is not "Synced" — nothing has been submitted yet. That
 * case is a neutral ready state. Queued / syncing / error / synced (once
 * a local report exists) keep their previous labels and test id.
 */
export default function StatusPill() {
  const { t } = useI18n();
  const [state, setState] = useState<SyncState>({ phase: "idle", pending: 0 });
  const [online, setOnline] = useState(
    () => typeof navigator === "undefined" || navigator.onLine,
  );
  const [localReports, setLocalReports] = useState(0);

  useEffect(() => {
    let cancelled = false;

    async function refreshCounts() {
      const [pending, reports] = await Promise.all([
        db.outbox.where("done").equals(0).count(),
        db.drafts.count(),
      ]);
      if (cancelled) return;
      setLocalReports(reports);
      setState((s) => ({ ...s, pending }));
    }

    void refreshCounts();
    const offSync = onSyncState((next) => {
      setState(next);
      void refreshCounts();
    });

    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    const onFocus = () => void refreshCounts();
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);

    // Draft save/wipe does not emit sync state. Recount after the write.
    const onWrite = () => {
      queueMicrotask(() => void refreshCounts());
    };
    db.drafts.hook("creating", onWrite);
    db.drafts.hook("updating", onWrite);
    db.drafts.hook("deleting", onWrite);

    return () => {
      cancelled = true;
      offSync();
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      db.drafts.hook("creating").unsubscribe(onWrite);
      db.drafts.hook("updating").unsubscribe(onWrite);
      db.drafts.hook("deleting").unsubscribe(onWrite);
    };
  }, []);

  const needsAttention = state.phase === "error" || state.notice !== undefined;
  // "Ready" covers both connectivity states (Tier 1): online with an empty
  // queue means the phone can keep working if signal drops; offline with an
  // empty queue means it can capture right now. Either way nothing is waiting.
  const ready =
    !needsAttention &&
    state.phase !== "running" &&
    state.pending === 0 &&
    localReports === 0;
  const label = needsAttention
    ? t("sync.action_needed")
    : state.phase === "running"
      ? t("sync.syncing")
      : state.pending > 0
        ? t("sync.queued")
        : ready
          ? online
            ? `${t("sync.online")} · ${t("sync.ready")}`
            : t("list.offline_empty")
          : t("sync.synced");
  const color = needsAttention
    ? "bg-rose-600"
    : ready
      ? "bg-slate-600"
      : state.pending === 0
        ? "bg-green-600"
        : "bg-amber-500";

  return (
    <div>
      <div
        role="status"
        aria-live="polite"
        className={`${color} inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-semibold text-white`}
        data-testid="sync-status"
      >
        <span aria-hidden>{state.phase === "running" ? "⟳" : ready ? "○" : "●"}</span>
        <span>
          {label}
          {state.pending > 0 ? ` (${state.pending})` : ""}
        </span>
      </div>
      {state.notice?.code === "report_deleted" && (
        <p
          role="alert"
          className="mt-2 rounded-md bg-rose-100 px-3 py-2 text-sm font-medium text-rose-900"
          data-testid="notice-report-deleted"
        >
          {t("sync.deleted")}
          <button
            type="button"
            onClick={clearNotice}
            className="ml-2 min-h-11 font-semibold underline"
          >
            {t("common.ok")}
          </button>
        </p>
      )}
    </div>
  );
}
