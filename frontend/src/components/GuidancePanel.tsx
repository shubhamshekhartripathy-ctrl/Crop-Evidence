import { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import { windowLabel } from "../lib/labels";
import type { Window72hStatus } from "../lib/window72h";

interface Props {
  status: Window72hStatus;
  /** "device" = computed on this phone (no server receipt yet) — must be labelled. */
  source: "device" | "server";
  /** Damage time, used only for the STILL_OPEN countdown. */
  damageObservedAt?: string;
  now?: Date;
}

const TONE: Record<Window72hStatus, string> = {
  NOT_APPLICABLE: "bg-gray-100 text-gray-800 border-gray-300",
  REPORTED_IN_TIME: "bg-green-100 text-green-900 border-green-400",
  REPORTED_LATE: "bg-rose-100 text-rose-900 border-rose-400",
  STILL_OPEN: "bg-amber-100 text-amber-900 border-amber-400",
  PASSED: "bg-rose-100 text-rose-900 border-rose-400",
};

/**
 * 72-hour guidance: the computed window state, the honest clock-source label,
 * a tap-to-call helpline, the "syncing is not reporting" reminder, and the
 * D5 policy copy with its verified sources (never a coverage promise).
 */
export default function GuidancePanel({ status, source, damageObservedAt, now }: Props) {
  const { t } = useI18n();
  const [tick, setTick] = useState(0);
  // Live countdown only when the caller did not pin `now` (tests stay stable).
  useEffect(() => {
    if (now || status !== "STILL_OPEN") return;
    const id = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, [now, status]);

  let hoursLeft: number | null = null;
  let countdown = "";
  if (status === "STILL_OPEN" && damageObservedAt) {
    const deadline = new Date(damageObservedAt).getTime() + 72 * 60 * 60 * 1000;
    const clock = now ?? new Date();
    void tick;
    const remaining = Math.max(0, deadline - clock.getTime());
    hoursLeft = Math.ceil(remaining / (60 * 60 * 1000));
    const totalMin = Math.floor(remaining / 60_000);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    countdown = t("guidance.countdown").replace("{h}", String(h)).replace("{m}", String(m));
  }

  return (
    <section
      aria-label={t("guidance.title")}
      className="rounded-lg border border-gray-300 bg-white p-3 text-sm"
    >
      <p className="font-semibold text-gray-900">{t("guidance.title")}</p>

      <p
        className={`mt-2 inline-block rounded-md border px-2 py-1 font-semibold ${TONE[status]}`}
        data-testid="guidance-status"
      >
        {windowLabel(t, status)}
      </p>
      {source === "device" && (
        <span className="ml-2 text-xs font-medium text-gray-600" data-testid="guidance-clock">
          · {t("clock.device")}
        </span>
      )}
      {hoursLeft !== null && (
        <p className="mt-1 text-xs text-amber-800" data-testid="guidance-countdown">
          {t("guidance.hours_left").replace("{n}", String(hoursLeft))}
          {countdown ? ` · ${countdown}` : ""}
        </p>
      )}

      <p className="mt-2 leading-relaxed text-gray-700">{t("guidance.body")}</p>
      <p className="mt-1 font-semibold text-rose-800">{t("guidance.not_official")}</p>

      <a
        href="tel:14447"
        className="mt-3 inline-flex min-h-11 items-center rounded-md bg-teal-700 px-4 py-2 font-semibold text-white"
      >
        {t("guidance.helpline_title")} — {t("disclaimer.helpline")}
      </a>

      <details className="mt-3 text-xs text-gray-600">
        <summary className="cursor-pointer font-medium">{t("disclaimer.window")}</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>{t("policy.pmfby_72h")}</li>
          <li>{t("policy.pmfby_inundation")}</li>
          <li>{t("policy.odisha_33")}</li>
          <li>{t("policy.self_reported")}</li>
          <li>{t("policy.source_pmfby")}</li>
          <li>{t("policy.source_odisha")}</li>
        </ul>
      </details>
    </section>
  );
}
