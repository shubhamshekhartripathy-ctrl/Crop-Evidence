// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebcamModal from "./WebcamModal";

afterEach(() => {
  cleanup();
});

function stubCamera(getUserMedia: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
}

describe("WebcamModal", () => {
  it("shows the file-picker fallback when the camera is denied", async () => {
    stubCamera(vi.fn().mockRejectedValue(new DOMException("denied", "NotAllowedError")));
    const onUseFile = vi.fn();

    render(
      <WebcamModal kind="WIDE" onCapture={vi.fn()} onClose={vi.fn()} onUseFile={onUseFile} />,
    );

    const fallback = await screen.findByTestId("webcam-file-fallback");
    expect(screen.getByTestId("webcam-error").textContent).toContain("Camera unavailable");
    fireEvent.click(fallback);
    expect(onUseFile).toHaveBeenCalledOnce();
  });

  it("stops the media track on unmount", async () => {
    const stop = vi.fn();
    let resolveStream: (stream: { getTracks: () => { stop: typeof stop }[] }) => void = () => {};
    const pending = new Promise((resolve) => {
      resolveStream = resolve;
    });
    stubCamera(vi.fn().mockReturnValue(pending));

    const view = render(
      <WebcamModal kind="WIDE" onCapture={vi.fn()} onClose={vi.fn()} onUseFile={vi.fn()} />,
    );
    view.unmount();
    resolveStream({ getTracks: () => [{ stop }] });
    await waitFor(() => expect(stop).toHaveBeenCalled());
  });
});
