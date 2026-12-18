/** Interview demo toolbar (phase 6) - mounts ONLY with ?demo=1.
 *
 * Five controls, all client-side/session-scoped (they can only affect THIS
 * browser's own requests; server auth/idempotency/rate limits are untouched):
 *  1. Simulated Offline - forces network failures without DevTools so
 *     reviewers can watch drafts queue in IndexedDB;
 *  2. Inject 503 - every sync request answers 503 until toggled off, so
 *     bounded exponential backoff (2s -> 60s cap) and automatic recovery
 *     are visible in the log;
 *  3. Duplicate Resend - re-dispatches the last idempotent PUT /reports/{id}
 *     or POST .../submit and shows the byte-identical server receipt;
 *  4. Live Sync Log - outbox stages create -> photos -> submit -> intimation,
 *     attempts, backoff delays, status codes;
 *  5. Warm-Up pill - live /api/v1/health latency (Render cold starts).
 *
 * Isolation: App.tsx lazy-loads this component only when ?demo=1, and
 * the workbox glob-ignore for Demo* chunks keeps this file's bundle out
 * of the precache (four-way isolation, D14 pattern).
 * Strings are English-only inline (interview tool - not part of the i18n
 * catalogs, so no native-speaker-review surface and zero catalog bytes).
 */
import { useEffect, useRef, useState } from "react";
import { getLastRequest, resendLastRequest } from "../../lib/api";
import { setDemoFaultHook } from "../../lib/demoHooks";
import { onSyncEvent, runSync, type SyncEvent } from "../../lib/sync";

interface LogEntry extends SyncEvent {
  id: number;
}

function describe(e: SyncEvent): string {
  const stage = e.type ? ` ${e.type}` : "";
  switch (e.kind) {
    case "running":
      return "sync started";
    case "idle":
      return "sync idle";
    case "stage":
      return `stage:${stage} (${e.reportId?.slice(0, 8) ?? "?"})`;
    case "status":
      return `stage:${stage} -> ${e.status ?? "?"}${
        e.note ? ` [${e.note}]` : ""
      }`;
    case "backoff":
      return `stage:${stage} -> ${e.status ?? "?"} retry #${e.attempts} in ${
        e.delayMs ?? 0
      } ms`;
    case "parked":
      return `stage:${stage} PARKED (${e.status ?? "?"}${e.note ? ` ${e.note}` : ""})`;
    default:
      return e.kind;
  }
}

export default function DemoToolbar() {
  const [open, setOpen] = useState(false);
  const [offline, setOffline] = useState(false);
  const [fail503, setFail503] = useState(false);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [resendResult, setResendResult] = useState<string | null>(null);
  const [health, setHealth] = useState<{ ready: boolean; latencyMs: number | null } | null>(
    null,
  );
  const logId = useRef(0);

  // Register the fault hook for the current toggle state; null when both
  // toggles are off (and on unmount) so farmer requests pass through.
  useEffect(() => {
    if (!offline && !fail503) {
      setDemoFaultHook(null);
      return;
    }
    setDemoFaultHook(() => {
      if (offline) return { kind: "offline" as const };
      if (fail503) return { kind: "status503" as const };
      return null;
    });
    return () => setDemoFaultHook(null);
  }, [offline, fail503]);

  // Live sync log (event bus is a no-op until this subscription exists).
  useEffect(
    () =>
      onSyncEvent((e) => {
        setLog((prev) => {
          const next = [...prev, { ...e, id: ++logId.current }];
          return next.length > 200 ? next.slice(-200) : next;
        });
      }),
    [],
  );

  // Warm-up pill: poll health while the panel is open.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const probe = async () => {
      const t0 = performance.now();
      try {
        const res = await fetch("/api/v1/health");
        if (alive) {
          setHealth({
            ready: res.ok,
            latencyMs: Math.round(performance.now() - t0),
          });
        }
      } catch {
        if (alive) setHealth({ ready: false, latencyMs: null });
      }
    };
    void probe();
    const iv = setInterval(() => void probe(), 5000);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, [open]);

  const toggleOffline = (next: boolean) => {
    setOffline(next);
    // Turning connectivity back on flushes immediately (same rule as the
    // browser `online` event): queued drafts must not wait out a backoff.
    if (!next) void runSync({ ignoreBackoff: true });
  };

  const toggle503 = (next: boolean) => {
    setFail503(next);
    if (!next) void runSync({ ignoreBackoff: true });
  };

  const onResend = async () => {
    const last = getLastRequest();
    const result = await resendLastRequest();
    if (!result) {
      setResendResult(last ? "resend failed (network)" : "no recorded request yet");
      return;
    }
    setResendResult(
      `HTTP ${result.status} - ${
        result.identical ? "byte-identical receipt ✓" : "body differs from original"
      }`,
    );
  };

  return (
    <div className="fixed bottom-16 right-2 z-50 flex flex-col items-end gap-2 print:hidden">
      {!open && (
        <button
          type="button"
          data-testid="demo-toggle"
          onClick={() => setOpen(true)}
          className="rounded-full bg-fuchsia-700 px-4 py-2 text-xs font-bold uppercase tracking-wide text-white shadow-lg"
        >
          Demo
        </button>
      )}

      {open && (
        <div
          data-testid="demo-panel"
          className="w-80 max-w-[calc(100vw-1rem)] rounded-lg border-2 border-fuchsia-700 bg-white p-3 shadow-2xl"
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wide text-fuchsia-800">
              Demo controls (?demo=1)
            </span>
            <button
              type="button"
              data-testid="demo-close"
              onClick={() => setOpen(false)}
              className="rounded px-2 py-0.5 text-xs font-semibold text-gray-600 hover:bg-gray-100"
            >
              Close
            </button>
          </div>

          <div className="space-y-2 text-sm">
            <label className="flex items-center justify-between gap-2">
              <span>Simulated offline</span>
              <input
                type="checkbox"
                data-testid="demo-offline"
                checked={offline}
                onChange={(e) => toggleOffline(e.target.checked)}
                className="h-5 w-5"
              />
            </label>
            <label className="flex items-center justify-between gap-2">
              <span>Inject 503 failures</span>
              <input
                type="checkbox"
                data-testid="demo-503"
                checked={fail503}
                onChange={(e) => toggle503(e.target.checked)}
                className="h-5 w-5"
              />
            </label>

            <div className="flex items-center justify-between gap-2">
              <span>Duplicate resend</span>
              <button
                type="button"
                data-testid="demo-resend"
                onClick={() => void onResend()}
                className="rounded bg-fuchsia-700 px-2 py-1 text-xs font-semibold text-white"
              >
                Re-send last
              </button>
            </div>
            {resendResult && (
              <p data-testid="demo-resend-result" className="break-all text-xs text-gray-700">
                {resendResult}
              </p>
            )}

            <div
              data-testid="demo-health"
              className={`rounded px-2 py-1 text-xs font-semibold ${
                health?.ready
                  ? "bg-green-100 text-green-800"
                  : health === null
                    ? "bg-gray-100 text-gray-600"
                    : "bg-red-100 text-red-800"
              }`}
            >
              API:{" "}
              {health === null
                ? "probing…"
                : health.ready
                  ? `ready · ${health.latencyMs} ms`
                  : "unreachable (cold start?)"}
            </div>
          </div>

          <div className="mt-2 border-t border-gray-200 pt-2">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs font-bold uppercase text-gray-600">Sync log</span>
              <button
                type="button"
                data-testid="demo-log-clear"
                onClick={() => setLog([])}
                className="rounded px-1.5 py-0.5 text-[11px] text-gray-500 hover:bg-gray-100"
              >
                Clear
              </button>
            </div>
            <ol
              data-testid="demo-log"
              className="max-h-40 space-y-0.5 overflow-y-auto font-mono text-[11px] leading-snug text-gray-800"
            >
              {log.length === 0 && (
                <li className="text-gray-400">No sync activity yet.</li>
              )}
              {log.map((e) => (
                <li key={e.id} className="truncate">
                  <span className="text-gray-400">
                    {new Date(e.ts).toLocaleTimeString()}
                  </span>{" "}
                  {describe(e)}
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </div>
  );
}
