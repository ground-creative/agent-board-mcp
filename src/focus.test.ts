import { describe, expect, it } from "vitest";
import { decodeFocusMarker, encodeFocusMarker, readFocusMarker, withFocusMarker } from "./focus.js";

describe("scratchpad focus marker", () => {
  it("round-trips a focus marker", () => {
    const marker = { repository: "owner/repo", number: 4, note: "focusing", at: "2026-12-26T12:00:00Z" };
    const line = encodeFocusMarker(marker);
    expect(decodeFocusMarker(line)).toEqual(marker);
    expect(readFocusMarker(`notes\n${line}\nmore`)).toEqual(marker);
  });

  it("replaces the previous marker instead of adding a second one", () => {
    const first = encodeFocusMarker({ repository: "owner/repo", number: 4, note: "one", at: "a" });
    const second = encodeFocusMarker({ repository: "owner/repo", number: 5, note: "two", at: "b" });
    const result = withFocusMarker(`entry\n${first}\nbody`, { repository: "owner/repo", number: 5, note: "two", at: "b" });
    expect(result.split("\n").filter((line) => decodeFocusMarker(line))).toHaveLength(1);
    expect(result).toContain(second);
  });
});
