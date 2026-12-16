import { Check, Copy, Download, FileCode2 } from "lucide-react";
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
  result: BriefResult;
  onNotify?: (message: string) => void;
}

export function ExportToolbar({ result, onNotify }: ExportToolbarProps) {
  const [copied, setCopied] = useState(false);
  const exportEnabled = canExportBrief(result);

  const handleCopyMarkdown = async () => {
    if (!exportEnabled) return;
    const markdown = getExportMarkdown(result);
    const ok = await copyTextToClipboard(markdown);
    if (ok) {
      setCopied(true);
      onNotify?.("Đã sao chép bản tin Markdown đã xác minh.");
      window.setTimeout(() => setCopied(false), 2000);
    } else {
      onNotify?.("Trình duyệt không hỗ trợ sao chép tự động — hãy dùng nút Tải .md.");
    }
  };

  const handleDownloadMarkdown = () => {
    if (!exportEnabled) return;
    const filename = markdownFilename(result.run_id);
    downloadTextFile(filename, getExportMarkdown(result), "text/markdown;charset=utf-8");
    onNotify?.(`Đang tải xuống ${filename}`);
  };

  const handleDownloadJson = () => {
    if (!exportEnabled) return;
    const filename = jsonFilename(result.run_id);
    downloadTextFile(filename, serializeExportJson(result), "application/json;charset=utf-8");
    onNotify?.(`Đang tải xuống ${filename}`);
  };

  return (
    <div
      className="export-group"
      data-testid="export-toolbar"
      aria-label="Xuất bản tin đã kiểm chứng"
    >
      <button
        type="button"
        className="btn btn-sm"
        data-testid="export-copy-md"
        disabled={!exportEnabled}
        title={
          exportEnabled
            ? "Sao chép bản tin Markdown đã kiểm chứng"
            : "Bản tin chưa qua kiểm chứng không thể xuất"
        }
        onClick={() => void handleCopyMarkdown()}
      >
        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        <span>{copied ? "Đã sao chép" : "Sao chép Markdown"}</span>
      </button>

      <button
        type="button"
        className="btn btn-sm"
        data-testid="export-download-md"
        disabled={!exportEnabled}
        onClick={handleDownloadMarkdown}
      >
        <Download size={14} aria-hidden="true" />
        <span>Tải .md</span>
      </button>

      <button
        type="button"
        className="btn btn-sm"
        data-testid="export-download-json"
        disabled={!exportEnabled}
        onClick={handleDownloadJson}
      >
        <FileCode2 size={14} aria-hidden="true" />
        <span>Tải .json</span>
      </button>
    </div>
  );
}
