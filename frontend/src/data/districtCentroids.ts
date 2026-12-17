/** Approximate Odisha district centroids (2 decimal places) for the
 * officer map's fallback markers.
 *
 * Reports carry `map_lat`/`map_lon` derived from photo GPS; rows without
 * GPS land on their district centroid and the popup labels the source, so
 * a marker is never silently misread as a geotagged photo (decision 5).
 */
export interface DistrictCentroid {
  lat: number;
  lon: number;
}

export const DISTRICT_CENTROIDS: Record<string, DistrictCentroid> = {
  ANGUL: { lat: 20.85, lon: 84.99 },
  BALANGIR: { lat: 20.7, lon: 82.65 },
  BALASORE: { lat: 21.49, lon: 86.93 },
  BARGARH: { lat: 21.33, lon: 83.6 },
  BHADRAK: { lat: 21.05, lon: 86.9 },
  BOUDH: { lat: 20.83, lon: 84.33 },
  CUTTACK: { lat: 20.46, lon: 85.88 },
  DEOGARH: { lat: 21.52, lon: 84.98 },
  DHENKANAL: { lat: 20.66, lon: 85.6 },
  GAJAPATI: { lat: 19.1, lon: 84.05 },
  GANJAM: { lat: 19.35, lon: 84.95 },
  JAGATSINGHPUR: { lat: 20.17, lon: 86.17 },
  JAJPUR: { lat: 20.85, lon: 86.33 },
  JHARSUGUDA: { lat: 21.85, lon: 84.03 },
  KALAHANDI: { lat: 19.9, lon: 82.65 },
  KANDHAMAL: { lat: 20.48, lon: 84.23 },
  KENDRAPARA: { lat: 20.5, lon: 86.42 },
  KENDUJHAR: { lat: 22.1, lon: 85.2 },
  KHORDHA: { lat: 20.18, lon: 85.62 },
  KORAPUT: { lat: 18.81, lon: 82.71 },
  MALKANGIRI: { lat: 18.33, lon: 81.83 },
  MAYURBHANJ: { lat: 22.1, lon: 86.7 },
  NABARANGPUR: { lat: 19.23, lon: 82.55 },
  NAYAGARH: { lat: 20.13, lon: 85.1 },
  NUAPADA: { lat: 20.1, lon: 82.45 },
  PURI: { lat: 19.81, lon: 85.83 },
  RAYAGADA: { lat: 19.2, lon: 83.42 },
  SAMBALPUR: { lat: 21.51, lon: 83.97 },
  SUBARNAPUR: { lat: 21.53, lon: 83.98 },
  SUNDARGARH: { lat: 22.12, lon: 84.03 },
};

/** Odisha's rough geographic centre - initial map viewport. */
export const ODISHA_CENTER: DistrictCentroid = { lat: 20.5, lon: 84.5 };
