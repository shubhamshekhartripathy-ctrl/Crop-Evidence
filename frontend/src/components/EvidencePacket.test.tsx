// @vitest-environment jsdom
import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../db";
import { I18nProvider } from "../lib/i18n";
import en from "../i18n/en.json";
import or from "../i18n/or.json";
import EvidencePacket from "./EvidencePacket";

const enDict = en as unknown as Record<string, string>;
const REPORT_ID = "11111111-2222-4333-8444-555555555555";
const SHA = "a".repeat(64);

function payload() {
  return {
    farmer_name: "Test Farmer",
    phone: "9876543210",
    district: "PURI",
    village: "Test village",
    tenure: "OWNER",
    crop_type: "PADDY",
    claim_type: "INSURED_PMFBY",
    damage_observed_at: "2026-12-14T10:00:00+05:30",
    damaged_area_acres: 1.5,
    estimated_loss_pct: 40,
  };
}

async function seed(withReceipt: boolean) {
  await db.drafts.put({
    id: REPORT_ID,
    eventId: "e",
    payload: payload(),
    token: "t".repeat(64),
    frozen: true,
    state: withReceipt ? "synced" : "queued",
    createdAt: "2026-12-14T12:00:00Z",
    updatedAt: "2026-12-14T12:00:00Z",
    ...(withReceipt
      ? {
          receipt: {
            report_id: "SR-1",
            submitted_at: "2026-12-14T12:00:00Z",
            received_at: "2026-12-14T12:00:01Z",
            photo_count: 1,
            window_72h_status: "REPORTED_IN_TIME",
          },
          intimation: { intimatedAt: "2026-02-14T11:00:00Z", docketNumber: "DOCKET-9" },
        }
      : {}),
  } as never);
  await db.photos.put({
    id: "photo-1",
    reportId: REPORT_ID,
    kind: "WIDE",
    blob: new Blob(["fake-jpeg-bytes"]),
    clientSha256: SHA,
    captureSource: "CAMERA_BUTTON",
    capturedAt: "2026-12-14T09:55:00+05:30",
    state: withReceipt ? "synced" : "pending",
  });
}

function renderPacket(locale?: "en" | "or") {
  if (locale) localStorage.setItem("crop-evidence-locale", locale);
  else localStorage.removeItem("crop-evidence-locale");
  return render(
    <I18nProvider>
      <EvidencePacket reportId={REPORT_ID} />
    </I18nProvider>,
  );
}

beforeEach(async () => {
  // jsdom has no createObjectURL — stub it so thumbnails resolve.
  URL.createObjectURL = vi.fn(() => "blob:mock-thumb");
  URL.revokeObjectURL = vi.fn();
  await Promise.all([db.drafts.clear(), db.photos.clear(), db.outbox.clear(), db.meta.clear()]);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("EvidencePacket before sync", () => {
  it("shows the honest 'Not yet received by server' banner with local summary and photo SHA-256", async () => {
    await seed(false);
    renderPacket();

    const banner = await screen.findByTestId("packet-not-received");
    expect(banner.textContent).toContain(enDict["review.not_sent"]);
    expect(banner.textContent).toContain(enDict["packet.local_summary"]);
    expect(banner.textContent).toContain(enDict["clock.device"]);

    // photo SHA-256 + capture source are visible even without a receipt
    expect(screen.getByTestId("packet-sha-WIDE").textContent).toContain(SHA);
    expect(
      screen.getByText(enDict["capture.CAMERA_BUTTON"], { exact: false }),
    ).toBeTruthy();
    // no server receipt block yet
    expect(screen.queryByTestId("packet-receipt")).toBeNull();
    expect(screen.getByTestId("packet-report-id").textContent).toContain(REPORT_ID);
  });
});

describe("EvidencePacket after server receipt", () => {
  it("renders server receipt fields (UTC-labelled), intimation docket and hashes", async () => {
    await seed(true);
    renderPacket();

    await screen.findByTestId("packet-receipt");
    expect(screen.queryByTestId("packet-not-received")).toBeNull();

    const receipt = screen.getByTestId("packet-receipt");
    expect(receipt.textContent).toContain(enDict["receipt.submitted"]);
    expect(receipt.textContent).toContain(enDict["packet.received"]);
    expect(receipt.textContent).toContain(enDict["window.REPORTED_IN_TIME"]);
    expect(receipt.textContent).toContain("2026");

    const intimation = screen.getByTestId("packet-intimation");
    expect(intimation.textContent).toContain("DOCKET-9");

    expect(screen.getByTestId("packet-sha-WIDE").textContent).toContain(SHA);
  });

  it("renders bilingual labels (locale + English gloss) when the locale is not English", async () => {
    await seed(true);
    renderPacket("or");

    await screen.findByTestId("packet-receipt");
    const glosses = document.querySelectorAll(".bi-en");
    expect(glosses.length).toBeGreaterThan(3);
    // gloss carries the English source text
    expect(glosses[0].textContent).toContain(enDict["packet.title"]);
    // and the visible label is the Odia string
    expect(screen.getByTestId("evidence-packet").textContent).toContain(
      (or as unknown as Record<string, string>)["packet.title"],
    );
  });
});
