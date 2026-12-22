import { useEffect, useRef, useState } from "react";
import type { PhotoKind } from "../../db";

interface Props {
  kind: PhotoKind;
  onCapture: (file: File) => void;
  onClose: () => void;
  /** Opens the existing file input. Used when the camera is denied. */
  onUseFile: () => void;
}

const COPY = {
  title: "Take a photo",
  capture: "Use photo",
  cancel: "Cancel",
  error: "Camera unavailable.",
  useFile: "Choose a file instead",
  noExif: "Desktop photos have no capture time or GPS. The report will say so.",
};

function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

/**
 * Desktop webcam capture. Frames have no EXIF; the caller records
 * CAMERA_BUTTON and leaves captured_at unset, so the server flags
 * EXIF_MISSING. Lazy chunk, excluded from the precache (globIgnores: Webcam*).
 *
 * Copy is local to this chunk — not in the precached catalogs.
 */
export default function WebcamModal({ kind, onCapture, onClose, onUseFile }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: "environment" },
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({ video: true });
        }
        if (cancelled) {
          stopStream(stream);
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
      } catch {
        if (!cancelled) setError(true);
      }
    })();
    return () => {
      cancelled = true;
      stopStream(streamRef.current);
      streamRef.current = null;
    };
  }, []);

  const close = () => {
    stopStream(streamRef.current);
    streamRef.current = null;
    onClose();
  };

  const shoot = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        stopStream(streamRef.current);
        streamRef.current = null;
        onCapture(new File([blob], `${kind.toLowerCase()}.jpg`, { type: "image/jpeg" }));
      },
      "image/jpeg",
      0.92,
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={COPY.title}
      data-testid="webcam-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
    >
      <div className="w-full max-w-md rounded-lg bg-white p-4">
        <h2 className="text-base font-semibold text-gray-900">{COPY.title}</h2>
        <p className="mt-1 text-xs text-gray-500">{COPY.noExif}</p>
        {error ? (
          <p className="mt-3 text-sm text-rose-700" role="alert" data-testid="webcam-error">
            {COPY.error}
          </p>
        ) : (
          <video ref={videoRef} autoPlay playsInline muted className="mt-3 w-full rounded-md bg-black" />
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          {!error && (
            <button
              type="button"
              onClick={shoot}
              data-testid="webcam-shoot"
              className="min-h-11 rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white"
            >
              {COPY.capture}
            </button>
          )}
          {error && (
            <button
              type="button"
              data-testid="webcam-file-fallback"
              onClick={() => {
                onUseFile();
                close();
              }}
              className="min-h-11 rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white"
            >
              {COPY.useFile}
            </button>
          )}
          <button
            type="button"
            onClick={close}
            className="min-h-11 rounded-md border border-gray-400 px-4 py-2 text-sm font-semibold"
          >
            {COPY.cancel}
          </button>
        </div>
      </div>
    </div>
  );
}
