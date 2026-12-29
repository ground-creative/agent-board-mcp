/**
 * Pure parse/render helpers for the two devops records kept as board drafts:
 * the scratchpad (one entry per open card) and the environment record
 * (references block + one entry per environment).
 */

export interface ChecklistItem {
  text: string;
  checked: boolean;
}

export interface ScratchpadCard {
  card: number;
  title: string;
  checklist: ChecklistItem[];
}

export type EnvironmentType = "dev" | "staging" | "prod";

export interface EnvironmentEntry {
  name: string;
  /** Required: what this environment is for. */
  description: string;
  /** Required: which kind of environment — dev, staging or prod. */
  type: EnvironmentType;
  /** Required: hostname, IP, or `local` for the machine the command runs on. */
  address: string;
  /** Required: account on that host (and the account on the local machine). */
  account: string;
  notes?: string | undefined;
}

export interface EnvironmentRecord {
  environments: EnvironmentEntry[];
}

const CARD_HEADING = /^(#{1,3})\s+Card\s+#(\d+)\b(?:\s+—\s+(.*))?$/i;
const CARD_HEADING_ANY = /^#{1,3}\s+Card\s+#(\d+)\b/i;
const CHECKLIST_LINE = /^-\s+\[( |x|X)\]\s*(.*)$/;
const CLOSING_LINE = /^(?:card\s+)?#(\d+)\s*(?:->|→|=>)\s*(production|done|paused|requires followup|in progress|in review)\b/i;

/** The server-owned line that closes a card's pad entry. Never written by the caller. */
const AUTO_CLOSE_LINE = /^Card #(\d+) closes automatically when the card is Done or Production$/i;

export function autoCloseLine(card: number): string {
  return `Card #${card} closes automatically when the card is Done or Production`;
}

export function isAutoCloseItem(text: string, card: number): boolean {
  const match = AUTO_CLOSE_LINE.exec(text.trim());
  return Boolean(match) && Number(match![1]) === card;
}

function trimOrUndefined(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text ? text : undefined;
}

/** Every card number the scratchpad body mentions, in any of the accepted heading forms. */
export function scratchpadCardNumbers(body: string): Set<number> {
  const numbers = new Set<number>();
  for (const line of body.split(/\r?\n/)) {
    const match = CARD_HEADING_ANY.exec(line);
    if (match) numbers.add(Number(match[1]));
  }
  return numbers;
}

/**
 * The target statuses named by the card's closing items: `- [ ] Card #7 -> Production when ...`.
 * A card section is only complete when that condition is spelled out.
 */
export function closingTargets(section: string, card: number): Set<string> {
  const targets = new Set<string>();
  for (const line of section.split(/\r?\n/)) {
    const item = CHECKLIST_LINE.exec(line.trim());
    if (!item) continue;
    const match = CLOSING_LINE.exec(item[2]!.trim());
    if (match && Number(match[1]) === card) targets.add(match[2]!.toLowerCase());
  }
  return targets;
}

interface CardBlock {
  card: number;
  level: number;
  /** Line index (inclusive) of the card heading. */
  start: number;
  /** Line index (exclusive) of the block end. */
  end: number;
}

/** Card sections of the pad body, in document order. Heading level is whatever the pad uses. */
function cardBlocks(lines: string[]): CardBlock[] {
  const blocks: CardBlock[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = CARD_HEADING.exec(lines[index]!);
    if (!match) continue;
    const level = match[1]!.length;
    let end = lines.length;
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next]!;
      if (CARD_HEADING_ANY.test(line)) {
        end = next;
        break;
      }
      // The signature line ends the last card block, so a new card added after
      // it never swallows the signature.
      if (/^— (?:developer|devops) \(AI agent\)/.test(line.trim())) {
        end = next;
        break;
      }
      const heading = /^(#{1,3})\s+(.*)$/.exec(line);
      if (heading && heading[1]!.length <= level && !/^checklist\s*$|^notes\s*$/i.test(heading[2]!.trim())) {
        end = next;
        break;
      }
    }
    blocks.push({ card: Number(match[2]), level, start: index, end });
    index = end - 1;
  }
  return blocks;
}

/** The card's own section of the pad body, or undefined when the pad does not list it. */
export function scratchpadCardSection(body: string, card: number): string | undefined {
  const lines = body.split(/\r?\n/);
  const block = cardBlocks(lines).find((candidate) => candidate.card === card);
  return block ? lines.slice(block.start, block.end).join("\n") : undefined;
}

/**
 * A pad is complete when every card section it lists carries its auto-close
 * line ticked. Only the server ticks that line — it is set from the card's real
 * status on every pad write, so a forgotten caller item never keeps the pad
 * open and a lying caller cannot close it.
 */
export function bodyChecklistComplete(body: string): boolean {
  const cards = parseScratchpad(body);
  if (cards.length === 0) return false;
  return cards.every((card) =>
    card.checklist.some((item) => item.checked && isAutoCloseItem(item.text, card.card)),
  );
}

/**
 * Ensure every card section carries exactly one server-owned auto-close line,
 * last, ticked when the card has reached its final status. Any caller-written
 * copy of that line is replaced, so the server always owns its state.
 */
export function applyAutoCloseLines(body: string, isFinal: (card: number) => boolean): string {
  const lines = body.split(/\r?\n/);
  const blocks = cardBlocks(lines);
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!;
    const inner = lines.slice(block.start + 1, block.end).filter((line) => {
      const item = CHECKLIST_LINE.exec(line.trim());
      return !(item && isAutoCloseItem(item[2]!, block.card));
    });
    // The block runs up to the next card, so it carries the trailing divider and
    // blank lines: keep those after the line we insert.
    while (inner.length > 0 && inner[inner.length - 1]!.trim() === "") inner.pop();
    let divider = "";
    if (inner.length > 0 && /^(?:-{3,}|\*{3,}|_{3,})$/.test(inner[inner.length - 1]!.trim())) {
      divider = inner.pop()!;
    }
    while (inner.length > 0 && inner[inner.length - 1]!.trim() === "") inner.pop();
    const mark = isFinal(block.card) ? "x" : " ";
    const section = [...inner, "", `- [${mark}] ${autoCloseLine(block.card)}`, ""];
    if (divider) section.push(divider, "");
    lines.splice(block.start + 1, block.end - block.start - 1, ...section);
  }
  return lines.join("\n");
}

export function parseScratchpad(body: string): ScratchpadCard[] {
  const lines = body.split(/\r?\n/);
  const cards: ScratchpadCard[] = [];
  for (const block of cardBlocks(lines)) {
    const heading = CARD_HEADING.exec(lines[block.start]!)!;
    const card: ScratchpadCard = {
      card: block.card,
      title: (heading[3] ?? "").trim(),
      checklist: [],
    };
    for (let index = block.start + 1; index < block.end; index += 1) {
      const trimmed = lines[index]!.trim();
      if (/^#{2,4}\s+/.test(trimmed)) continue; // per-card sub-heading (`## Checklist` in the old shape)
      const item = CHECKLIST_LINE.exec(trimmed);
      if (item) card.checklist.push({ text: item[2]!.trim(), checked: item[1]!.toLowerCase() === "x" });
    }
    cards.push(card);
  }
  return cards;
}

/**
 * The one canonical pad shape: one `### Card #<n>` section per card with its
 * `- [ ]` items, and a `---` divider between cards (never after the last one).
 * Nothing else belongs in a pad — no heading above the cards, no prose.
 */
export function renderScratchpad(cards: ScratchpadCard[]): string {
  const sorted = [...cards].sort((a, b) => a.card - b.card);
  const blocks = sorted.map((card) => {
    const lines: string[] = [`### Card #${card.card}`, ""];
    for (const item of card.checklist) {
      lines.push(`- [${item.checked ? "x" : " "}] ${item.text}`);
    }
    return lines.join("\n");
  });
  return blocks.join("\n\n---\n\n");
}

/**
 * Add or replace one card entry and rebuild the pad from its card blocks alone:
 * a pad is card sections and nothing else, so prose, stray headings, old card
 * titles and the previous signature never survive a write.
 */
export function upsertScratchpadCard(body: string, entry: ScratchpadCard): string {
  const existingCards = parseScratchpad(body);
  const replaced = existingCards.some((card) => card.card === entry.card);
  const cards = replaced
    ? existingCards.map((card) => (card.card === entry.card ? entry : card))
    : [...existingCards, entry];
  return renderScratchpad(cards);
}

export function removeScratchpadCard(body: string, card: number): string {
  const existingCards = parseScratchpad(body);
  if (!existingCards.some((candidate) => candidate.card === card)) return body;
  return renderScratchpad(existingCards.filter((candidate) => candidate.card !== card));
}

export function parseEnvironmentRecord(body: string): EnvironmentRecord {
  const environments: EnvironmentEntry[] = [];
  let current: EnvironmentEntry | null = null;
  let section: "description" | "connection" | "notes" | "none" = "none";
  const descriptionLines: string[] = [];
  const connectionLines: string[] = [];
  const notesLines: string[] = [];

  const flush = () => {
    if (!current) return;
    const description = descriptionLines.join("\n").trim();
    const notes = notesLines.join("\n").trim();
    if (description) current.description = description;
    if (notes) current.notes = notes;
    for (const raw of connectionLines) {
      const pair = /^(Type|Address|Account):\s*(.*)$/i.exec(raw.trim());
      if (!pair) continue;
      const key = pair[1]!.toLowerCase() as "type" | "address" | "account";
      const value = pair[2]!.trim();
      if (!value) continue;
      if (key === "type") {
        const v = value.toLowerCase();
        if (v === "dev" || v === "staging" || v === "prod") current.type = v;
        continue;
      }
      current[key] = value;
    }
    // `Connect:` is derived (ssh <account>@<address>) and never stored.
    descriptionLines.length = 0;
    connectionLines.length = 0;
    notesLines.length = 0;
  };

  for (const line of body.split(/\r?\n/)) {
    // Legacy references block from the first record shape — ignored.
    if (/^#{2,3}\s+references\s*$/i.test(line)) {
      flush();
      current = null;
      section = "none";
      continue;
    }
    // Signature line is never part of an entry.
    if (/^— (?:developer|devops) \(AI agent\)/.test(line.trim())) continue;
    const heading = /^(#{2,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const title = heading[2]!.trim();
      const lower = title.toLowerCase();
      // Sub-props of the current environment.
      if (current && (level === 3 || level === 4) && (lower === "connection" || lower === "notes")) {
        flush();
        section = lower === "connection" ? "connection" : "notes";
        continue;
      }
      // Environment entry (## or ###): `name (dev|staging|prod)`. Untyped
      // headings are runbook sections and are not MCP-managed entries.
      if (level === 2 || level === 3) {
        const m = /^(.*?)\s*\((dev|staging|prod)\)\s*$/i.exec(title);
        if (!m) continue;
        flush();
        const name = m[1]!.trim();
        const type = m[2]!.toLowerCase() as EnvironmentType;
        current = { name, description: "", type, address: "", account: "" };
        environments.push(current);
        section = "description";
        continue;
      }
      continue;
    }
    if (!current) continue;
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) continue; // block divider
    if (section === "description") descriptionLines.push(line);
    else if (section === "connection") connectionLines.push(line);
    else if (section === "notes") notesLines.push(line);
  }
  flush();
  return { environments };
}

/** Derived ssh command for an entry: local when address is `local` (or empty). */
export function environmentConnection(entry: EnvironmentEntry): string {
  const address = entry.address?.trim();
  if (!address || /^local$/i.test(address)) return "local";
  const account = entry.account?.trim();
  return account ? `ssh ${account}@${address}` : `ssh ${address}`;
}

interface EnvironmentBlock {
  name: string;
  level: number;
  /** Line index (inclusive) of the entry heading. */
  start: number;
  /** Line index (exclusive), after the trailing blank lines and divider. */
  end: number;
  /** Line index (exclusive) of the entry content, before the trailing divider. */
  contentEnd: number;
}

/** The environment entries of a record, in document order. `name` or `name (type)`. */
function environmentBlocks(lines: string[]): EnvironmentBlock[] {
  const blocks: EnvironmentBlock[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^(#{2,3})\s+(.*)$/.exec(lines[index]!);
    if (!match) continue;
    const title = match[2]!.trim();
    // Only typed headings are MCP-managed entries; `## Project` and friends are
    // runbook sections the server must leave alone.
    const named = /^(.*?)\s*\((dev|staging|prod)\)\s*$/i.exec(title);
    if (!named) continue;
    const level = match[1]!.length;
    const name = named[1]!.trim();
    let contentEnd = lines.length;
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next]!;
      const heading = /^(#{1,3})\s+/.exec(line);
      if (heading && heading[1]!.length <= level) {
        contentEnd = next;
        break;
      }
      if (/^— (?:developer|devops) \(AI agent\)/.test(line.trim())) {
        contentEnd = next;
        break;
      }
    }
    let end = contentEnd;
    // The block starts at the heading; its divider and blank lines stay outside.
    while (end > index + 1 && lines[end - 1]!.trim() === "") end -= 1;
    if (end > index + 1 && /^(?:-{3,}|\*{3,}|_{3,})$/.test(lines[end - 1]!.trim())) {
      end -= 1;
      while (end > index + 1 && lines[end - 1]!.trim() === "") end -= 1;
    }
    blocks.push({ name, level, start: index, end, contentEnd: end });
    index = end - 1;
  }
  return blocks;
}

function renderEnvironmentEntry(entry: EnvironmentEntry): string[] {
  const lines: string[] = [`### ${entry.name} (${entry.type})`];
  if (entry.description) lines.push("", entry.description.trim());
  if (entry.address || entry.account) {
    lines.push("", "#### Connection", "");
    if (entry.address) lines.push(`Address: ${entry.address}`);
    if (entry.account) lines.push(`Account: ${entry.account}`);
    const command = environmentConnection(entry);
    if (command !== "local") lines.push(`Connect: ${command}`);
  }
  if (entry.notes) lines.push("", "#### Notes", "", entry.notes.trim());
  return lines;
}

/**
 * Add or replace one environment entry, leaving the rest of the record body as
 * it is — its header, other entries, dividers and signature all survive.
 */
export function upsertEnvironmentEntry(body: string, entry: EnvironmentEntry): string {
  const lines = body.split(/\r?\n/);
  const blocks = environmentBlocks(lines);
  const existing = blocks.find((block) => block.name === entry.name);
  const rendered = renderEnvironmentEntry(entry);
  if (existing) {
    return [
      ...lines.slice(0, existing.start),
      ...rendered,
      ...lines.slice(existing.end),
    ].join("\n");
  }
  if (blocks.length > 0) {
    const last = blocks[blocks.length - 1]!;
    return [
      ...lines.slice(0, last.end),
      "",
      "---",
      "",
      ...rendered,
      ...lines.slice(last.end),
    ].join("\n");
  }
  const signature = lines.findIndex((line) => /^— (?:developer|devops) \(AI agent\)/.test(line.trim()));
  if (signature >= 0) {
    return [...lines.slice(0, signature), ...rendered, "", ...lines.slice(signature)].join("\n");
  }
  return [...lines, "", ...rendered].join("\n");
}

/** Remove one environment entry and its divider, leaving the rest intact. */
export function removeEnvironmentEntry(body: string, name: string): string {
  const lines = body.split(/\r?\n/);
  const block = environmentBlocks(lines).find((candidate) => candidate.name === name);
  if (!block) return body;
  const before = lines.slice(0, block.start);
  while (before.length > 0 && before[before.length - 1]!.trim() === "") before.pop();
  if (before.length > 0 && /^(?:-{3,}|\*{3,}|_{3,})$/.test(before[before.length - 1]!.trim())) {
    before.pop();
    while (before.length > 0 && before[before.length - 1]!.trim() === "") before.pop();
  }
  let after = lines.slice(block.end);
  while (after.length > 0 && after[0]!.trim() === "") after.shift();
  if (after.length > 0 && /^(?:-{3,}|\*{3,}|_{3,})$/.test(after[0]!.trim())) {
    after.shift();
    while (after.length > 0 && after[0]!.trim() === "") after.shift();
  }
  const joined = [...before, "", ...after].join("\n");
  return joined.replace(/\n{3,}/g, "\n\n");
}

export function renderEnvironmentRecord(record: EnvironmentRecord): string {
  // A `---` rule after each environment block — never after the last one.
  return record.environments.map((entry) => renderEnvironmentEntry(entry).join("\n")).join("\n\n---\n\n");
}

// ---------------------------------------------------------------------------
// Draft conversations: one message per section — a `### <date> — <author>`
// heading, the body, the usual signature line, and a `---` divider between
// messages.
// ---------------------------------------------------------------------------

export interface DraftMessage {
  /** The section heading date as written, e.g. "2026-12-29". */
  date: string;
  /** The login that wrote the section. */
  author: string;
  /** The message text, without the heading or the signature line. */
  body: string;
  /** The signature line this section carries, e.g. `— devops (AI agent) · login`. */
  signature?: string | undefined;
}

/** `### 2026-12-29 — devops-account` (also accepts a plain `### <author>` without a date). */
const DRAFT_HEADING = /^###\s+(\d{4}-\d{2}-\d{2})\s+[—–-]\s+(\S+)\s*$/;

/** The last line of a message body: `— <role> (AI agent) · <login>`. */
const DRAFT_SIGNATURE = /^— (?:developer|devops) \(AI agent\)(?: · \S+)?$/;

export function parseDraftMessages(body: string): DraftMessage[] {
  const lines = body.split(/\r?\n/);
  const messages: DraftMessage[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = DRAFT_HEADING.exec(lines[index]!.trim());
    if (!match) continue;
    const inner: string[] = [];
    let end = lines.length;
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next]!;
      if (DRAFT_HEADING.test(line.trim())) {
        end = next;
        break;
      }
      inner.push(line);
    }
    const trimTail = (): void => {
      while (inner.length > 0 && inner[inner.length - 1]!.trim() === "") inner.pop();
      // A `---` divider separates messages — it belongs between sections, not to one.
      if (inner.length > 0 && /^(?:-{3,}|\*{3,}|_{3,})$/.test(inner[inner.length - 1]!.trim())) {
        inner.pop();
        while (inner.length > 0 && inner[inner.length - 1]!.trim() === "") inner.pop();
      }
    };
    trimTail();
    // The section's signature line: kept with the section, not with its text.
    let signature: string | undefined;
    if (inner.length > 0 && DRAFT_SIGNATURE.test(inner[inner.length - 1]!.trim())) {
      signature = inner.pop()!.trim();
      trimTail();
    }
    while (inner.length > 0 && inner[0]!.trim() === "") inner.shift();
    messages.push({
      date: match[1]!,
      author: match[2]!,
      body: inner.join("\n"),
      ...(signature ? { signature } : {}),
    });
    index = end - 1;
  }
  return messages;
}

export function renderDraftMessages(messages: DraftMessage[]): string {
  const blocks = messages.map((message) => {
    const lines: string[] = [`### ${message.date} — ${message.author}`, "", message.body.trim()];
    if (message.signature) lines.push("", message.signature);
    return lines.join("\n");
  });
  return blocks.join("\n\n---\n\n");
}

/**
 * Append one message to a draft body. An existing body that carries no
 * `### <date> — <author>` heading at all is treated as the draft's first
 * message and kept as one section, dated the day it was read, by its creator.
 */
export function appendDraftMessage(
  body: string,
  message: DraftMessage,
  fallbackAuthor?: string | null,
): DraftMessage[] {
  const existing = parseDraftMessages(body);
  const legacy = existing.length === 0 && body.trim() !== "";
  if (legacy) {
    const legacyLines = body.trim().split(/\r?\n/);
    let legacySignature: string | undefined;
    if (legacyLines.length > 0 && DRAFT_SIGNATURE.test(legacyLines[legacyLines.length - 1]!.trim())) {
      legacySignature = legacyLines.pop()!.trim();
      while (legacyLines.length > 0 && legacyLines[legacyLines.length - 1]!.trim() === "") legacyLines.pop();
    }
    return [
      {
        date: message.date,
        author: fallbackAuthor ?? "unknown",
        body: legacyLines.join("\n"),
        ...(legacySignature ? { signature: legacySignature } : {}),
      },
      message,
    ];
  }
  return [...existing, message];
}

/** Replace one section's body; the author, date and signature of the section are kept. */
export function replaceDraftMessage(messages: DraftMessage[], index: number, body: string): DraftMessage[] {
  return messages.map((message, position) => (position === index ? { ...message, body: body.trim() } : message));
}
