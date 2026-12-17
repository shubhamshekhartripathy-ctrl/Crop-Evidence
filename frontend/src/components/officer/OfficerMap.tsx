import { CircleMarker, MapContainer, Popup, TileLayer } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import {
  DISTRICT_CENTROIDS,
  ODISHA_CENTER,
} from "../../data/districtCentroids";
import type { ReportListItem } from "../../lib/officerApi";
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
  return (
    <section className="space-y-2" data-testid="officer-map-section">
      <p className="text-xs text-gray-600" data-testid="map-note">
        {UI.mapNote}
      </p>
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
