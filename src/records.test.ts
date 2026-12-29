import { describe, expect, it } from "vitest";
import {
  appendDraftMessage,
  applyAutoCloseLines,
  bodyChecklistComplete,
  environmentConnection,
  parseDraftMessages,
  parseEnvironmentRecord,
  parseScratchpad,
  removeEnvironmentEntry,
  renderDraftMessages,
  renderEnvironmentRecord,
  renderScratchpad,
  replaceDraftMessage,
  scratchpadCardNumbers,
  upsertEnvironmentEntry,
} from "./records.js";

describe("scratchpad record", () => {
  it("parses per-card entries with their checklist", () => {
    const body = `# Card #7 — Fix the pricing text

## Checklist

- [x] done item
- [ ] owed item

# Card #11 — Analytics

## Checklist

- [ ] answer on the card
`;
    const cards = parseScratchpad(body);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({ card: 7, title: "Fix the pricing text" });
    expect(cards[0]?.checklist).toEqual([
      { text: "done item", checked: true },
      { text: "owed item", checked: false },
    ]);
    expect(cards[1]?.card).toBe(11);
  });

  it("renders the canonical pad shape with a divider between cards and round-trips", () => {
    const cards = [
      { card: 11, title: "", checklist: [{ text: "answer", checked: false }] },
      {
        card: 7,
        title: "",
        checklist: [{ text: "done", checked: true }, { text: "owed", checked: false }],
      },
    ];
    const body = renderScratchpad(cards);
    expect(body).not.toContain("## Checklist");
    expect(body.startsWith("### Card #7")).toBe(true);
    expect(body).toContain("- [x] done");
    expect(body).not.toContain("#### Notes");
    expect(body).not.toContain("# Card #7 — Pricing");
    expect(body.match(/^---$/gm)).toHaveLength(1);
    expect(body.endsWith("---")).toBe(false);
    expect(parseScratchpad(body)).toEqual([
      { ...cards[1]! },
      { ...cards[0]! },
    ]);
  });

  it("reads the real pad shape: ## Checklist, ### Card #N, plain items", () => {
    const body = `## Checklist

### Card #7

- [x] done item
- [ ] owed item

### Card #11

- [ ] answer\n`;
    const cards = parseScratchpad(body);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toEqual({
      card: 7,
      title: "",
      checklist: [
        { text: "done item", checked: true },
        { text: "owed item", checked: false },
      ],
    });
  });

  it("reads the old per-card ## Checklist shape too", () => {
    const body = `# Card #7 — Fix the pricing text

## Checklist

- [ ] owed item\n`;
    const cards = parseScratchpad(body);
    expect(cards[0]).toMatchObject({ card: 7, title: "Fix the pricing text" });
    expect(cards[0]?.checklist).toEqual([{ text: "owed item", checked: false }]);
  });

  it("finds card numbers in both the old and the new heading shapes", () => {
    const old = "## Checklist\n\n### Card #4\n\n- [ ] owed";
    const neu = "# Card #4 — Title\n\n## Checklist\n\n- [ ] owed";
    expect([...scratchpadCardNumbers(old)]).toEqual([4]);
    expect([...scratchpadCardNumbers(neu)]).toEqual([4]);
  });
});

describe("environment record", () => {
  it("parses an entry: ### name, description, #### Connection, #### Notes", () => {
    const body = `### srv2207039 (prod)

production host; serves the public sites

#### Connection

Address: 72.62.193.128
Account: admin

#### Notes

checkout at /srv/containers/webhosting/sites

---

### statusok-local (dev)

local dev machine; checks only

#### Connection

Address: local
Account: irony
`;
    const record = parseEnvironmentRecord(body);
    expect(record.environments).toHaveLength(2);
    expect(record.environments[0]).toMatchObject({
      name: "srv2207039",
      type: "prod",
      description: "production host; serves the public sites",
      address: "72.62.193.128",
      account: "admin",
      notes: "checkout at /srv/containers/webhosting/sites",
    });
    expect(record.environments[1]).toMatchObject({
      name: "statusok-local",
      description: "local dev machine; checks only",
      type: "dev",
      address: "local",
    });
  });

  it("derives the ssh command from address and account", () => {
    expect(environmentConnection({ name: "a", description: "d", address: "local" })).toBe("local");
    expect(environmentConnection({ name: "a", description: "d" })).toBe("local");
    expect(environmentConnection({ name: "a", description: "d", address: "72.62.193.128", account: "admin" })).toBe(
      "ssh admin@72.62.193.128",
    );
    expect(environmentConnection({ name: "a", description: "d", address: "some.host" })).toBe("ssh some.host");
  });

  it("renders and round-trips", () => {
    const record = {
      environments: [
        {
          name: "env-1",
          description: "pre-release checks",
          type: "dev",
          address: "203.0.113.10",
          account: "admin",
          notes: "checkout at /srv/app",
        },
      ],
    };
    const body = renderEnvironmentRecord(record);
    expect(body).toContain("### env-1 (dev)\n\npre-release checks");
    expect(body).toContain("#### Connection\n\nAddress: 203.0.113.10\nAccount: admin\nConnect: ssh admin@203.0.113.10");
    expect(body).toContain("#### Notes\n\ncheckout at /srv/app");
    const back = parseEnvironmentRecord(body);
    expect(back.environments[0]).toMatchObject({
      name: "env-1",
      description: "pre-release checks",
      address: "203.0.113.10",
      account: "admin",
      notes: "checkout at /srv/app",
    });
  });
});

describe("environment record separators", () => {
  it("puts one `---` divider after each environment block, none after the last", () => {
    const record = {
      environments: [
        { name: "a", description: "first", type: "dev" as const, address: "local", account: "irony" },
        { name: "b", description: "second", type: "prod" as const, address: "203.0.113.10", account: "admin" },
        { name: "c", description: "third", type: "staging" as const, address: "local", account: "irony" },
      ],
    };
    const body = renderEnvironmentRecord(record);
    expect(body.match(/^---$/gm)).toHaveLength(2);
    expect(body.endsWith("---")).toBe(false);
    const back = parseEnvironmentRecord(body);
    expect(back.environments).toHaveLength(3);
  });
});

describe("environment record in-place writes", () => {
  it("adds an entry next to the runbook without touching its sections", () => {
    const body = `devops environment — standing project runbook, not tasks or activity.

## Project
Repository: https://example.test/repo

## Production
URL: https://example.test

— devops (AI agent) · ground-creative
`;
    const next = upsertEnvironmentEntry(body, {
      name: "demo-prod-1",
      description: "serves the public site",
      type: "prod",
      address: "203.0.113.10",
      account: "admin",
    });
    expect(next).toContain("## Project");
    expect(next).toContain("## Production");
    expect(next).toContain("### demo-prod-1 (prod)");
    expect(next).toContain("— devops (AI agent) · ground-creative");
  });

  it("replaces one typed entry and leaves the runbook and other entries alone", () => {
    const body = `## Production
runbook text

### a (prod)

first

#### Connection

Address: 203.0.113.10
Account: admin

---

### b (dev)

second

#### Connection

Address: local
Account: irony
`;
    const next = upsertEnvironmentEntry(body, {
      name: "a",
      description: "first updated",
      type: "prod",
      address: "203.0.113.11",
      account: "admin",
    });
    expect(next).toContain("## Production\nrunbook text");
    expect(next).toContain("first updated");
    expect(next).toContain("### b (dev)");
    expect(next).toContain("second");
  });

  it("removes one typed entry with its divider and leaves the rest", () => {
    const body = `## Project
x

### a (prod)

first

---

### b (dev)

second
`;
    const next = removeEnvironmentEntry(body, "a");
    expect(next).not.toContain("### a (prod)");
    expect(next).toContain("## Project");
    expect(next).toContain("### b (dev)");
  });
});

describe("environment connection connect line", () => {
  it("renders Connect for ssh, omits it for local, and never stores Connect", () => {
    const body = renderEnvironmentRecord({
      environments: [
        { name: "l", description: "local", type: "dev", address: "local", account: "irony" },
        { name: "r", description: "remote", type: "prod", address: "72.62.193.128", account: "admin" },
      ],
    });
    expect(body).toContain("Address: local\nAccount: irony");
    expect(body).not.toContain("Connect: local");
    expect(body).toContain("Connect: ssh admin@72.62.193.128");
    const back = parseEnvironmentRecord(body);
    expect(back.environments[0]).toMatchObject({ name: "l", address: "local", account: "irony" });
    expect(back.environments[1]).toMatchObject({ name: "r", address: "72.62.193.128", account: "admin" });
    expect(JSON.stringify(back)).not.toContain("Connect");
  });
});

describe("legacy record body", () => {
  it("ignores a legacy References block and signature lines", () => {
    const body = `## References

Repository: https://example.test/repo
Board: https://example.test/board

— devops (AI agent) · ground-creative

---

### safeschool-local-statusok-1 (dev)

local dev machine; checks only

#### Connection

Address: local
Account: irony

— devops (AI agent) · ground-creative
`;
    const record = parseEnvironmentRecord(body);
    expect(record.environments).toHaveLength(1);
    expect(record.environments[0]).toMatchObject({
      name: "safeschool-local-statusok-1",
      description: "local dev machine; checks only",
      address: "local",
      account: "irony",
    });
    expect(JSON.stringify(record)).not.toContain("References");
    expect(JSON.stringify(record)).not.toContain("AI agent");
  });
});

describe("environment type", () => {
  it("accepts only dev, staging or prod and rejects anything else", () => {
    const ok = parseEnvironmentRecord("### a (staging)\n\nd\n\n#### Connection\n\nAddress: local\nAccount: irony");
    expect(ok.environments[0]?.type).toBe("staging");
    // An untyped heading is a runbook section, not an MCP-managed entry.
    const bad = parseEnvironmentRecord("### a (banana)\n\nd\n\n#### Connection\n\nAddress: local\nAccount: irony");
    expect(bad.environments).toHaveLength(0);
  });

  it("renders the type in the environment heading, not as a Connection line", () => {
    const body = renderEnvironmentRecord({
      environments: [{ name: "a", description: "d", type: "prod", address: "203.0.113.10", account: "admin" }],
    });
    expect(body).toContain("### a (prod)");
    expect(body).not.toContain("Type: prod");
    expect(body).toContain("#### Connection\n\nAddress: 203.0.113.10\nAccount: admin");
  });
});

describe("auto-close line", () => {
  it("adds one line per card, last, unchecked until the card is final", () => {
    const body = "## Checklist\n\n### Card #7\n\n- [ ] owed\n\n---\n\n### Card #9\n\n- [ ] owed on nine";
    const out = applyAutoCloseLines(body, (card) => card === 9);
    expect(out.match(/closes automatically/g)).toHaveLength(2);
    expect(out).toContain("- [ ] Card #7 closes automatically when the card is Done or Production");
    expect(out).toContain("- [x] Card #9 closes automatically when the card is Done or Production");
    // The line sits last in each card section.
    expect(out.indexOf("Card #7 closes automatically")).toBeGreaterThan(out.indexOf("- [ ] owed"));
  });

  it("replaces a caller-written copy instead of duplicating it", () => {
    const body =
      "## Checklist\n\n### Card #7\n\n- [x] Card #7 closes automatically when the card is Done or Production\n- [ ] owed";
    const out = applyAutoCloseLines(body, () => false);
    expect(out.match(/closes automatically/g)).toHaveLength(1);
    expect(out).toContain("- [ ] Card #7 closes automatically when the card is Done or Production");
  });

  it("pad completion follows only the auto-close line, not the caller's items", () => {
    const allChecked = "## Checklist\n\n### Card #7\n\n- [x] owed";
    expect(bodyChecklistComplete(allChecked)).toBe(false);
    const withLine = "## Checklist\n\n### Card #7\n\n- [ ] owed\n\n- [x] Card #7 closes automatically when the card is Done or Production";
    expect(bodyChecklistComplete(withLine)).toBe(true);
  });
});

describe("draft conversation sections", () => {
  it("parses dated, authored sections", () => {
    const body =
      "### 2026-12-28 — dev-account\n\nFirst question.\n\n### 2026-12-29 — devops-account\n\nAnswer here.";
    expect(parseDraftMessages(body)).toEqual([
      { date: "2026-12-28", author: "dev-account", body: "First question." },
      { date: "2026-12-29", author: "devops-account", body: "Answer here." },
    ]);
  });

  it("drops a trailing signature line inside a section and keeps it on the section", () => {
    const body = "### 2026-12-28 — dev-account\n\nQuestion.\n\n— developer (AI agent) · dev-account";
    expect(parseDraftMessages(body)[0]).toEqual({
      date: "2026-12-28",
      author: "dev-account",
      body: "Question.",
      signature: "— developer (AI agent) · dev-account",
    });
  });

  it("renders sections with a signature line and a divider between messages, and round-trips", () => {
    const messages = [
      { date: "2026-12-28", author: "dev-account", body: "Question.", signature: "— developer (AI agent) · dev-account" },
      { date: "2026-12-29", author: "devops-account", body: "Answer.", signature: "— devops (AI agent) · devops-account" },
    ];
    const rendered = renderDraftMessages(messages);
    expect(rendered).toBe(
      "### 2026-12-28 — dev-account\n\nQuestion.\n\n— developer (AI agent) · dev-account\n\n---\n\n### 2026-12-29 — devops-account\n\nAnswer.\n\n— devops (AI agent) · devops-account",
    );
    expect(parseDraftMessages(rendered)).toEqual(messages);
  });

  it("does not put a divider after the last message", () => {
    const body = renderDraftMessages([
      { date: "2026-12-28", author: "dev-account", body: "Only one.", signature: "— developer (AI agent) · dev-account" },
    ]);
    expect(body).not.toContain("---");
  });

  it("appends to existing sections, and turns a legacy body into the first section", () => {
    const newMessage = { date: "2026-12-29", author: "devops-account", body: "Reply." };
    const withSections = appendDraftMessage("### 2026-12-28 — dev-account\n\nQuestion.", newMessage);
    expect(withSections).toHaveLength(2);

    const legacy = appendDraftMessage("Just one block.", newMessage, "dev-account");
    expect(legacy).toEqual([
      { date: "2026-12-29", author: "dev-account", body: "Just one block." },
      newMessage,
    ]);

    const signedLegacy = appendDraftMessage(
      "Old text.\n\n— devops (AI agent) · devops-account",
      newMessage,
      "devops-account",
    );
    expect(signedLegacy[0]).toEqual({
      date: "2026-12-29",
      author: "devops-account",
      body: "Old text.",
      signature: "— devops (AI agent) · devops-account",
    });
  });

  it("replaces one section's body while keeping its date and author", () => {
    const messages = [
      { date: "2026-12-28", author: "dev-account", body: "Wrong." },
      { date: "2026-12-29", author: "devops-account", body: "Answer." },
    ];
    expect(replaceDraftMessage(messages, 0, "Fixed.")[0]).toEqual({
      date: "2026-12-28",
      author: "dev-account",
      body: "Fixed.",
    });
    expect(replaceDraftMessage(messages, 0, "Fixed.")[1]).toEqual(messages[1]);
  });
});
