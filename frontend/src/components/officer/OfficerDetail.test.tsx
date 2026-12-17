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
