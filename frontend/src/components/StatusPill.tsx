import { useEffect, useState } from "react";
import { onSyncState, clearNotice, type SyncState } from "../lib/sync";
import { useI18n } from "../lib/i18n";

export default function StatusPill() {
  const { t } = useI18n();
  const [state, setState] = useState<SyncState>({ phase: "idle", pending: 0 });

  useEffect(() => {
    void dbCount();
    return onSyncState(setState);
  }, []);

  async function dbCount() {
    // pull current state once on mount
    const { db } = await import("../db");
    const pending = await db.outbox.where("done").equals(0).count();
    setState((s) => ({ ...s, pending }));
  }

  const label =
    state.pending === 0
      ? t("sync.synced")
      : state.phase === "running"
        ? t("sync.running")
        : t("sync.pending");
  const color =
    state.pending === 0
      ? "bg-green-600"
      : state.phase === "error"
        ? "bg-rose-600"
        : "bg-amber-500";

  return (
    <div>
      <div className={`${color} inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-semibold text-white`}>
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
            className="ml-2 font-semibold underline"
          >
            {t("common.ok")}
          </button>
        </p>
      )}
    </div>
  );
}
