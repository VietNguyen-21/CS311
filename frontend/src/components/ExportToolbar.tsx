import { Check, Copy, Download, ShieldOff } from "lucide-react";
import { useState } from "react";
import type { BriefResult } from "../api/types.ts";
import {
  canExportBrief,
  copyTextToClipboard,
  downloadTextFile,
  getExportMarkdown,
  jsonFilename,
  markdownFilename,
  serializeExportJson,
} from "../lib/export.ts";

interface ExportToolbarProps {
  result: BriefResult | null;
}

interface FeedbackMessage {
  kind: "success" | "error";
  text: string;
}

export function ExportToolbar({ result }: ExportToolbarProps) {
  const [feedback, setFeedback] = useState<FeedbackMessage | null>(null);
  const [copiedType, setCopiedType] = useState<"md" | "json" | null>(null);

  const exportable = canExportBrief(result);

  const showTransientFeedback = (next: FeedbackMessage, copied?: "md" | "json") => {
    setFeedback(next);
    setCopiedType(copied ?? null);
    window.setTimeout(() => {
      setCopiedType(null);
    }, 2000);
  };

  const handleCopyMarkdown = async () => {
    if (!exportable) {
      return;
    }
    const ok = await copyTextToClipboard(getExportMarkdown(result));
    showTransientFeedback(
      ok
        ? { kind: "success", text: "Đã sao chép Markdown vào bộ nhớ tạm." }
        : { kind: "error", text: "Không thể sao chép Markdown — trình duyệt từ chối quyền bộ nhớ tạm." },
      ok ? "md" : undefined,
    );
  };

  const handleDownloadMarkdown = () => {
    if (!exportable) {
      return;
    }
    downloadTextFile(
      markdownFilename(result.run_id),
      getExportMarkdown(result),
      "text/markdown;charset=utf-8",
    );
    showTransientFeedback({
      kind: "success",
      text: `Đã tải tệp ${markdownFilename(result.run_id)}.`,
    });
  };

  const handleCopyJson = async () => {
    if (!exportable) {
      return;
    }
    const ok = await copyTextToClipboard(serializeExportJson(result));
    showTransientFeedback(
      ok
        ? { kind: "success", text: "Đã sao chép JSON (chỉ gồm nhận định đã kiểm chứng)." }
        : { kind: "error", text: "Không thể sao chép JSON — trình duyệt từ chối quyền bộ nhớ tạm." },
      ok ? "json" : undefined,
    );
  };

  const handleDownloadJson = () => {
    if (!exportable) {
      return;
    }
    downloadTextFile(
      jsonFilename(result.run_id),
      serializeExportJson(result),
      "application/json;charset=utf-8",
    );
    showTransientFeedback({
      kind: "success",
      text: `Đã tải tệp ${jsonFilename(result.run_id)}.`,
    });
  };

  const buttonClass =
    "inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors duration-150 hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-border disabled:hover:text-ink sm:min-h-[36px]";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="export-copy-md"
          disabled={!exportable}
          onClick={() => void handleCopyMarkdown()}
          className={buttonClass}
        >
          {copiedType === "md" ? (
            <Check className="h-3.5 w-3.5 text-supported" aria-hidden="true" />
          ) : (
            <Copy className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
          )}
          <span>Sao chép Markdown</span>
        </button>

        <button
          type="button"
          data-testid="export-download-md"
          disabled={!exportable}
          onClick={handleDownloadMarkdown}
          className={buttonClass}
        >
          <Download className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
          <span>Tải .md</span>
        </button>

        <button
          type="button"
          data-testid="export-copy-json"
          disabled={!exportable}
          onClick={() => void handleCopyJson()}
          className={buttonClass}
        >
          {copiedType === "json" ? (
            <Check className="h-3.5 w-3.5 text-supported" aria-hidden="true" />
          ) : (
            <Copy className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
          )}
          <span>Sao chép JSON</span>
        </button>

        <button
          type="button"
          data-testid="export-download-json"
          disabled={!exportable}
          onClick={handleDownloadJson}
          className={buttonClass}
        >
          <Download className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
          <span>Tải .json</span>
        </button>
      </div>

      {result && !result.verified && (
        <p className="flex items-center gap-1.5 text-xs text-warning">
          <ShieldOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            Chức năng xuất bị tắt vì lượt chạy này chưa bật kiểm chứng (
            <span className="font-mono" translate="no">
              verified: false
            </span>
            ).
          </span>
        </p>
      )}

      {feedback && (
        <p
          role="status"
          aria-live="polite"
          className={`text-xs ${
            feedback.kind === "success" ? "text-supported" : "text-contradicted"
          }`}
        >
          {feedback.text}
        </p>
      )}
    </div>
  );
}
