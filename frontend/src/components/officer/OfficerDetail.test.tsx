// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  demoLogin: vi.fn(),
  setToken: vi.fn(),
  getToken: vi.fn(() => null),
  clearToken: vi.fn(),
  getRole: vi.fn(() => "OFFICER"),
  listReports: vi.fn(),
  getReport: vi.fn(),
  patchStatus: vi.fn(),
  deleteReport: vi.fn(),
  exportCsv: vi.fn(),
}));

vi.mock("../../lib/officerApi", () => mocks);

import type { ReportDetail } from "../../lib/officerApi";
import OfficerDetail from "./OfficerDetail";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

function detail(over: Partial<ReportDetail> = {}): ReportDetail {
  return {
    id: "11111111-2222-3333-4444-555555555555",
    farmer_name: "R•••",
    phone: "••••••3210",
    district: "PURI",
    crop_type: "PADDY",
    claim_type: "INSURED_PMFBY",
    tenure: "OWNER",
    review_status: "PENDING",
    submitted_locale: "hi",
    submitted_at: "2026-12-12T10:00:00Z",
    received_at: "2026-12-12T10:00:01Z",
    photo_count: 0,
    has_photo: false,
    window_72h_status: "REPORTED_IN_TIME",
    is_seed: false,
    map_lat: null,
    map_lon: null,
    trust_flag_count: 0,
    village: "Chilika",
    survey_number: "12/3",
    insurance_application_no: null,
    damage_observed_at: "2026-12-11T09:00:00Z",
    damaged_area_acres: 2,
    estimated_loss_pct: 45,
    filed_by_helper: false,
    consent_version: "2026-12-16.2",
    consent_at: "2026-12-11T10:00:00Z",
    intimated_at: null,
    docket_number: null,
    photos: [],
    audit_events: [
      {
        seq: 1,
        actor: "FARMER",
        action: "REPORT_CREATED",
        details: {},
        created_at: "2026-12-11T10:00:00Z",
        prev_hash: "GENESIS",
        hash: HASH_A,
      },
      {
        seq: 2,
        actor: "FARMER",
        action: "REPORT_SUBMITTED",
        details: { photo_count: 1 },
        created_at: "2026-12-11T10:05:00Z",
        prev_hash: HASH_A,
        hash: HASH_B,
      },
      {
        seq: 3,
        actor: "OFFICER",
        action: "STATUS_UPDATED",
        details: { review_status: "REVIEWED", previous_status: "PENDING" },
        created_at: "2026-12-12T09:00:00Z",
        prev_hash: HASH_B,
        hash: "c".repeat(64),
      },
    ],
    audit_chain_valid: true,
    flood_signal: null,
    trust: { cross_photo_distance_km: null, cross_photo_flag: false, duplicates: [] },
    ...over,
  };
}

beforeEach(() => {
  mocks.getReport.mockResolvedValue({ status: 200, body: detail() });
  mocks.getRole.mockReturnValue("OFFICER");
  mocks.patchStatus.mockResolvedValue({
    status: 200,
    body: { id: "11111111-2222-3333-4444-555555555555", review_status: "REVIEWED" },
  });
  mocks.deleteReport.mockResolvedValue({
    status: 200,
    body: { id: "11111111-2222-3333-4444-555555555555", status: "deleted" },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("OfficerDetail — audit timeline & chain badge", () => {
  it("renders the timeline with English labels and a verified badge", async () => {
    render(<OfficerDetail reportId="11111111-2222-3333-4444-555555555555" onBack={() => {}} />);
    await waitFor(() => expect(mocks.getReport).toHaveBeenCalledTimes(1));

    const events = screen.getAllByTestId("audit-event");
    expect(events).toHaveLength(3);
    expect(events[0].textContent).toContain("#1");
    expect(events[0].textContent).toContain("Report created");
    expect(events[0].textContent).toContain("Farmer");
    expect(events[2].textContent).toContain("Review status updated");
    expect(events[2].textContent).toContain("Officer");
    // short hash on display
    expect(events[0].textContent).toContain("aaaaaaaaaaaa");

    const badge = screen.getByTestId("chain-badge");
    expect(badge.textContent).toContain("Chain verified");
  });

  it("shows a broken-chain badge when audit_chain_valid is false", async () => {
    mocks.getReport.mockResolvedValue({
      status: 200,
      body: detail({ audit_chain_valid: false }),
    });
    render(<OfficerDetail reportId="11111111-2222-3333-4444-555555555555" onBack={() => {}} />);
    await waitFor(() => expect(mocks.getReport).toHaveBeenCalled());
    expect(screen.getByTestId("chain-badge").textContent).toContain("Chain broken");
  });
});

describe("OfficerDetail — tombstone delete (role-gated)", () => {
  it("OFFICER gets the delete button; confirm flow calls deleteReport and notifies", async () => {
    const onDeleted = vi.fn();
    render(
      <OfficerDetail
        reportId="11111111-2222-3333-4444-555555555555"
        onBack={() => {}}
        onDeleted={onDeleted}
      />,
    );
    await waitFor(() => expect(mocks.getReport).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("delete-report"));
    expect(screen.getByTestId("delete-dialog")).toBeTruthy();
    fireEvent.click(screen.getByTestId("delete-confirm"));

    await waitFor(() => expect(mocks.deleteReport).toHaveBeenCalledTimes(1));
    expect(mocks.deleteReport).toHaveBeenCalledWith(
      "11111111-2222-3333-4444-555555555555",
    );
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
  });

  it("DEMO_OFFICER never renders the delete button", async () => {
    mocks.getRole.mockReturnValue("DEMO_OFFICER");
    render(<OfficerDetail reportId="11111111-2222-3333-4444-555555555555" onBack={() => {}} />);
    await waitFor(() => expect(mocks.getReport).toHaveBeenCalled());
    expect(screen.queryByTestId("delete-report")).toBeNull();
    expect(screen.queryByTestId("delete-dialog")).toBeNull();
  });

  it("cancel closes the confirm dialog without calling the API", async () => {
    render(<OfficerDetail reportId="11111111-2222-3333-4444-555555555555" onBack={() => {}} />);
    await waitFor(() => expect(mocks.getReport).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId("delete-report"));
    fireEvent.click(screen.getByTestId("delete-cancel"));
    expect(screen.queryByTestId("delete-dialog")).toBeNull();
    expect(mocks.deleteReport).not.toHaveBeenCalled();
  });
});

describe("OfficerDetail — phase 5 trust signals + flood", () => {
  it("renders advisory disclaimer, flood signal, cross-photo flag and per-photo flags", async () => {
    mocks.getReport.mockResolvedValue({
      status: 200,
      body: detail({
        trust_flag_count: 1,
        flood_signal: "OUTSIDE_FLOOD_ZONE",
        photos: [
          {
            id: "p1",
            kind: "WIDE",
            capture_source: "CAMERA_BUTTON",
            captured_at: null,
            client_sha256: HASH_A,
            server_sha256: HASH_B,
            location_lat: 19.8,
            location_lon: 85.8,
            url: "https://storage.test/p1.jpg",
            trust_flags: { time: "EXIF_MISSING" },
          },
        ],
        trust: {
          cross_photo_distance_km: 3.2,
          cross_photo_flag: true,
          duplicates: [],
        },
      }),
    });
    render(<OfficerDetail reportId="11111111-2222-3333-4444-555555555555" onBack={() => {}} />);
    await waitFor(() => expect(mocks.getReport).toHaveBeenCalled());

    const section = screen.getByTestId("trust-section");
    expect(section).toBeTruthy();
    // Non-punitive wording is mandatory
    expect(screen.getByTestId("trust-disclaimer").textContent).toContain(
      "never reject",
    );
    expect(screen.getByTestId("trust-disclaimer").textContent).toContain(
      "not a fraud score",
    );
    // Flood signal + the never-counts-against note for OUTSIDE
    expect(screen.getByTestId("flood-signal").textContent).toContain(
      "Outside flood zone",
    );
    expect(screen.getByTestId("flood-outside-note").textContent).toContain(
      "never counts against a farmer",
    );
    // Cross-photo advisory + badge + EXIF-missing (informational) flag copy
    expect(screen.getByTestId("cross-photo-flag").textContent).toContain("3.2 km");
    expect(screen.getByTestId("trust-badge").textContent).toContain("1 advisory");
    expect(screen.getByTestId("trust-flags").textContent).toContain("strip EXIF");
    // Empty-duplicates copy shows when there are no matches
    expect(screen.getByTestId("duplicates-empty")).toBeTruthy();
  });

  it("shows a side-by-side duplicate card with hamming + distance", async () => {
    mocks.getReport.mockResolvedValue({
      status: 200,
      body: detail({
        photos: [
          {
            id: "p1",
            kind: "WIDE",
            capture_source: "CAMERA_BUTTON",
            captured_at: null,
            client_sha256: HASH_A,
            server_sha256: HASH_B,
            location_lat: 19.8,
            location_lon: 85.8,
            url: "https://storage.test/p1.jpg",
            trust_flags: {},
          },
        ],
        trust: {
          cross_photo_distance_km: null,
          cross_photo_flag: false,
          duplicates: [
            {
              report_id: "22222222-2222-2222-2222-222222222222",
              masked: false,
              photo_id: "px",
              kind: "WIDE",
              hamming: 2,
              distance_km: 12.5,
              thumb_url: "https://storage.test/thumb.jpg",
              captured_at: "2026-12-10T08:00:00Z",
            },
          ],
        },
      }),
    });
    render(<OfficerDetail reportId="11111111-2222-3333-4444-555555555555" onBack={() => {}} />);
    await waitFor(() => expect(mocks.getReport).toHaveBeenCalled());

    const card = screen.getByTestId("duplicate-card");
    expect(card.textContent).toContain("Hamming 2");
    expect(card.textContent).toContain("12.5 km");
    expect(card.textContent).toContain("Report 22222222");
    expect(card.querySelectorAll("img").length).toBe(2); // side by side
    expect(screen.getByTestId("trust-disclaimer")).toBeTruthy();
  });

  it("DEMO_OFFICER sees the duplicate match with the report reference masked", async () => {
    mocks.getRole.mockReturnValue("DEMO_OFFICER");
    mocks.getReport.mockResolvedValue({
      status: 200,
      body: detail({
        trust: {
          cross_photo_distance_km: null,
          cross_photo_flag: false,
          duplicates: [
            {
              report_id: null,
              masked: true,
              photo_id: "px",
              kind: "WIDE",
              hamming: 0,
              distance_km: null,
              thumb_url: "https://storage.test/thumb.jpg",
              captured_at: null,
            },
          ],
        },
      }),
    });
    render(<OfficerDetail reportId="11111111-2222-3333-4444-555555555555" onBack={() => {}} />);
    await waitFor(() => expect(mocks.getReport).toHaveBeenCalled());
    expect(screen.getByTestId("duplicate-masked")).toBeTruthy();
    expect(screen.getByTestId("duplicate-card").textContent).not.toContain(
      "22222222",
    );
    expect(screen.getByTestId("duplicate-card").textContent).toContain("hidden");
  });
});
