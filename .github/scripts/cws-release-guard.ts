import { appendFileSync } from "node:fs";

interface Revision {
  state?: string;
  distributionChannels?: Array<{ crxVersion?: string }>;
}
export interface StoreStatus {
  name?: string;
  itemId?: string;
  submittedItemRevisionStatus?: Revision;
  publishedItemRevisionStatus?: Revision;
}
export interface ReleaseGuardConfig {
  publisherId: string;
  itemId: string;
  packageVersion: string;
  eventName: string;
  refType: string;
  refName: string;
  replacePendingVersion: string;
}
interface GuardIO {
  fetchStatus(): Promise<StoreStatus>;
  cancelSubmission(): Promise<void>;
  wait(milliseconds: number): Promise<void>;
  log(message: string): void;
}
export interface GuardResult {
  decision: "upload" | "already_submitted" | "already_published";
  version: string;
  state?: string;
  cancelAttemptedFor?: string;
}

function versions(revision: Revision | undefined): string[] {
  const channels = revision?.distributionChannels;
  if (!channels?.length || channels.some((channel) => !channel.crxVersion)) return [];
  return [...new Set(channels.map((channel) => channel.crxVersion!))];
}

function numericVersion(version: string): number[] {
  if (!/^\d+(\.\d+){0,3}$/.test(version)) throw new Error(`Invalid extension version: ${version}`);
  const parts = version.split(".").map(Number);
  if (parts.some((part) => part > 65535)) throw new Error(`Invalid extension version: ${version}`);
  return Array.from({ length: 4 }, (_, index) => parts[index] ?? 0);
}

function verifyOptIn(config: ReleaseGuardConfig): void {
  if (config.eventName !== "workflow_dispatch" || config.refType !== "tag" || config.refName !== `v${config.packageVersion}`) {
    throw new Error("Pending-review replacement requires workflow_dispatch on the exact packaged version tag");
  }
  const expected = numericVersion(config.replacePendingVersion);
  const target = numericVersion(config.packageVersion);
  const changed = target.findIndex((part, index) => part !== expected[index]);
  if (changed < 0 || target[changed] < expected[changed]) throw new Error("Replacement package must have a newer version");
  if (!config.publisherId || !config.itemId) throw new Error("Missing expected publisher/item identity");
}

function inspect(config: ReleaseGuardConfig, status: StoreStatus): "cancel_expected" | GuardResult {
  const name = `publishers/${config.publisherId}/items/${config.itemId}`;
  if (status.name !== name || status.itemId !== config.itemId) throw new Error("Chrome Web Store publisher/item identity mismatch");
  const submitted = status.submittedItemRevisionStatus;
  const submittedVersions = versions(submitted);
  const published = status.publishedItemRevisionStatus;
  const publishedVersions = versions(published);
  if (published && (published.state !== "PUBLISHED" || publishedVersions.length !== 1)) throw new Error("Published revision state/version is ambiguous");
  if (submitted && !submitted.state) throw new Error("Missing submission state");
  if (submitted?.state === "PENDING_REVIEW") {
    if (submittedVersions.length !== 1) throw new Error("Pending submission must have exactly one unique version across all channels");
    if (submittedVersions[0] === config.packageVersion) return { decision: "already_submitted", version: config.packageVersion, state: "PENDING_REVIEW" };
    if (submittedVersions[0] === config.replacePendingVersion) return "cancel_expected";
    throw new Error(`Another version is pending review: ${submittedVersions[0]}`);
  }
  if (submitted?.state && !["CANCELLED", "REJECTED", "PUBLISHED"].includes(submitted.state)) {
    throw new Error(`Unexpected submission state: ${submitted.state}`);
  }
  if (publishedVersions.length === 1 && publishedVersions[0] === config.packageVersion) {
    return { decision: "already_published", version: config.packageVersion, state: "PUBLISHED" };
  }
  return { decision: "upload", version: config.packageVersion };
}

export async function guardRelease(config: ReleaseGuardConfig, io: GuardIO): Promise<GuardResult> {
  if (!config.replacePendingVersion) {
    let status: StoreStatus;
    try { status = await io.fetchStatus(); } catch {
      io.log("::warning::Unable to query store state; the upload step will enforce store restrictions");
      return { decision: "upload", version: config.packageVersion };
    }
    const state = status.submittedItemRevisionStatus?.state;
    io.log(`submittedItemRevisionStatus.state = ${state ?? "none"}`);
    if (state === "PENDING_REVIEW") throw new Error("A version is pending review; default releases never cancel submissions");
    return { decision: "upload", version: config.packageVersion };
  }

  verifyOptIn(config);
  let result = inspect(config, await io.fetchStatus());
  if (result !== "cancel_expected") return result;
  // Re-read immediately before the item-wide mutation; the API has no revision/ETag precondition.
  result = inspect(config, await io.fetchStatus());
  if (result !== "cancel_expected") return result;
  let cancellationError: unknown;
  try { await io.cancelSubmission(); } catch (error) { cancellationError = error; }
  // Never repeat the POST, including after a network error. Verify its postcondition with GETs.
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await io.wait(1000);
    let status: StoreStatus;
    try { status = await io.fetchStatus(); } catch (error) {
      if (attempt === 4) throw error;
      continue;
    }
    result = inspect(config, status);
    if (result !== "cancel_expected") {
      io.log(`Expected review ${config.replacePendingVersion} is no longer active`);
      return { ...result, cancelAttemptedFor: config.replacePendingVersion };
    }
  }
  throw new Error(`Expected review is still active after one cancellation attempt${cancellationError instanceof Error ? `: ${cancellationError.message}` : ""}`);
}

if (import.meta.main) {
  const config: ReleaseGuardConfig = {
    publisherId: process.env.CWS_PUBLISHER_ID ?? "",
    itemId: process.env.CWS_EXTENSION_ID ?? "",
    packageVersion: process.env.PACKAGE_VERSION ?? "",
    eventName: process.env.GITHUB_EVENT_NAME ?? "",
    refType: process.env.GITHUB_REF_TYPE ?? "",
    refName: process.env.GITHUB_REF_NAME ?? "",
    replacePendingVersion: process.env.REPLACE_PENDING_VERSION ?? "",
  };
  const token = process.env.ACCESS_TOKEN;
  if (!token) throw new Error("Missing workflow access token");
  const name = `publishers/${encodeURIComponent(config.publisherId)}/items/${encodeURIComponent(config.itemId)}`;
  const request = async (method: "GET" | "POST", operation: string): Promise<StoreStatus> => {
    const response = await fetch(`https://chromewebstore.googleapis.com/v2/${name}:${operation}`, {
      method, headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000),
    });
    const body = await response.text();
    if (!response.ok) throw new Error(`Chrome Web Store ${operation}: HTTP ${response.status}: ${body}`);
    const status: StoreStatus = body.trim() ? JSON.parse(body) : {};
    console.info(JSON.stringify({ operation, httpStatus: response.status, ...(operation === "fetchStatus"
      ? { name: status.name, itemId: status.itemId, publishedItemRevisionStatus: status.publishedItemRevisionStatus, submittedItemRevisionStatus: status.submittedItemRevisionStatus }
      : { responseEmpty: !body.trim() }) }));
    return status;
  };
  const result = await guardRelease(config, {
    fetchStatus: () => request("GET", "fetchStatus"),
    cancelSubmission: async () => { await request("POST", "cancelSubmission"); },
    wait: (milliseconds) => new Promise((resolveWait) => setTimeout(resolveWait, milliseconds)),
    log: (message) => console.log(message),
  });
  console.log(JSON.stringify({ itemId: config.itemId, ...result }));
  if (!process.env.GITHUB_OUTPUT) throw new Error("Missing GITHUB_OUTPUT");
  appendFileSync(process.env.GITHUB_OUTPUT, `skip_upload=${result.decision !== "upload"}\nstore_state=${result.state ?? ""}\nstore_version=${result.version}\n`);
}
