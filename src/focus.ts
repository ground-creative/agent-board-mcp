import type { FocusMarker } from "./types.js";

const FOCUS_PREFIX = "<!-- agent-board-mcp:focus ";
const FOCUS_SUFFIX = " -->";

export function encodeFocusMarker(marker: FocusMarker): string {
  const encoded = Buffer.from(JSON.stringify(marker), "utf8").toString("base64url");
  return `${FOCUS_PREFIX}${encoded}${FOCUS_SUFFIX}`;
}

export function decodeFocusMarker(line: string): FocusMarker | undefined {
  if (!line.startsWith(FOCUS_PREFIX) || !line.endsWith(FOCUS_SUFFIX)) {
    return undefined;
  }
  try {
    const encoded = line.slice(FOCUS_PREFIX.length, -FOCUS_SUFFIX.length);
    const parsed: unknown = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object") return undefined;
    const value = parsed as Record<string, unknown>;
    if (
      typeof value.repository !== "string" ||
      typeof value.number !== "number" ||
      typeof value.note !== "string" ||
      typeof value.at !== "string"
    ) {
      return undefined;
    }
    return {
      repository: value.repository,
      number: value.number,
      note: value.note,
      at: value.at,
    };
  } catch {
    return undefined;
  }
}

export function readFocusMarker(body: string): FocusMarker | undefined {
  for (const line of body.split(/\r?\n/)) {
    const marker = decodeFocusMarker(line);
    if (marker) return marker;
  }
  return undefined;
}

export function withFocusMarker(body: string, marker: FocusMarker): string {
  const markerLine = encodeFocusMarker(marker);
  const remaining = body
    .split(/\r?\n/)
    .filter((line) => decodeFocusMarker(line) === undefined)
    .join("\n")
    .replace(/^\n+/, "");
  return remaining.trim() ? `${markerLine}\n${remaining}` : markerLine;
}
