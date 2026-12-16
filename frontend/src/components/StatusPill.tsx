import { useEffect, useState } from "react";
import { onSyncState, clearNotice, type SyncState } from "../lib/sync";
import { db } from "../db";
import { useI18n } from "../lib/i18n";

/**
 * Sync status pill — also the screen-reader live region (WCAG 4.1.2):
 * aria-live="polite" + role="status" announce Queued / Syncing / Synced /
 * Action needed whenever the outbox state changes.
 */
export default function StatusPill() {
  const { t } = useI18n();
  const [state, setState] = useState<SyncState>({ phase: "idle", pending: 0 });

  useEffect(() => {
    void dbCount();
    return onSyncState(setState);
  }, []);

  async function dbCount() {
    // pull current state once on mount
    const pending = await db.outbox.where("done").equals(0).count();
    setState((s) => ({ ...s, pending }));
  }

  const needsAttention = state.phase === "error" || state.notice !== undefined;
  const label = needsAttention
    ? t("sync.action_needed")
    : state.phase === "running"
      ? t("sync.syncing")
      : state.pending === 0
        ? t("sync.synced")
        : t("sync.queued");
  const color = needsAttention
    ? "bg-rose-600"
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
        <span aria-hidden>{state.phase === "running" ? "⟳" : "●"}</span>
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
