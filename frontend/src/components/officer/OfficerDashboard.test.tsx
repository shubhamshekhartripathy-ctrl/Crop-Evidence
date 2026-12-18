// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  demoLogin: vi.fn(),
  setToken: vi.fn(),
  getToken: vi.fn(() => "jwt"),
  clearToken: vi.fn(),
  getRole: vi.fn((): string | null => null),
  listReports: vi.fn(),
  getReport: vi.fn(),
  patchStatus: vi.fn(),
  deleteReport: vi.fn(),
  exportCsv: vi.fn(),
}));

vi.mock("../../lib/officerApi", () => mocks);

import OfficerDashboard from "./OfficerDashboard";

function item(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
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
    photo_count: 1,
    has_photo: true,
    window_72h_status: "REPORTED_IN_TIME",
    is_seed: false,
    map_lat: null,
    map_lon: null,
    trust_flag_count: 0,
    ...over,
  };
}

const listOk = (items: unknown[], total = items.length) => ({
  status: 200,
  body: { items, total, page: 1, page_size: 20 },
});

beforeEach(() => {
  mocks.getRole.mockReturnValue(null); // OFFICER-only controls hidden by default
  mocks.listReports.mockResolvedValue(listOk([item("r1"), item("r2")]));
  mocks.getReport.mockResolvedValue({
    status: 200,
    body: {
      ...item("r1"),
      village: "Chilika",
      survey_number: "12/3",
      insurance_application_no: "APP-1",
      damage_observed_at: "2026-12-11T09:00:00Z",
      damaged_area_acres: 2,
      estimated_loss_pct: 45,
      filed_by_helper: false,
      consent_version: "2026-12-16.2",
      consent_at: "2026-12-11T10:00:00Z",
      intimated_at: null,
      docket_number: null,
      photos: [],
      audit_events: [],
      audit_chain_valid: true,
      flood_signal: null,
      trust: { cross_photo_distance_km: null, cross_photo_flag: false, duplicates: [] },
    },
  });
  mocks.patchStatus.mockResolvedValue({ status: 200, body: { id: "r1", review_status: "REVIEWED" } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("OfficerDashboard", () => {
  it("renders rows with English labels and locale badges (no raw codes)", async () => {
    render(<OfficerDashboard />);
    await waitFor(() => expect(mocks.listReports).toHaveBeenCalledTimes(1));

    const rows = screen.getAllByTestId("report-row");
    expect(rows).toHaveLength(2);
    // English label, not the enum code:
    expect(rows[0].textContent).toContain("Puri"); // district label from en.json
    expect(rows[0].textContent).toContain("Paddy");
    expect(rows[0].textContent).toContain("Insured — PMFBY");
    expect(rows[0].textContent).toContain("Pending");
    expect(screen.getAllByTestId("locale-badge")[0].textContent).toBe("HI");
  });

  it("refetches when the district filter changes (resets to page 1)", async () => {
    render(<OfficerDashboard />);
    await waitFor(() => expect(mocks.listReports).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByTestId("filter-district"), {
      target: { value: "KHORDHA" },
    });
    await waitFor(() => expect(mocks.listReports).toHaveBeenCalledTimes(2));
    expect(mocks.listReports).toHaveBeenLastCalledWith(
      expect.objectContaining({ district: "KHORDHA", page: 1 }),
    );
  });

  it("passes include_incomplete=true when the toggle is checked", async () => {
    render(<OfficerDashboard />);
    await waitFor(() => expect(mocks.listReports).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("filter-incomplete"));
    await waitFor(() => expect(mocks.listReports).toHaveBeenCalledTimes(2));
    expect(mocks.listReports).toHaveBeenLastCalledWith(
      expect.objectContaining({ include_incomplete: true, page: 1 }),
    );
  });

  it("paginates forward when there are more pages", async () => {
    const many = Array.from({ length: 20 }, (_, i) => item(`p${i}`));
    mocks.listReports.mockResolvedValue({
      status: 200,
      body: { items: many, total: 45, page: 1, page_size: 20 },
    });
    render(<OfficerDashboard />);
    await waitFor(() => expect(mocks.listReports).toHaveBeenCalledTimes(1));

    expect((screen.getByTestId("page-next") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("page-next"));
    await waitFor(() => expect(mocks.listReports).toHaveBeenCalledTimes(2));
    expect(mocks.listReports).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2 }),
    );
    expect(screen.getByTestId("page-summary").textContent).toContain("page 2 of 3");
  });

  it("opens the detail panel for a row", async () => {
    render(<OfficerDashboard />);
    await waitFor(() => expect(mocks.listReports).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("open-r1"));
    await waitFor(() => expect(mocks.getReport).toHaveBeenCalledWith("r1"));
    await waitFor(() => expect(screen.getByTestId("officer-detail")).toBeTruthy());
    expect((screen.getByTestId("status-select") as HTMLSelectElement).value).toBe("PENDING");
  });

  it("hides Export CSV unless the role is OFFICER", async () => {
    render(<OfficerDashboard />);
    await waitFor(() => expect(mocks.listReports).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("export-csv")).toBeNull();

    cleanup();
    mocks.getRole.mockReturnValue("DEMO_OFFICER");
    render(<OfficerDashboard />);
    await waitFor(() => expect(mocks.listReports).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("export-csv")).toBeNull();
  });

  it("OFFICER export button downloads the CSV blob", async () => {
    mocks.getRole.mockReturnValue("OFFICER");
    mocks.exportCsv.mockResolvedValue({
      status: 200,
      blob: new Blob(["report_id,farmer_name\n"], { type: "text/csv" }),
    });
    const createObjectURL = vi.fn(() => "blob:test");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    render(<OfficerDashboard />);
    await waitFor(() => expect(mocks.listReports).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId("export-csv"));

    await waitFor(() => expect(mocks.exportCsv).toHaveBeenCalledTimes(1));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);

    clickSpy.mockRestore();
    vi.unstubAllGlobals();
  });
});

describe("OfficerDashboard — phase 5 map row sync (note #1)", () => {
  it("fetches up to 100 filtered rows while the map tab is open", async () => {
    mocks.listReports.mockResolvedValue(listOk([item("r1"), item("r2")]));
    render(<OfficerDashboard mapActive />);
    // table page fetch (20) + map sync fetch (100)
    await waitFor(() => expect(mocks.listReports).toHaveBeenCalledTimes(2));
    expect(mocks.listReports).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, page_size: 100 }),
    );
    // both rows are handed to the shell for the overlay
    await waitFor(() =>
      expect(screen.getAllByTestId("report-row")).toHaveLength(2),
    );
  });

  it("without the map tab only the table's page fetch runs", async () => {
    mocks.listReports.mockResolvedValue(listOk([item("r1")]));
    render(<OfficerDashboard />);
    await waitFor(() => expect(mocks.listReports).toHaveBeenCalledTimes(1));
    expect(mocks.listReports).toHaveBeenCalledWith(
      expect.objectContaining({ page_size: 20 }),
    );
  });

  it("shows the advisory trust badge on flagged rows", async () => {
    mocks.listReports.mockResolvedValue(
      listOk([item("r1", { trust_flag_count: 2 }), item("r2")]),
    );
    render(<OfficerDashboard />);
    await waitFor(() => expect(screen.getAllByTestId("report-row")).toHaveLength(2));
    expect(screen.getByTestId("trust-badge").textContent).toContain("2");
  });
});
