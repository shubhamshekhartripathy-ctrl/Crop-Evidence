// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "../db";
import { I18nProvider } from "../lib/i18n";
import StatusPill from "./StatusPill";

beforeEach(async () => {
  await Promise.all([db.drafts.clear(), db.photos.clear(), db.outbox.clear(), db.meta.clear()]);
  Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
});

afterEach(() => {
  cleanup();
});

describe("StatusPill empty states", () => {
  it("says ready to capture when offline with nothing queued and no local reports", async () => {
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    render(
      <I18nProvider>
        <StatusPill />
      </I18nProvider>,
    );
    const pill = await screen.findByTestId("sync-status");
    expect(pill.textContent).toContain("Offline · Ready to capture");
    expect(pill.textContent).not.toContain("Synced");
  });
});
