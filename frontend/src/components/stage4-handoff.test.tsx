// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../db";
import { I18nProvider } from "../lib/i18n";
import { onSyncState } from "../lib/sync";
import EvidencePacket from "./EvidencePacket";
import GuidancePanel from "./GuidancePanel";

const REPORT_ID = "11111111-2222-4333-8444-555555555555";

beforeEach(async () => {
  URL.createObjectURL = vi.fn(() => "blob:mock");
  URL.revokeObjectURL = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ status: "ok" }), { status: 200 })),
  );
  db.close();
  await db.delete();
  await db.open();
});

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  db.close();
});

describe("EvidencePacket offline PMFBY handoff", () => {
  it("mounts one guidance-status and saves the docket into the outbox", async () => {
    const off = onSyncState(() => {});
    const now = "2026-12-14T12:00:00.000Z";
    await db.drafts.put({
      id: REPORT_ID,
      eventId: "evt",
      payload: {
        claim_type: "INSURED_PMFBY",
        damage_observed_at: "2026-12-14T08:00:00.000Z",
        farmer_name: "Test",
        phone: "9876543210",
        district: "PURI",
        village: "Hamlet",
        tenure: "OWNER",
        crop_type: "PADDY",
      },
      token: "tok",
      frozen: true,
      state: "queued",
      createdAt: now,
      updatedAt: now,
    });

    render(
      <I18nProvider>
        <EvidencePacket reportId={REPORT_ID} />
      </I18nProvider>,
    );

    await waitFor(() => expect(screen.getAllByTestId("guidance-status")).toHaveLength(1));
    fireEvent.change(screen.getByLabelText(/When did you report officially/i), {
      target: { value: "2026-12-14T12:30" },
    });
    fireEvent.change(screen.getByLabelText(/Docket/i), {
      target: { value: "PMFBY-14447" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save intimation" }));

    await waitFor(async () => {
      const ops = await db.outbox.where("reportId").equals(REPORT_ID).toArray();
      expect(ops.some((o) => o.type === "intimation" && o.intimation?.docketNumber === "PMFBY-14447")).toBe(true);
    });
    // The form sits beside the panel. It must not mount a second status node.
    expect(screen.getAllByTestId("guidance-status")).toHaveLength(1);
    expect(screen.getAllByRole("link", { name: /14447/ }).length).toBeGreaterThan(0);
    // Unmount before the suite closes Dexie. queueIntimation fires runSync,
    // and EvidencePacket re-reads on sync-idle — that read must not outlive
    // the database. Drop the listener first so idle does not re-query.
    cleanup();
    off();
  });

  it("does not stack two guidance-status nodes on one screen", () => {
    render(
      <I18nProvider>
        <GuidancePanel
          status="STILL_OPEN"
          source="device"
          damageObservedAt="2026-12-14T08:00:00.000Z"
          now={new Date("2026-12-14T10:00:00.000Z")}
        />
      </I18nProvider>,
    );
    expect(screen.getAllByTestId("guidance-status")).toHaveLength(1);
    expect(screen.getByRole("link", { name: /14447/ }).getAttribute("href")).toBe("tel:14447");
  });
});
