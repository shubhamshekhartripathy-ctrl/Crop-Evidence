import { useRef } from "react";
import type { PhotoKind } from "../db";
import { useI18n } from "../lib/i18n";

export interface SlotPhoto {
  blob: Blob;
  sha: string;
  url: string;
}

interface Props {
  kind: PhotoKind;
  photo: SlotPhoto | null;
  required?: boolean;
  compact?: boolean;
  onPick: (file: File, source: "CAMERA_BUTTON" | "FILE_BUTTON", kind: PhotoKind) => void;
  onRemove: (kind: PhotoKind) => void;
}

/**
 * One evidence-photo slot (WIDE / CLOSEUP / LANDMARK - D3: max 3 per report).
 * Separate camera/file buttons keep capture_source honest (spec 6.6).
 */
export default function PhotoSlot({ kind, photo, required, compact, onPick, onRemove }: Props) {
  const { t } = useI18n();
  const cameraInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  return (
    <div className={`rounded-lg border ${compact ? "p-2" : "p-3"} border-gray-300`}>
      <p className="block text-sm font-medium text-gray-800">
        {t(`photo.kind.${kind}`)}
        {required ? " *" : ` (${t("photo.optional")})`}
      </p>
      {photo ? (
        <div className="mt-2 space-y-2">
          <img
            src={photo.url}
            alt={t(`photo.kind.${kind}`)}
            className={`w-full rounded-md object-cover ${compact ? "h-24" : "h-40"}`}
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => cameraInput.current?.click()}
              className="rounded-md bg-teal-700 px-3 py-1.5 text-sm font-semibold text-white"
            >
              {t("photo.replace")}
            </button>
            <button
              type="button"
              onClick={() => onRemove(kind)}
              className="rounded-md border border-rose-600 px-3 py-1.5 text-sm font-semibold text-rose-700"
            >
              {t("photo.remove")}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            onClick={() => cameraInput.current?.click()}
            className="rounded-md bg-teal-700 px-3 py-2 text-sm font-semibold text-white"
          >
            {t("photo.camera")}
          </button>
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            className="rounded-md border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-800"
          >
            {t("photo.file")}
          </button>
        </div>
      )}
      <input
        ref={cameraInput}
        hidden
        type="file"
        accept="image/*"
        capture="environment"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onPick(f, "CAMERA_BUTTON", kind);
          e.target.value = "";
        }}
      />
      <input
        ref={fileInput}
        hidden
        type="file"
        accept="image/*"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onPick(f, "FILE_BUTTON", kind);
          e.target.value = "";
        }}
      />
    </div>
  );
}
