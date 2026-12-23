import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "../db";
import { countUnsentReports } from "./unsent";

beforeEach(async () => {
  db.close();
  await db.delete();
  await db.open();
});

afterEach(async () => {
  db.close();
});

describe("unsent reports", () => {
  it("counts distinct drafts without a receipt, not each outbox row", async () => {
    const now = "2026-12-10T12:00:00Z";
    await db.drafts.put({
      id: "r1",
      eventId: "e",
      payload: {},
      token: "t",
      frozen: true,
      state: "queued",
      createdAt: now,
      updatedAt: now,
    });
    await db.outbox.bulkAdd([
      { reportId: "r1", type: "create", attempts: 0, nextAttemptAt: 0, done: 0 },
      { reportId: "r1", type: "photo", photoId: "p1", attempts: 0, nextAttemptAt: 0, done: 0 },
    ]);
    expect(await countUnsentReports()).toBe(1);

    await db.drafts.update("r1", {
      receipt: {
        report_id: "r1",
        submitted_at: now,
        received_at: now,
        photo_count: 1,
        window_72h_status: "REPORTED_IN_TIME",
      },
    });
    await db.outbox.where("reportId").equals("r1").modify({ done: 1 });
    await db.outbox.add({
      reportId: "r1",
      type: "intimation",
      attempts: 0,
      nextAttemptAt: 0,
      done: 0,
    });
    expect(await countUnsentReports()).toBe(0);
  });
});
