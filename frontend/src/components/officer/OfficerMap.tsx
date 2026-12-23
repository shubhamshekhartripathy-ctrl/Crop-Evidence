import { useEffect, useState } from "react";
import { CircleMarker, GeoJSON, MapContainer, Popup, TileLayer } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import {
  DISTRICT_CENTROIDS,
  ODISHA_CENTER,
} from "../../data/districtCentroids";
import {
  getActiveEvents,
  getFloodZones,
  SEED_EVENT_ID_FALLBACK,
  type FloodZoneCollection,
  type ReportListItem,
} from "../../lib/officerApi";
import { REVIEW_STATUS_LABELS, tEn, UI } from "./strings";

interface Props {
  reports: ReportListItem[];
}

const MAX_MARKERS = 100;

/**
 * Officer map (Phase 4B). Rendered ONLY behind the shell's React.lazy, so
 * leaflet + its CSS live in their own chunk - never in the farmer bundle
 * or the 650 KiB precache (Workbox globIgnores Officer* and leaflet*
 * patterns - written without the closing-slash sequence that would end
 * this block comment early).
 *
 * CircleMarker instead of the default marker icon: leaflet's icon assets
 * break under bundlers (wrong asset URLs); circles need no images.
 * Point = photo GPS when present, else the district centroid - the popup
 * always labels which source was used (decision 5).
 */
export default function OfficerMap({ reports }: Props) {
  const rows = reports.slice(0, MAX_MARKERS);

  // Phase 5: flood overlay. Fetch the layer only while the toggle is on;
  // event id resolves from GET /events/active, falling back to the seed
  // constant when that call fails (map degrades to "no overlay", never
  // crashes). SAMPLE DATA badge comes from server-side metadata.
  const [zonesOn, setZonesOn] = useState(false);
  const [zones, setZones] = useState<FloodZoneCollection | null>(null);
  const [zonesError, setZonesError] = useState(false);

  useEffect(() => {
    if (!zonesOn) return;
    let cancelled = false;
    void (async () => {
      const ev = await getActiveEvents();
      const eventId =
        ev.status === 200 && ev.body && ev.body.events[0]
          ? ev.body.events[0].id
          : SEED_EVENT_ID_FALLBACK;
      const res = await getFloodZones(eventId);
      if (cancelled) return;
      if (res.status === 200 && res.body) {
        setZones(res.body);
        setZonesError(false);
      } else {
        setZonesError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [zonesOn]);

  return (
    <section className="space-y-2" data-testid="officer-map-section">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-xs text-gray-600" data-testid="map-note">
          {UI.mapNote}
        </p>
        <label className="flex items-center gap-1.5 text-sm font-medium text-gray-700">
          <input
            type="checkbox"
            checked={zonesOn}
            onChange={(e) => setZonesOn(e.target.checked)}
            className="h-4 w-4"
            data-testid="flood-toggle"
          />
          {UI.mapFloodToggle}
        </label>
        {zonesOn && zones?.metadata.is_sample && (
          <span
            className="rounded bg-orange-100 px-2 py-0.5 text-xs font-bold text-orange-800"
            data-testid="sample-badge"
          >
            {UI.sampleBadge}
          </span>
        )}
        {zonesOn && zonesError && (
          <span className="text-xs text-rose-700" data-testid="zones-error">
            {UI.mapZonesError}
          </span>
        )}
        {zonesOn && zones && zones.features.length === 0 && !zonesError && (
          <span className="text-xs text-gray-500" data-testid="zones-empty">
            {UI.mapNoZones}
          </span>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-500">
          {UI.mapEmpty}
        </p>
      ) : (
        <MapContainer
          center={[ODISHA_CENTER.lat, ODISHA_CENTER.lon]}
          zoom={7}
          className="h-96 w-full rounded-lg border border-gray-200"
          data-testid="officer-map"
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          {zonesOn && zones && zones.features.length > 0 && (
            <GeoJSON
              key={zones.metadata.event_id + zones.metadata.zone_count}
              data={zones}
              data-testid="flood-geojson"
              style={() => ({
                color: "#2563eb",
                weight: 1,
                fillColor: "#3b82f6",
                fillOpacity: 0.25,
              })}
            />
          )}
          {rows.map((r) => {
            const hasGps = r.map_lat != null && r.map_lon != null;
            const point = hasGps
              ? { lat: r.map_lat as number, lon: r.map_lon as number }
              : DISTRICT_CENTROIDS[r.district];
            if (!point) return null;
            return (
              <CircleMarker
                key={r.id}
                center={[point.lat, point.lon]}
                radius={7}
                pathOptions={{
                  color: hasGps ? "#0f766e" : "#64748b",
                  fillOpacity: 0.75,
                  weight: 2,
                }}
              >
                <Popup>
                  <div className="text-xs leading-5" data-testid="map-popup">
                    <strong className="font-mono">{r.id.slice(0, 8)}</strong>
                    <br />
                    {tEn(`district.${r.district}`)} · {tEn(`crop.${r.crop_type}`)}
                    <br />
                    {REVIEW_STATUS_LABELS[r.review_status] ?? r.review_status}
                    <br />
                    <em>{hasGps ? UI.sourceGps : UI.sourceCentroid}</em>
                    {"flood_signal" in r && (
                      <>
                        <br />
                        <span data-testid="map-flood-signal">
                          {r.flood_signal
                            ? (UI.floodLegend[r.flood_signal] ?? r.flood_signal)
                            : UI.floodLegend.NO_FLOOD_LAYER}
                        </span>
                      </>
                    )}
                  </div>
                </Popup>
              </CircleMarker>
            );
          })}
        </MapContainer>
      )}
    </section>
  );
}
