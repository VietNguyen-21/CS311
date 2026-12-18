import { isAbortError, parseSseStream } from "./sse.ts";
import type { RawSseEvent } from "./sse.ts";
import type {
  AdlcGroupBy,
  AdlcMetricsResponse,
  AnnotationCreated,
  AnnotationFeedback,
  AnnotationInput,
  BriefRequest,
  BriefStreamFrame,
  ByokConfig,
  ByokProbeResult,
  CorpusRefreshResult,
  CorpusStats,
  DiscoverParams,
  DiscoverResponse,
  ErrorCode,
  ErrorEnvelope,
  Health,
  PersonalRunDetail,
  PersonalSource,
  PersonalSourceInput,
  Profile,
  ProfileInput,
  ProviderErrorKind,
  RetrieveRequest,
  RetrieveResponse,
  RunPage,
  StorageStatus,
} from "./types.ts";

export const MAX_SINGLE_FILE_BYTES = 1_000_000;
const MAX_REQUEST_BYTES = 4_000_000;

export class ApiError extends Error {
  readonly code: ErrorCode | (string & {});
  readonly stage: string | null;
  readonly error_kind: ProviderErrorKind | (string & {}) | null;
  readonly status: number;

  constructor(params: {
    code: ErrorCode | (string & {});
    message: string;
    stage?: string | null;
    error_kind?: ProviderErrorKind | (string & {}) | null;
    status: number;
  }) {
    super(params.message);
    this.name = "ApiError";
    this.code = params.code;
    this.stage = params.stage ?? null;
    this.error_kind = params.error_kind ?? null;
    this.status = params.status;
  }
}

function isErrorEnvelope(value: unknown): value is ErrorEnvelope {
  if (typeof value !== "object" || value === null || !("error" in value)) {
    return false;
  }
  const inner = (value as { error: unknown }).error;
  if (typeof inner !== "object" || inner === null) {
    return false;
  }
  const record = inner as Record<string, unknown>;
  return typeof record.code === "string" && typeof record.message === "string";
}

async function parseApiError(response: Response): Promise<ApiError> {
  try {
    const body: unknown = await response.json();
    if (isErrorEnvelope(body)) {
      return new ApiError({
        code: body.error.code,
        message: body.error.message,
        stage: typeof body.error.stage === "string" ? body.error.stage : null,
        error_kind: typeof body.error.error_kind === "string" ? body.error.error_kind : null,
        status: response.status,
      });
    }
  } catch {
    // Fall back to generic internal_error when body is not a JSON error envelope.
  }

  return new ApiError({
    code: "internal_error",
    message: `Request failed with status ${response.status}.`,
    stage: null,
    status: response.status,
  });
}

function attachAuthHeader(headers: Headers, accessToken?: string | null): void {
  const token = accessToken?.trim() ?? "";
  if (token.length === 0) {
    return;
  }
  headers.set("Authorization", `Bearer ${token}`);
}

function attachByokHeaders(headers: Headers, byok?: ByokConfig): void {
  const apiKey = byok?.apiKey.trim() ?? "";
  if (apiKey.length === 0) {
    return;
  }
  headers.set("X-LLM-Api-Key", apiKey);

  const baseUrl = byok?.baseUrl?.trim() ?? "";
  if (baseUrl.length > 0) {
    headers.set("X-LLM-Base-URL", baseUrl);
  }

  const model = byok?.model?.trim() ?? "";
  if (model.length > 0) {
    headers.set("X-LLM-Model", model);
  }
}

function resolveUploadMime(file: File): string {
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith(".md")) {
    return "text/markdown";
  }
  if (lowerName.endsWith(".txt")) {
    return "text/plain";
  }
  return file.type;
}

function normalizeUploadFile(file: File): File {
  const mime = resolveUploadMime(file);
  return new File([file], file.name, {
    type: mime,
    lastModified: file.lastModified,
  });
}

const KNOWN_EVENTS = new Set<BriefStreamFrame["event"]>([
  "run_started",
  "node_started",
  "node_finished",
  "warning",
  "result",
  "error",
  "done",
]);

function toBriefStreamFrame(raw: RawSseEvent): BriefStreamFrame | null {
  if (!KNOWN_EVENTS.has(raw.event as BriefStreamFrame["event"])) {
    return null;
  }
  return {
    id: raw.id,
    event: raw.event,
    data: raw.data,
  } as BriefStreamFrame;
}

async function requestJson<T>(url: string, method: "GET" | "POST", signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: { Accept: "application/json" },
    signal,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return (await response.json()) as T;
}

export function getHealth(signal?: AbortSignal): Promise<Health> {
  return requestJson("/api/health", "GET", signal);
}

export function getCorpusStats(signal?: AbortSignal): Promise<CorpusStats> {
  return requestJson("/api/corpus/stats", "GET", signal);
}

export function getStorageStatus(signal?: AbortSignal): Promise<StorageStatus> {
  return requestJson("/api/dev/storage/status", "GET", signal);
}

export function refreshDevCorpus(signal?: AbortSignal): Promise<CorpusRefreshResult> {
  return requestJson("/api/dev/corpus/refresh", "POST", signal);
}

export async function getDiscover(
  params: DiscoverParams = {},
  accessToken?: string | null,
  signal?: AbortSignal,
): Promise<DiscoverResponse> {
  const query = new URLSearchParams();
  if (params.topic) query.set("topic", params.topic);
  if (params.days !== undefined) query.set("days", String(params.days));
  if (params.limit !== undefined) query.set("limit", String(params.limit));
  for (const item of params.interests ?? []) {
    const clean = item.trim();
    if (clean) query.append("interest", clean);
  }
  for (const item of params.excludes ?? []) {
    const clean = item.trim();
    if (clean) query.append("exclude", clean);
  }
  for (const sourceId of params.sourceIds ?? []) {
    const clean = sourceId.trim();
    if (clean) query.append("source_id", clean);
  }
  for (const lang of params.languages ?? []) {
    const clean = lang.trim();
    if (clean && clean !== "all") query.append("language", clean);
  }

  const qs = query.toString();
  const headers = new Headers({ Accept: "application/json" });
  attachAuthHeader(headers, accessToken);

  const response = await fetch(`/api/discover${qs ? `?${qs}` : ""}`, {
    method: "GET",
    headers,
    signal,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return (await response.json()) as DiscoverResponse;
}

export async function postRetrieve({
  request,
  byok,
  accessToken,
  signal,
}: {
  request: RetrieveRequest;
  byok?: ByokConfig;
  accessToken?: string | null;
  signal?: AbortSignal;
}): Promise<RetrieveResponse> {
  const headers = new Headers({
    Accept: "application/json",
    "Content-Type": "application/json",
  });
  attachAuthHeader(headers, accessToken);
  attachByokHeaders(headers, byok);

  const response = await fetch("/api/retrieve", {
    method: "POST",
    headers,
    body: JSON.stringify(request),
    signal,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return (await response.json()) as RetrieveResponse;
}

export async function probeByok(
  byok: ByokConfig,
  signal?: AbortSignal,
): Promise<ByokProbeResult> {
  const headers = new Headers({
    Accept: "application/json",
    "Content-Type": "application/json",
  });
  attachByokHeaders(headers, byok);

  const response = await fetch("/api/byok/probe", {
    method: "POST",
    headers,
    body: "{}",
    signal,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return (await response.json()) as ByokProbeResult;
}

export interface StreamBriefParams {
  request: BriefRequest;
  files?: Record<string, File>;
  byok?: ByokConfig;
  accessToken?: string | null;
  signal?: AbortSignal;
  onFrame: (frame: BriefStreamFrame) => void;
}

export type StreamBriefOutcome = { status: "ended" } | { status: "aborted" };

export async function streamBrief({
  request,
  files,
  byok,
  accessToken,
  signal,
  onFrame,
}: StreamBriefParams): Promise<StreamBriefOutcome> {
  if (signal?.aborted) {
    return { status: "aborted" };
  }

  const headers = new Headers({ Accept: "text/event-stream" });
  attachAuthHeader(headers, accessToken);
  attachByokHeaders(headers, byok);

  const requestJson = JSON.stringify(request);
  const fileEntries = files ? Object.entries(files) : [];
  let body: BodyInit;
  let bytes: number;

  if (fileEntries.length > 0) {
    const formData = new FormData();
    formData.append("request", requestJson);
    for (const [fieldName, file] of fileEntries) {
      if (file.size > MAX_SINGLE_FILE_BYTES) {
        throw new ApiError({ code: "payload_too_large", message: "File exceeds 1 MB.", status: 413 });
      }
      const normalized = normalizeUploadFile(file);
      formData.append(fieldName, normalized, normalized.name);
    }
    // Send the same serialized body whose size was checked, including its original boundary.
    const serialized = new Response(formData);
    headers.set("Content-Type", serialized.headers.get("Content-Type")!);
    const multipart = await serialized.blob();
    body = multipart;
    bytes = multipart.size;
  } else {
    headers.set("Content-Type", "application/json");
    body = requestJson;
    bytes = new TextEncoder().encode(requestJson).byteLength;
  }

  if (signal?.aborted) return { status: "aborted" };
  if (bytes > MAX_REQUEST_BYTES) {
    throw new ApiError({ code: "payload_too_large", message: "Request exceeds 4 MB.", status: 413 });
  }

  let response: Response;
  try {
    response = await fetch("/api/briefs/stream", {
      method: "POST",
      headers,
      body,
      signal,
    });
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) {
      return { status: "aborted" };
    }
    throw error;
  }

  if (!response.ok) {
    throw await parseApiError(response);
  }

  let receivedDone = false;
  if (response.body) {
    const outcome = await parseSseStream(
      response.body,
      (raw) => {
        const frame = toBriefStreamFrame(raw);
        if (!frame) return;
        onFrame(frame);
        if (frame.event === "done") {
          receivedDone = true;
          return false;
        }
      },
      signal,
    );
    if (outcome.status === "aborted") return outcome;
  }

  if (!receivedDone) {
    throw new ApiError({
      code: "stream_incomplete",
      message: "Response stream ended without a terminal frame.",
      status: response.status,
    });
  }
  return { status: "ended" };
}

export async function listAnnotations(
  runId: string,
  signal?: AbortSignal,
  accessToken?: string | null,
): Promise<AnnotationFeedback[]> {
  const params = new URLSearchParams({ run_id: runId });
  const headers = new Headers({ Accept: "application/json" });
  attachAuthHeader(headers, accessToken);
  const response = await fetch(`/api/dev/annotations?${params.toString()}`, {
    method: "GET",
    headers,
    signal,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return (await response.json()) as AnnotationFeedback[];
}

export async function createAnnotation(
  input: AnnotationInput,
  signal?: AbortSignal,
  accessToken?: string | null,
): Promise<AnnotationCreated> {
  const headers = new Headers({ Accept: "application/json", "Content-Type": "application/json" });
  attachAuthHeader(headers, accessToken);
  const response = await fetch("/api/dev/annotations", {
    method: "POST",
    headers,
    body: JSON.stringify(input),
    signal,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return (await response.json()) as AnnotationCreated;
}

export async function getAdlcMetrics(
  params?: { groupBy?: AdlcGroupBy; from?: string; to?: string },
  signal?: AbortSignal,
  accessToken?: string | null,
): Promise<AdlcMetricsResponse> {
  const query = new URLSearchParams();
  if (params?.groupBy) query.set("group_by", params.groupBy);
  if (params?.from) query.set("from", params.from);
  if (params?.to) query.set("to", params.to);
  const qs = query.toString();
  const headers = new Headers({ Accept: "application/json" });
  attachAuthHeader(headers, accessToken);
  const response = await fetch(`/api/dev/metrics/adlc${qs ? `?${qs}` : ""}`, {
    method: "GET",
    headers,
    signal,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return (await response.json()) as AdlcMetricsResponse;
}

export async function getMyProfiles(
  accessToken: string,
  signal?: AbortSignal,
): Promise<Profile[]> {
  const headers = new Headers({ Accept: "application/json" });
  attachAuthHeader(headers, accessToken);
  const response = await fetch("/api/me/profile", {
    method: "GET",
    headers,
    signal,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return (await response.json()) as Profile[];
}

export async function putMyProfile(
  accessToken: string,
  input: ProfileInput,
  signal?: AbortSignal,
): Promise<Profile> {
  const headers = new Headers({
    Accept: "application/json",
    "Content-Type": "application/json",
  });
  attachAuthHeader(headers, accessToken);
  const response = await fetch("/api/me/profile", {
    method: "PUT",
    headers,
    body: JSON.stringify(input),
    signal,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return (await response.json()) as Profile;
}

export async function getMySources(
  accessToken: string,
  signal?: AbortSignal,
): Promise<PersonalSource[]> {
  const headers = new Headers({ Accept: "application/json" });
  attachAuthHeader(headers, accessToken);
  const response = await fetch("/api/me/sources", {
    method: "GET",
    headers,
    signal,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return (await response.json()) as PersonalSource[];
}

export async function createMySource(
  accessToken: string,
  input: PersonalSourceInput,
  signal?: AbortSignal,
): Promise<PersonalSource> {
  const headers = new Headers({
    Accept: "application/json",
    "Content-Type": "application/json",
  });
  attachAuthHeader(headers, accessToken);
  const response = await fetch("/api/me/sources", {
    method: "POST",
    headers,
    body: JSON.stringify(input),
    signal,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return (await response.json()) as PersonalSource;
}

export async function deleteMySource(
  accessToken: string,
  sourceId: string,
  signal?: AbortSignal,
): Promise<void> {
  const headers = new Headers({ Accept: "application/json" });
  attachAuthHeader(headers, accessToken);
  const response = await fetch(`/api/me/sources/${encodeURIComponent(sourceId)}`, {
    method: "DELETE",
    headers,
    signal,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }
}

export async function getMyRuns(
  accessToken: string,
  params?: { limit?: number; cursor?: string | null },
  signal?: AbortSignal,
): Promise<RunPage> {
  const query = new URLSearchParams();
  if (params?.limit !== undefined) query.set("limit", String(params.limit));
  if (params?.cursor) query.set("cursor", params.cursor);
  const qs = query.toString();
  const headers = new Headers({ Accept: "application/json" });
  attachAuthHeader(headers, accessToken);
  const response = await fetch(`/api/me/runs${qs ? `?${qs}` : ""}`, {
    method: "GET",
    headers,
    signal,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return (await response.json()) as RunPage;
}

export async function getMyRunDetail(
  accessToken: string,
  runId: string,
  signal?: AbortSignal,
): Promise<PersonalRunDetail> {
  const headers = new Headers({ Accept: "application/json" });
  attachAuthHeader(headers, accessToken);
  const response = await fetch(`/api/me/runs/${encodeURIComponent(runId)}`, {
    method: "GET",
    headers,
    signal,
  });

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return (await response.json()) as PersonalRunDetail;
}
