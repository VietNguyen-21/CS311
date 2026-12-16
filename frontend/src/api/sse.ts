export interface RawSseEvent {
  id: string | null;
  event: string;
  data: unknown;
}

export type SseReadOutcome = { status: "ended" } | { status: "aborted" };

export function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException) {
    return error.name === "AbortError";
  }
  return error instanceof Error && error.name === "AbortError";
}

interface EventAccumulator {
  id: string | null;
  event: string;
  dataLines: string[];
}

type EventHandler = (event: RawSseEvent) => false | void;

function resetAccumulator(acc: EventAccumulator): void {
  acc.id = null;
  acc.event = "";
  acc.dataLines = [];
}

function processLine(
  line: string,
  acc: EventAccumulator,
  onEvent: EventHandler,
): false | void {
  if (line === "") {
    if (acc.dataLines.length > 0) {
      const payload = acc.dataLines.join("\n");
      const parsed: unknown = JSON.parse(payload);
      const keepReading = onEvent({
        id: acc.id,
        event: acc.event || "message",
        data: parsed,
      });
      if (keepReading === false) return false;
    }
    resetAccumulator(acc);
    return;
  }

  if (line.startsWith(":")) {
    return;
  }

  const colonIndex = line.indexOf(":");
  const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
  let value = colonIndex === -1 ? "" : line.slice(colonIndex + 1);
  if (value.startsWith(" ")) {
    value = value.slice(1);
  }

  if (field === "event") {
    acc.event = value;
  } else if (field === "id") {
    if (!value.includes("\0")) {
      acc.id = value;
    }
  } else if (field === "data") {
    acc.dataLines.push(value);
  }
}

function drainLines(
  buffer: string,
  flush: boolean,
  acc: EventAccumulator,
  onEvent: EventHandler,
): string | null {
  let cursor = 0;

  while (cursor < buffer.length) {
    const lf = buffer.indexOf("\n", cursor);
    const cr = buffer.indexOf("\r", cursor);

    let breakIndex = -1;
    if (cr !== -1 && (lf === -1 || cr < lf)) {
      breakIndex = cr;
    } else if (lf !== -1) {
      breakIndex = lf;
    }

    if (breakIndex === -1) {
      break;
    }

    if (buffer[breakIndex] === "\r" && breakIndex === buffer.length - 1 && !flush) {
      break;
    }

    const line = buffer.slice(cursor, breakIndex);
    const step = buffer[breakIndex] === "\r" && buffer[breakIndex + 1] === "\n" ? 2 : 1;
    cursor = breakIndex + step;
    if (processLine(line, acc, onEvent) === false) return null;
  }

  const remaining = buffer.slice(cursor);
  if (flush && remaining.length > 0) {
    processLine(remaining, acc, onEvent);
    return "";
  }
  return remaining;
}

export async function parseSseStream(
  stream: ReadableStream<Uint8Array>,
  onEvent: EventHandler,
  signal?: AbortSignal,
): Promise<SseReadOutcome> {
  if (signal?.aborted) {
    await stream.cancel().catch(() => undefined);
    return { status: "aborted" };
  }

  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  const acc: EventAccumulator = { id: null, event: "", dataLines: [] };
  let buffer = "";

  const handleAbort = (): void => {
    void reader.cancel().catch(() => undefined);
  };

  signal?.addEventListener("abort", handleAbort, { once: true });

  try {
    for (;;) {
      if (signal?.aborted) {
        return { status: "aborted" };
      }

      let readResult: ReadableStreamReadResult<Uint8Array>;
      try {
        readResult = await reader.read();
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) {
          return { status: "aborted" };
        }
        throw error;
      }

      if (signal?.aborted) {
        return { status: "aborted" };
      }

      if (readResult.done) {
        buffer += decoder.decode();
        drainLines(buffer, true, acc, onEvent);
        return { status: "ended" };
      }

      buffer += decoder.decode(readResult.value, { stream: true });
      const remaining = drainLines(buffer, false, acc, onEvent);
      if (remaining === null) {
        // The caller found a terminal frame. Discard any remaining bytes.
        void reader.cancel().catch(() => undefined);
        return { status: "ended" };
      }
      buffer = remaining;
    }
  } finally {
    signal?.removeEventListener("abort", handleAbort);
    try {
      reader.releaseLock();
    } catch {
      // Reader may already be released after cancel.
    }
  }
}
