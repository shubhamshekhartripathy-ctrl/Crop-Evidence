// @vitest-environment jsdom
// Phase 5: flood overlay toggle + SAMPLE DATA badge + event resolution.
// react-leaflet is mocked so jsdom never loads leaflet (leaflet loads in a
// real browser only - and only inside this lazy chunk).
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getActiveEvents: vi.fn(),
  getFloodZones: vi.fn(),
  getToken: vi.fn(() => "jwt"),
  clearToken: vi.fn(),
}));

vi.mock("../../lib/officerApi", () => ({
  ...mocks,
  SEED_EVENT_ID_FALLBACK: "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b",
}));

vi.mock("react-leaflet", () => ({
  MapContainer: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="map">{children}</div>
  ),
  TileLayer: () => null,
  CircleMarker: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="marker">{children}</div>
  ),
  Popup: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  GeoJSON: ({ data }: { data: { features: unknown[] } }) => (
    <div data-testid="flood-geojson" data-count={data.features.length} />
  ),
}));

import type { ReportListItem } from "../../lib/officerApi";
import OfficerMap from "./OfficerMap";

function row(id: string): ReportListItem {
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
    map_lat: 19.8,
    map_lon: 85.8,
    trust_flag_count: 0,
  };
}

const ZONES = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: "z1",
      properties: {
        id: "z1",
        name: "SAMPLE DATA - test belt",
        source: "SAMPLE_DATA",
        is_sample: true,
        event_id: "evt-1",
      },
      geometry: { type: "MultiPolygon", coordinates: [] },
    },
  ],
  metadata: {
    event_id: "evt-1",
    event_name: "Kharif 2026",
    zone_count: 1,
    is_sample: true,
    sources: ["SAMPLE_DATA"],
    note: "SAMPLE DATA ... never counts against a farmer.",
  },
};

beforeEach(() => {
  mocks.getActiveEvents.mockResolvedValue({
    status: 200,
    body: {
      events: [
        { id: "evt-1", name: "Kharif 2026", region: "Odisha", starts_at: "2026-06-01", is_active: true },
      ],
      flood: {},
    },
  });
  mocks.getFloodZones.mockResolvedValue({ status: 200, body: ZONES });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("OfficerMap — phase 5 flood overlay", () => {
  it("toggle fetches the layer for the active event and renders overlay + SAMPLE badge", async () => {
    render(<OfficerMap reports={[row("r1")]} />);
    expect(screen.queryByTestId("flood-geojson")).toBeNull();

    fireEvent.click(screen.getByTestId("flood-toggle"));
    await waitFor(() => expect(mocks.getFloodZones).toHaveBeenCalledWith("evt-1"));
    expect(await screen.findByTestId("flood-geojson")).toBeTruthy();
    expect(screen.getByTestId("sample-badge").textContent).toContain("SAMPLE DATA");
    // note about SAR limits ships with the layer metadata
    expect(mocks.getFloodZones).toHaveBeenCalledTimes(1);
  });

  it("falls back to the seed event when /events/active is unreachable", async () => {
    mocks.getActiveEvents.mockResolvedValue({ status: 500, body: null });
    render(<OfficerMap reports={[row("r1")]} />);
    fireEvent.click(screen.getByTestId("flood-toggle"));
    await waitFor(() =>
      expect(mocks.getFloodZones).toHaveBeenCalledWith(
        "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b",
      ),
    );
    expect(await screen.findByTestId("flood-geojson")).toBeTruthy();
  });

  it("shows the no-zones note for an empty layer (no overlay)", async () => {
    mocks.getFloodZones.mockResolvedValue({
      status: 200,
      body: { ...ZONES, features: [], metadata: { ...ZONES.metadata, zone_count: 0, is_sample: false } },
    });
    render(<OfficerMap reports={[row("r1")]} />);
    fireEvent.click(screen.getByTestId("flood-toggle"));
    expect(await screen.findByTestId("zones-empty")).toBeTruthy();
    expect(screen.queryByTestId("flood-geojson")).toBeNull();
    expect(screen.queryByTestId("sample-badge")).toBeNull();
  });

  it("surfaces an error state when the layer fetch fails", async () => {
    mocks.getFloodZones.mockResolvedValue({ status: 401, body: null });
    render(<OfficerMap reports={[row("r1")]} />);
    fireEvent.click(screen.getByTestId("flood-toggle"));
    expect(await screen.findByTestId("zones-error")).toBeTruthy();
    expect(screen.queryByTestId("flood-geojson")).toBeNull();
  });
});
