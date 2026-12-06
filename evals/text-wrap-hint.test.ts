// The durable check of the text-wrap hint (FR-80, FR-82, crit-9bo). A work order whose finding is
// one word alone on the last line of body text suggests `text-wrap: pretty` on that element only,
// and one whose finding is a multi-line heading with uneven lines suggests `text-wrap: balance` on
// that element only, with the crit-y75 limits. The `fix_direction` bullet of agents/work-order.md
// is the one statement of the hint and its limits, in Benjamin Jackson's words (G-4); the crit-loop
// skill points to it, and no fenced prompt block restates it. The uneven-heading finding has its
// own GUIDELINES.md entry that cites Common sense with a reason (FR-45). It reads files only.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** The repository root, one folder above evals/. */
const REPOSITORY_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Reads a file of the repository as text. */
function readRepositoryFile(...segments: string[]): string {
  return readFileSync(join(REPOSITORY_ROOT, ...segments), "utf8");
}

/** Returns the text inside each fenced block of `text`, one string per block. */
function textInsideEachFence(text: string): string[] {
  const lines = text.split("\n");
  const isFence = (line: string) => line.trimStart().startsWith("```");
  const blocks: string[] = [];
  let index = 0;
  while (index < lines.length) {
    if (!isFence(lines[index] ?? "")) {
      index += 1;
      continue;
    }
    let closing = index + 1;
    while (closing < lines.length && !isFence(lines[closing] ?? "")) {
      closing += 1;
    }
    blocks.push(lines.slice(index + 1, closing).join("\n"));
    index = closing + 1;
  }
  return blocks;
}

/** Counts how many times `phrase` occurs in `text`. */
function countOccurrences(text: string, phrase: string): number {
  return text.split(phrase).length - 1;
}

/** Returns the part of `text` from the first `start` up to the next `end` after it. */
function sliceBetween(text: string, start: string, end: string): string {
  const begin = text.indexOf(start);
  expect(begin).toBeGreaterThan(-1);
  const finish = text.indexOf(end, begin + start.length);
  expect(finish).toBeGreaterThan(begin);
  return text.slice(begin, finish);
}

/** Returns the table row of `docs/PRD.md` whose first cell is `id`. */
function prdRow(id: string): string {
  const prd = readRepositoryFile("docs", "PRD.md");
  const row = prd.split("\n").find((line) => line.startsWith(`| ${id} |`));
  expect(row).toBeDefined();
  return row ?? "";
}

/** The skill files that an agent or the main thread reads, by path from the repository root. */
const SKILL_FILES = [
  ["plugin", "skills", "design-critic", "agents", "work-order.md"],
  ["plugin", "skills", "design-critic", "agents", "critic.md"],
  ["plugin", "skills", "design-critic", "agents", "recheck.md"],
  ["plugin", "skills", "design-critic", "agents", "set-critic.md"],
  ["plugin", "skills", "design-critic", "agents", "go-further.md"],
  ["plugin", "skills", "design-critic", "agents", "picker.md"],
  ["plugin", "skills", "design-critic", "SKILL.md"],
  ["plugin", "skills", "crit-loop", "SKILL.md"],
];

/** The first words of the work-order bullet that states the hint. */
const BULLET_START =
  "- **fix_direction** for a short last line or an uneven heading";

/** Benjamin Jackson's sentence of 2026-12-06, quoted verbatim (G-4). */
const HINT_SENTENCE =
  "`text-wrap: balance` evens out line lengths for short text like headings, while `text-wrap: pretty` prevents orphaned single words at the end of longer paragraphs.";

describe("the text-wrap hint of the work order", () => {
  const workOrder = readRepositoryFile(...(SKILL_FILES[0] ?? []));
  const bullet = sliceBetween(workOrder, BULLET_START, "\n- **");

  it("the work-order bullet holds the hint and the crit-y75 limits", () => {
    for (const phrase of [
      HINT_SENTENCE,
      "sets `text-wrap: pretty` on that element only",
      "sets `text-wrap: balance` on that element only",
      "a selector that other elements share",
      "never remove or override a `text-wrap: balance` or `text-wrap: pretty`",
      "use only a width or a non-breaking space",
      "This bullet is the one statement of the text-wrap hint",
    ]) {
      expect(bullet).toContain(phrase);
    }
  });

  it("states the hint and each limit once across the skill files", () => {
    const allText = SKILL_FILES.map((segments) =>
      readRepositoryFile(...segments),
    ).join("\n");
    for (const phrase of [
      "evens out line lengths",
      "a selector that other elements share",
      "use only a width or a non-breaking space",
    ]) {
      expect(countOccurrences(allText, phrase)).toBe(1);
      expect(bullet).toContain(phrase);
    }
  });

  it("the crit-loop skill points to the bullet and no longer restates it", () => {
    const loop = readRepositoryFile(
      "plugin",
      "skills",
      "crit-loop",
      "SKILL.md",
    );
    expect(loop).toContain(
      "The `fix_direction` bullet for a short last line or an uneven heading in `<design-critic folder>/agents/work-order.md` is the one statement",
    );
    expect(loop).not.toContain("Never set `text-wrap`");
  });

  it("no fenced block of the skill files holds the hint", () => {
    for (const segments of SKILL_FILES) {
      for (const block of textInsideEachFence(
        readRepositoryFile(...segments),
      )) {
        expect(block).not.toContain("text-wrap");
      }
    }
  });
});

describe("the uneven-heading guideline", () => {
  it("has a Typography entry that cites Common sense with a reason", () => {
    const guidelines = readRepositoryFile("GUIDELINES.md");
    const typography = sliceBetween(
      guidelines,
      "## Typography, legibility, and readability",
      "\n## ",
    );
    const entry = sliceBetween(
      typography,
      "### Even lines in a multi-line heading",
      "\n\n",
    );
    expect(entry).toContain("- **Rule:** ");
    expect(entry).toContain("- **Source:** Common sense. Reason: ");
  });

  it("the checklist names the entry", () => {
    const checklist = readRepositoryFile(
      "plugin",
      "skills",
      "design-critic",
      "checklist.yaml",
    );
    expect(checklist).toContain("- Even lines in a multi-line heading");
  });
});

describe("the PRD rows", () => {
  it("FR-80 states the hint and FR-82 records the change", () => {
    const fr80 = prdRow("FR-80");
    for (const phrase of [
      "crit-9bo",
      "`text-wrap: pretty`",
      "`text-wrap: balance`",
    ]) {
      expect(fr80).toContain(phrase);
    }
    expect(prdRow("FR-82")).toContain("crit-9bo");
  });
});
