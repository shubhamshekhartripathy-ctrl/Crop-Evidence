/** Enum code -> localized label. NEVER render a raw uppercase code in the UI.
 *
 * Every farmer-facing value (district, crop, claim, tenure, photo kind,
 * capture source, 72h window status) goes through these helpers so the UI
 * shows the active language instead of codes like `PADDY` or `STILL_OPEN`.
 * catalog.test.ts enforces that a label exists in all three locales.
 */
type T = (key: string) => string;

export const districtLabel = (t: T, code: string): string => t(`district.${code}`);
export const cropLabel = (t: T, code: string): string => t(`crop.${code}`);
export const claimLabel = (t: T, code: string): string => t(`claim.${code}`);
export const tenureLabel = (t: T, code: string): string => t(`tenure.${code}`);
export const photoKindLabel = (t: T, kind: string): string => t(`photo.kind.${kind}`);
export const captureSourceLabel = (t: T, source: string): string => t(`capture.${source}`);
export const windowLabel = (t: T, status: string): string => t(`window.${status}`);
