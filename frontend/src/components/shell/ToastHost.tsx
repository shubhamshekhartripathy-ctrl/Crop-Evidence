import { useEffect, useState } from "react";
import { db } from "../../db";
import { useI18n } from "../../lib/i18n";
import { onSyncEvent } from "../../lib/sync";
import { emitToast, subscribeToasts, type Toast } from "../../lib/toast";

/**
 * Single toast host. Sync-complete fires only when a run wrote at least one
 * submit receipt and the outbox is empty afterwards — a fresh empty load
 * emits idle with zero receipts and stays quiet.
 */
export default function ToastHost() {
  const { t } = useI18n();
  const [items, setItems] = useState<Toast[]>([]);

  useEffect(() => subscribeToasts(setItems), []);

  useEffect(() => {
    let receipts = 0;
    return onSyncEvent((e) => {
      if (e.kind === "running") receipts = 0;
      if (e.kind === "status" && e.type === "submit" && e.status === 200) receipts += 1;
      if (e.kind === "idle" && receipts > 0) {
        receipts = 0;
        void db.outbox
          .where("done")
          .equals(0)
          .count()
          .then((n) => {
            if (n === 0) emitToast(t("toast.synced"));
          });
      }
    });
  }, [t]);

  if (items.length === 0) return null;
  return (
    <div className="pointer-events-none fixed bottom-4 left-0 right-0 z-50 flex flex-col items-center gap-2 px-4">
      {items.map((item) => (
        <p
          key={item.id}
          role="status"
          data-testid="toast"
          className={`rounded-md px-3 py-2 text-sm font-semibold text-white ${
            item.tone === "err" ? "bg-rose-700" : "bg-teal-800"
          }`}
        >
          {item.message}
        </p>
      ))}
    </div>
  );
}
