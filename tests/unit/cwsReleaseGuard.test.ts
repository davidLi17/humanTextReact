import { describe, expect, test } from "bun:test";
import { guardRelease, type ReleaseGuardConfig, type StoreStatus } from "../../.github/scripts/cws-release-guard";

const config: ReleaseGuardConfig = {
  publisherId: "fixture-publisher", itemId: "fixture-item", packageVersion: "26.12.6.1",
  eventName: "workflow_dispatch", refType: "tag", refName: "v26.12.6.1", replacePendingVersion: "26.12.6",
};
function status(state = "PENDING_REVIEW", version = "26.12.6"): StoreStatus {
  return {
    name: "publishers/fixture-publisher/items/fixture-item", itemId: "fixture-item",
    publishedItemRevisionStatus: { state: "PUBLISHED", distributionChannels: [{ crxVersion: "26.12.3" }] },
    submittedItemRevisionStatus: { state, distributionChannels: [{ crxVersion: version }] },
  };
}
function fixture(sequence: Array<StoreStatus | Error>, cancellationError?: Error) {
  let reads = 0;
  let cancellations = 0;
  const messages: string[] = [];
  return {
    io: {
      async fetchStatus() {
        const value = sequence[Math.min(reads++, sequence.length - 1)];
        if (value instanceof Error) throw value;
        return value;
      },
      async cancelSubmission() { cancellations++; if (cancellationError) throw cancellationError; },
      async wait() {},
      log(message: string) { messages.push(message); },
    },
    counts: () => ({ reads, cancellations }), messages,
  };
}

describe("Chrome Web Store explicit pending-review replacement guard", () => {
  test("default tag remains blocked and never cancels any pending review", async () => {
    const f = fixture([status()]);
    await expect(guardRelease({ ...config, eventName: "push", replacePendingVersion: "" }, f.io)).rejects.toThrow("default releases never cancel");
    expect(f.counts().cancellations).toBe(0);
  });
  test("default preflight transport failure preserves upload-side enforcement", async () => {
    const f = fixture([new Error("network")]);
    expect((await guardRelease({ ...config, replacePendingVersion: "" }, f.io)).decision).toBe("upload");
    expect(f.counts().cancellations).toBe(0);
    expect(f.messages[0]).toStartWith("::warning::");
  });
  test.each([
    { eventName: "push" }, { refType: "branch" }, { refName: "v26.12.9" },
    { packageVersion: "26.12.6", refName: "v26.12.6" },
  ])("rejects replacement outside the exact newer packaged dispatch tag %j", async (patch) => {
    const f = fixture([status()]);
    await expect(guardRelease({ ...config, ...patch }, f.io)).rejects.toThrow();
    expect(f.counts()).toEqual({ reads: 0, cancellations: 0 });
  });
  test("matches item, old version and all channels twice, cancels once then verifies inactive", async () => {
    const old = status();
    old.submittedItemRevisionStatus!.distributionChannels!.push({ crxVersion: "26.12.6" });
    const f = fixture([old, old, status("CANCELLED")]);
    expect(await guardRelease(config, f.io)).toEqual({ decision: "upload", version: "26.12.6.1", cancelAttemptedFor: "26.12.6" });
    expect(f.counts()).toEqual({ reads: 3, cancellations: 1 });
  });
  test.each([
    { replacePendingVersion: "26.12.5", pendingVersion: "26.12.5", packageVersion: "26.12.6.1" },
    { replacePendingVersion: "26.12.6", pendingVersion: "26.12.6", packageVersion: "26.12.6.2" },
  ])("rejects every otherwise valid version pair outside this task before network access: %j", async (values) => {
    const f = fixture([status("PENDING_REVIEW", values.pendingVersion)]);
    await expect(guardRelease({ ...config, ...values, refName: `v${values.packageVersion}` }, f.io)).rejects.toThrow("authorized only");
    expect(f.counts()).toEqual({ reads: 0, cancellations: 0 });
  });
  test.each(["identity", "version", "channels", "missing-channel-version", "unknown-state"])("rejects ambiguous or unrelated pending submission: %s", async (kind) => {
    const value = status();
    if (kind === "identity") value.name = "publishers/other/items/fixture-item";
    if (kind === "version") value.submittedItemRevisionStatus!.distributionChannels![0].crxVersion = "26.12.5";
    if (kind === "channels") value.submittedItemRevisionStatus!.distributionChannels!.push({ crxVersion: "26.12.5" });
    if (kind === "missing-channel-version") value.submittedItemRevisionStatus!.distributionChannels!.push({});
    if (kind === "unknown-state") value.submittedItemRevisionStatus!.state = "STAGED";
    const f = fixture([value]);
    await expect(guardRelease(config, f.io)).rejects.toThrow();
    expect(f.counts().cancellations).toBe(0);
  });
  test("rechecks immediately before cancellation and refuses a changed pending version", async () => {
    const f = fixture([status(), status("PENDING_REVIEW", "26.12.7")]);
    await expect(guardRelease(config, f.io)).rejects.toThrow("Another version");
    expect(f.counts().cancellations).toBe(0);
  });
  test("old revision already published with no active review proceeds without cancelling", async () => {
    const value = status("PUBLISHED");
    value.publishedItemRevisionStatus!.distributionChannels = [{ crxVersion: "26.12.6" }];
    const f = fixture([value]);
    expect((await guardRelease(config, f.io)).decision).toBe("upload");
    expect(f.counts().cancellations).toBe(0);
  });
  test.each(["submitted", "published"])("recognizes the final version already %s without upload or cancellation", async (kind) => {
    const value = status(kind === "submitted" ? "PENDING_REVIEW" : "PUBLISHED", "26.12.6.1");
    if (kind === "published") value.publishedItemRevisionStatus!.distributionChannels = [{ crxVersion: "26.12.6.1" }];
    const f = fixture([value]);
    expect((await guardRelease(config, f.io)).decision).toBe(`already_${kind}`);
    expect(f.counts().cancellations).toBe(0);
  });
  test("cancel denial followed by persistent pending status fails without repeating the POST", async () => {
    const f = fixture([status()], new Error("HTTP 403"));
    await expect(guardRelease(config, f.io)).rejects.toThrow("HTTP 403");
    expect(f.counts()).toEqual({ reads: 7, cancellations: 1 });
  });
  test("a successful cancel response is insufficient while the old review stays pending", async () => {
    const f = fixture([status()]);
    await expect(guardRelease(config, f.io)).rejects.toThrow("still active");
    expect(f.counts().cancellations).toBe(1);
  });
  test("uncertain POST outcome is read back, not retried, and confirmed cancellation can proceed", async () => {
    const f = fixture([status(), status(), new Error("temporary GET error"), status("CANCELLED")], new Error("POST connection closed"));
    expect((await guardRelease(config, f.io)).decision).toBe("upload");
    expect(f.counts()).toEqual({ reads: 4, cancellations: 1 });
  });
  test("a different review appearing after cancellation is never touched", async () => {
    const f = fixture([status(), status(), status("PENDING_REVIEW", "26.12.8")]);
    await expect(guardRelease(config, f.io)).rejects.toThrow("Another version");
    expect(f.counts().cancellations).toBe(1);
  });
  test("explicit replacement never treats a failed state read as permission to cancel", async () => {
    const f = fixture([new Error("HTTP 503")]);
    await expect(guardRelease(config, f.io)).rejects.toThrow("HTTP 503");
    expect(f.counts().cancellations).toBe(0);
  });
});
