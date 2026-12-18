import type { BriefResult, ProfileFilters, SourceKind } from "../api/types.ts";
import type { PipelineRunState } from "./pipelineState.ts";

export interface InterestPreset {
  label: string;
}

export interface ExcludePreset {
  label: string;
}

export interface ProfileDetails {
  name: string;
  desc: string;
  filters?: ProfileFilters;
  defaultInterests: string[];
  defaultExcludes: string[];
  interests: string[];
  excludes: string[];
}

export interface UserProfile extends ProfileDetails {
  id: string;
}

export type SourceCategory = "ai" | "infra";

export interface FollowedSource {
  id: string;
  serverId?: string;
  retentionHours?: number | null;
  name: string;
  kind: SourceKind;
  locator: string;
  displayDomain: string;
  category: SourceCategory;
  ttlLabel: string;
  active: boolean;
  custom?: boolean;
  desc: string;
}

export interface SessionRunRecord {
  id: string;
  runId: string;
  createdAt: string;
  profileId: string;
  profileName: string;
  days: number;
  language: "vi" | "en";
  runMode: "local" | "byok";
  engineLabel: string;
  source: "user" | "dev";
  pipelineLabel: string;
  itemCount: number;
  supportedCount: number;
  contradictedCount: number;
  durationMs: number;
  state: PipelineRunState;
}

export interface AdlcSeriesPoint {
  version: string;
  runs: number;
  supported: number;
  contradicted: number;
  supported_ratio: number;
  avg_latency_ms: number;
}

export const INTEREST_PRESETS: readonly InterestPreset[] = [
  { label: "RAG & Retrieval" },
  { label: "LLM Evaluation" },
  { label: "FastAPI" },
  { label: "SafeFetcher" },
  { label: "SSRF & Bảo mật" },
  { label: "Supabase & Postgres" },
  { label: "TTL & Caching" },
  { label: "LangGraph Agents" },
  { label: "vLLM / Inference" },
  { label: "TypeScript & React 19" },
];

export const EXCLUDE_PRESETS: readonly ExcludePreset[] = [
  { label: "marketing" },
  { label: "tài trợ" },
  { label: "quảng cáo" },
  { label: "crypto / web3" },
  { label: "tuyển dụng" },
  { label: "tin đồn chưa kiểm chứng" },
];

export function createInitialProfiles(): UserProfile[] {
  return [
    {
      id: "ai-rag",
      name: "Kỹ sư AI & RAG",
      desc: "Theo dõi sát kiểm chứng trích dẫn, kiến trúc LangGraph, truy xuất lai BM25 + LSA và tối ưu gói serverless.",
      defaultInterests: [
        "RAG & Retrieval",
        "LLM Evaluation",
        "LangGraph Agents",
        "SSRF & Bảo mật",
      ],
      defaultExcludes: ["quảng cáo", "tin đồn chưa kiểm chứng", "crypto / web3"],
      interests: [
        "RAG & Retrieval",
        "LLM Evaluation",
        "LangGraph Agents",
        "SSRF & Bảo mật",
      ],
      excludes: ["quảng cáo", "tin đồn chưa kiểm chứng", "crypto / web3"],
    },
    {
      id: "infra-sec",
      name: "Hệ thống Backend & Bảo mật",
      desc: "Tập trung vào phòng thủ SSRF, tuân thủ robots.txt, kết nối Supabase Pooler cổng 6543 và quản trị TTL.",
      defaultInterests: [
        "SafeFetcher",
        "SSRF & Bảo mật",
        "Supabase & Postgres",
        "FastAPI",
        "TTL & Caching",
      ],
      defaultExcludes: ["marketing", "tài trợ"],
      interests: [
        "SafeFetcher",
        "SSRF & Bảo mật",
        "Supabase & Postgres",
        "FastAPI",
        "TTL & Caching",
      ],
      excludes: ["marketing", "tài trợ"],
    },
  ];
}

export function createInitialSources(): FollowedSource[] {
  return [
    {
      id: "hf-blog",
      name: "Hugging Face Blog",
      kind: "rss",
      locator: "https://huggingface.co/blog/feed.xml",
      displayDomain: "huggingface.co/blog",
      category: "ai",
      ttlLabel: "RSS · Tối đa 10 bài",
      active: true,
      desc: "Nghiên cứu ứng dụng về truy xuất thông tin, tokenizer đa ngôn ngữ và đánh giá độ trung thực của mô hình.",
    },
    {
      id: "arxiv-cscl",
      name: "arXiv cs.CL",
      kind: "arxiv",
      locator: "cs.CL",
      displayDomain: "arxiv.org/list/cs.CL",
      category: "ai",
      ttlLabel: "arXiv · Tối đa 10 bài",
      active: true,
      desc: "Tiền ấn phẩm mới nhất về kiểm chứng bằng chứng (evidence verification) và giảm ảo giác câu trích dẫn.",
    },
    {
      id: "langgraph-rel",
      name: "LangGraph Releases",
      kind: "github",
      locator: "langchain-ai/langgraph",
      displayDomain: "github.com/langchain-ai/langgraph",
      category: "ai",
      ttlLabel: "GitHub · Releases",
      active: true,
      desc: "Nhật ký thay đổi luồng đồ thị đa bước, phát sự kiện SSE thời gian thực và kiểm soát vòng lặp.",
    },
    {
      id: "cloudflare-eng",
      name: "Cloudflare Engineering",
      kind: "rss",
      locator: "https://blog.cloudflare.com/rss/",
      displayDomain: "blog.cloudflare.com",
      category: "infra",
      ttlLabel: "RSS · Tối đa 10 bài",
      active: true,
      desc: "Phân tích chuyên sâu về bảo mật tầng mạng, phòng thủ SSRF và hiệu năng biên toàn cầu.",
    },
    {
      id: "python-insider",
      name: "Python Insider",
      kind: "rss",
      locator: "https://blog.python.org/rss.xml",
      displayDomain: "blog.python.org",
      category: "infra",
      ttlLabel: "RSS · Tối đa 10 bài",
      active: true,
      desc: "Cập nhật lõi Python 3.11+, tối ưu thời gian khởi động lạnh cho dịch vụ FastAPI Serverless.",
    },
  ];
}

export function countResultClaims(result: BriefResult): {
  supported: number;
  contradicted: number;
} {
  let supported = 0;
  let contradicted = 0;
  for (const item of result.items) {
    supported += item.claims.filter((c) => c.published === true).length;
    contradicted += item.contradicted_claims.length;
  }
  return { supported, contradicted };
}

export function computeTotalLatencyMs(result: BriefResult, fallbackMs: number | null): number {
  if (typeof fallbackMs === "number" && Number.isFinite(fallbackMs) && fallbackMs >= 0) {
    return Math.round(fallbackMs);
  }
  const traceTotal = result.trace.reduce((acc, row) => acc + (Number(row.duration_ms) || 0), 0);
  return Math.round(traceTotal);
}

/**
 * Computes ADLC / SDLC evaluation series directly from completed session runs.
 * Mirrors the Wave 2 `/api/metrics/adlc` response shape so Phase 6 can swap in the API seamlessly.
 */
export function computeAdlcSeries(runs: readonly SessionRunRecord[]): {
  series: AdlcSeriesPoint[];
} {
  if (runs.length === 0) {
    return { series: [] };
  }

  const ordered = runs.slice().reverse();
  const buckets = new Map<
    string,
    { runs: number; supported: number; contradicted: number; totalLatencyMs: number }
  >();

  for (const run of ordered) {
    const key = run.pipelineLabel;
    const prev = buckets.get(key) ?? {
      runs: 0,
      supported: 0,
      contradicted: 0,
      totalLatencyMs: 0,
    };
    buckets.set(key, {
      runs: prev.runs + 1,
      supported: prev.supported + run.supportedCount,
      contradicted: prev.contradicted + run.contradictedCount,
      totalLatencyMs: prev.totalLatencyMs + run.durationMs,
    });
  }

  const series: AdlcSeriesPoint[] = [];
  for (const [version, stat] of buckets.entries()) {
    const total = stat.supported + stat.contradicted;
    series.push({
      version,
      runs: stat.runs,
      supported: stat.supported,
      contradicted: stat.contradicted,
      supported_ratio: total > 0 ? Math.round((stat.supported / total) * 1000) / 1000 : 0,
      avg_latency_ms: Math.round(stat.totalLatencyMs / Math.max(1, stat.runs)),
    });
  }
  return { series };
}
