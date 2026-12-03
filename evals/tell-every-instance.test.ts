// The durable check of the every-instance rule for template tells (FR-86, crit-z1k). It reads the
// agent files and docs/PRD.md and runs nothing. It checks that agents/critic.md states the rule
// once, in its template-tell bullet; that agents/recheck.md keeps a tell finding open while any
// instance is left and closes it only when none is, whatever the target says; that
// agents/work-order.md sets the target to cover every place; that both point to the critic's
// bullet; and that the FR-86 row records the ruling.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** The repository root, one folder above evals/. */
const REPOSITORY_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** The folder of the design-critic agent files, from the repository root. */
const AGENTS_FOLDER = "plugin/skills/design-critic/agents";

/** The bullet of agents/critic.md that holds the rule, by its opening words. */
const CRITIC_BULLET_START = "- **A template tell is a finding, never credit.**";

/** Reads a file of the repository as text. */
function readRepositoryFile(path: string): string {
  return readFileSync(join(REPOSITORY_ROOT, path), "utf8");
}

/** Returns the one line of a text that starts with the given words, trimmed of leading spaces. */
function lineStartingWith(text: string, start: string): string {
  const matches = text
    .split("\n")
    .map((line) => line.trimStart())
    .filter((line) => line.startsWith(start));
  expect(matches, `expected one line starting with ${start}`).toHaveLength(1);
  return matches[0] ?? "";
}

describe("the every-instance rule for template tells (FR-86, crit-z1k)", () => {
  const critic = readRepositoryFile(`${AGENTS_FOLDER}/critic.md`);
  const recheck = readRepositoryFile(`${AGENTS_FOLDER}/recheck.md`);
  const workOrder = readRepositoryFile(`${AGENTS_FOLDER}/work-order.md`);

  it("states the rule once, in the template-tell bullet of critic.md", () => {
    const bullet = lineStartingWith(critic, CRITIC_BULLET_START);
    expect(bullet).toContain("name every place the piece uses it");
    expect(bullet).toContain("take it out of each one");
    expect(bullet).toContain("Never fix only some of them");
    expect(bullet).toContain(
      "This bullet is the one statement of the every-instance rule",
    );
    expect(critic.split("every-instance rule").length - 1).toBe(1);
  });

  it("closes a tell finding in recheck.md only when no instance is left", () => {
    const closed = lineStartingWith(recheck, "- **closed** when");
    expect(closed).toContain(
      "closed only when no instance of that tell is left anywhere on the after image, whatever its `target` says",
    );
    expect(closed).toContain(
      '"A template tell is a finding, never credit" bullet in `agents/critic.md`',
    );
    const open = lineStartingWith(recheck, "- **open** when");
    expect(open).toContain(
      "stays open while any instance of that tell is left on the after image",
    );
    expect(open).toContain("name each place where it is left");
    expect(open).toContain("settles that instance only");
  });

  it("sets the work-order target of a tell to cover every place", () => {
    const target = lineStartingWith(
      workOrder,
      "- **target** for a template tell:",
    );
    expect(target).toContain("no instance of the tell left anywhere");
    expect(target).toContain("the target still covers every place");
    expect(target).toContain(
      '"A template tell is a finding, never credit" bullet in `agents/critic.md`',
    );
  });

  it("states the rule in no fenced prompt block", () => {
    for (const text of [critic, recheck, workOrder]) {
      const fencedBlocks = text.split("```").filter((_, index) => index % 2);
      for (const block of fencedBlocks) {
        expect(block).not.toContain("every-instance");
        expect(block).not.toContain("instance of that tell");
      }
    }
  });

  it("records the ruling in the FR-86 row of the PRD", () => {
    const row = lineStartingWith(readRepositoryFile("docs/PRD.md"), "| FR-86");
    expect(row).toContain("Changed 2026-12-03 by Benjamin Jackson (crit-z1k)");
    expect(row).toContain("fixed only when every instance of it is gone");
    expect(row).toContain("Reconsider when: a tell turns out to be acceptable");
  });
});
