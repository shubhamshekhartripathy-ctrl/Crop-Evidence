// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

// RTL auto-cleanup only activates with vitest globals enabled (we keep them
// off) — so each component test file cleans up explicitly.
afterEach(cleanup);
import { I18nProvider } from "../lib/i18n";
import en from "../i18n/en.json";
import GuidancePanel from "./GuidancePanel";
import type { Window72hStatus } from "../lib/window72h";

function renderPanel(
  props: Partial<React.ComponentProps<typeof GuidancePanel>> = {},
) {
  return render(
    <I18nProvider>
      <GuidancePanel status="STILL_OPEN" source="device" {...props} />
    </I18nProvider>,
  );
}

describe("GuidancePanel — 72-hour banner", () => {
  const statuses: Window72hStatus[] = [
    "NOT_APPLICABLE",
    "REPORTED_IN_TIME",
    "REPORTED_LATE",
    "STILL_OPEN",
    "PASSED",
  ];

  it.each(statuses)("renders all five states (%s)", (status) => {
    renderPanel({ status, source: "device" });
    const enStatus = (en as unknown as Record<string, string>)[`window.${status}`];
    expect(screen.getByTestId("guidance-status").textContent).toContain(enStatus);
  });

  it("shows 'Based on device clock' when there is no server receipt (source=device)", () => {
    renderPanel({ status: "STILL_OPEN", source: "device" });
    expect(screen.getByTestId("guidance-clock").textContent).toContain(
      (en as unknown as Record<string, string>)["clock.device"],
    );
  });

  it("omits the device-clock label when the status came from the server", () => {
    renderPanel({ status: "REPORTED_IN_TIME", source: "server" });
    expect(screen.queryByTestId("guidance-clock")).toBeNull();
  });

  it("offers the tap-to-call helpline and the not-reporting reminder", () => {
    renderPanel();
    const tel = screen.getByRole("link", { name: /14447/ });
    expect(tel.getAttribute("href")).toBe("tel:14447");
    expect(screen.getByText((en as unknown as Record<string, string>)["guidance.not_official"])).toBeTruthy();
  });

  it("counts down hours while the window is still open", () => {
    const damage = new Date(Date.now() - 10 * 60 * 60 * 1000).toISOString(); // 10h ago -> ~62h left
    renderPanel({ status: "STILL_OPEN", source: "device", damageObservedAt: damage });
    expect(screen.getByText(/About 6[0-9] hours left/)).toBeTruthy();
  });
});
