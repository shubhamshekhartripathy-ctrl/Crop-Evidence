import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { PhotoKind } from "../db";
import { useI18n } from "../lib/i18n";

const WebcamModal = lazy(() => import("./webcam/WebcamModal"));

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

function useFinePointer(): boolean {
  const [fine, setFine] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(pointer: fine)");
    const apply = () => setFine(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
  return fine;
}

/**
 * One evidence-photo slot (WIDE / CLOSEUP / LANDMARK).
 * Coarse pointer (phones): native capture input, which keeps EXIF.
 * Fine pointer (desktop): lazy webcam modal. The capture input is not
 * rendered, so E2E must use data-testid, not positional file inputs.
 */
export default function PhotoSlot({ kind, photo, required, compact, onPick, onRemove }: Props) {
  const { t } = useI18n();
  const cameraInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const finePointer = useFinePointer();
  const [webcam, setWebcam] = useState(false);

  const openCamera = () => {
    if (finePointer) setWebcam(true);
    else cameraInput.current?.click();
  };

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
              onClick={openCamera}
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
            onClick={openCamera}
            data-testid={`webcam-open-${kind}`}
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
      {!finePointer && (
        <input
          ref={cameraInput}
          hidden
          type="file"
          accept="image/*"
          capture="environment"
          data-testid={`photo-camera-${kind}`}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onPick(f, "CAMERA_BUTTON", kind);
            e.target.value = "";
          }}
        />
      )}
      <input
        ref={fileInput}
        hidden
        type="file"
        accept="image/*"
        data-testid={`photo-file-${kind}`}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onPick(f, "FILE_BUTTON", kind);
          e.target.value = "";
        }}
      />
      {webcam && (
        <Suspense fallback={null}>
          <WebcamModal
            kind={kind}
            onClose={() => setWebcam(false)}
            onUseFile={() => fileInput.current?.click()}
            onCapture={(file) => {
              setWebcam(false);
              onPick(file, "CAMERA_BUTTON", kind);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
