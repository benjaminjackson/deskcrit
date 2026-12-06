// The durable check of the before-after skill's script and template (FR-89) and of the loop
// outcome schema (FR-82). It runs plugin/skills/before-after/scripts/before-after.mjs as a child
// process on the fixture folders in evals/before-after/: a single page at two viewports, a deck
// with a cut and a new slide, and two folders of images. Each fixture outcome.json is validated
// against schemas/loop-outcome.schema.json, and each file in evals/before-after/bad-outcomes/
// breaks one rule, so both the schema and the script must refuse it. Each file in
// evals/before-after/script-only-refusals/ breaks a rule that only the script holds, so the schema
// accepts it and the script refuses it (crit-7yt). The fixture facts.json files
// hold only the viewport names and screenshots, the only fields the script reads.

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

const REPOSITORY_ROOT = join(import.meta.dirname, "..");
const SKILL_FOLDER = join(REPOSITORY_ROOT, "plugin", "skills", "before-after");
const SCRIPT = join(SKILL_FOLDER, "scripts", "before-after.mjs");
const FIXTURES = join(REPOSITORY_ROOT, "evals", "before-after");

// strictRequired is off because the schema's if/then rules name fields in "required" that the
// properties of the finding define one level up, which Ajv's strict mode does not look at.
const validateOutcome = new Ajv2020({
  strict: true,
  strictRequired: false,
  allowUnionTypes: true,
}).compile(
  JSON.parse(
    readFileSync(
      join(REPOSITORY_ROOT, "schemas", "loop-outcome.schema.json"),
      "utf8",
    ),
  ),
);

/** Returns a new empty folder in the system temp folder for one test. */
function newFolder(): string {
  return mkdtempSync(join(tmpdir(), "before-after-test-"));
}

/** Runs the script as a child process in a working directory, and returns its exit code and output lines. */
function runScript(commandArguments: string[], workingDirectory?: string) {
  const result = spawnSync(process.execPath, [SCRIPT, ...commandArguments], {
    encoding: "utf8",
    cwd: workingDirectory ?? newFolder(),
    env: { PATH: process.env.PATH ?? "" },
  });
  return {
    status: result.status,
    lines: `${result.stdout}${result.stderr}`
      .split("\n")
      .filter((line) => line !== ""),
  };
}

/** The page data, as the script inlines it in the template. */
type PageData = {
  title: string;
  subtitle: string;
  kind: string;
  counts: { before: number; after: number; noun: string } | null;
  changes: number | null;
  pairs: {
    id: string;
    title: string;
    label: string;
    viewports: {
      name: string;
      before: { src: string; width: number; height: number } | null;
      after: { src: string; width: number; height: number } | null;
    }[];
    changed: { title: string; change: string; new_problem: string | null }[];
    kept: { title: string; reason: string }[];
    open: { title: string; worse: boolean }[];
  }[];
};

/** Reads the data that the script inlined in index.html. */
function readPageData(outputFolder: string): PageData {
  const html = readFileSync(join(outputFolder, "index.html"), "utf8");
  const match =
    /<script type="application\/json" id="data">([^<]*)<\/script>/.exec(html);
  expect(match, "index.html holds the data element").not.toBeNull();
  return JSON.parse(match?.[1] ?? "");
}

/** Lists every file under a folder, as paths relative to it, sorted. */
function listFiles(folder: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(folder, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isFile()) {
      files.push(join(entry.parentPath, entry.name).slice(folder.length + 1));
    }
  }
  return files.sort();
}

/** Copies a fixture loop folder into a new temp folder, so a test can change it. */
function copyFixture(name: string): string {
  const copy = join(newFolder(), name);
  cpSync(join(FIXTURES, name), copy, { recursive: true });
  return copy;
}

describe("the fixture outcomes", () => {
  for (const name of ["single-page", "deck"]) {
    it(`validates against the schema: ${name}`, () => {
      const outcome = JSON.parse(
        readFileSync(join(FIXTURES, name, "outcome.json"), "utf8"),
      );
      expect(
        validateOutcome(outcome),
        JSON.stringify(validateOutcome.errors),
      ).toBe(true);
    });
  }

  // The text that the script's refusal line must hold for each bad file, so each file is refused
  // for its own rule and not for another one.
  const EXPECTED_REFUSALS: Record<string, string> = {
    "bad-id.json": "findings[0].id",
    "closed-without-change.json": "findings[0].change",
    "last-round-zero.json": "last_round",
    "missing-stop-rule.json": "stop_rule",
    "new-problem-missing.json": "findings[0].new_problem",
    "skipped-without-reason.json": "findings[0].skip_reason",
    "slide-and-slide-before.json": "both slide and slide_before",
    "slides-both-null.json": "slides[1] has both before and after null",
    "unknown-field.json": "unknown field rounds",
    "unknown-status.json": "findings[0].status",
  };
  const badFiles = readdirSync(join(FIXTURES, "bad-outcomes")).sort();
  it("has an expected refusal for every bad outcome", () => {
    expect(badFiles).toEqual(Object.keys(EXPECTED_REFUSALS).sort());
  });
  for (const fileName of badFiles) {
    it(`the schema and the script both refuse ${fileName}`, () => {
      const text = readFileSync(
        join(FIXTURES, "bad-outcomes", fileName),
        "utf8",
      );
      expect(validateOutcome(JSON.parse(text))).toBe(false);
      const loop = copyFixture("single-page");
      writeFileSync(join(loop, "outcome.json"), text);
      const result = runScript([
        "--loop",
        loop,
        "--out",
        join(newFolder(), "out"),
      ]);
      expect(result.status).toBe(2);
      expect(result.lines).toHaveLength(1);
      expect(result.lines[0]).toContain("outcome.json");
      expect(result.lines[0]).toContain(EXPECTED_REFUSALS[fileName]);
    });
  }

  it("accepts the stop on an error", () => {
    const loop = copyFixture("single-page");
    const outcome = JSON.parse(
      readFileSync(join(loop, "outcome.json"), "utf8"),
    );
    outcome.stop_rule = "stopped_on_error";
    expect(validateOutcome(outcome)).toBe(true);
    writeFileSync(join(loop, "outcome.json"), JSON.stringify(outcome));
    const out = join(newFolder(), "out");
    expect(runScript(["--loop", loop, "--out", out]).status).toBe(0);
    expect(readPageData(out).subtitle).toContain("could not run");
  });

  it("accepts a stop the person asked for, with a finding still open", () => {
    const loop = copyFixture("single-page");
    const outcome = JSON.parse(
      readFileSync(join(loop, "outcome.json"), "utf8"),
    );
    outcome.stop_rule = "stopped_by_person";
    expect(
      outcome.findings.some(
        (finding: { status: string }) => finding.status === "open",
      ),
    ).toBe(true);
    expect(validateOutcome(outcome)).toBe(true);
    writeFileSync(join(loop, "outcome.json"), JSON.stringify(outcome));
    const out = join(newFolder(), "out");
    expect(runScript(["--loop", loop, "--out", out]).status).toBe(0);
    expect(readPageData(out).subtitle).toContain(
      "The loop stopped because the person asked it to stop.",
    );
  });

  it("accepts no_finding_left when the findings left are skipped or settled", () => {
    const loop = copyFixture("single-page");
    const outcome = JSON.parse(
      readFileSync(join(loop, "outcome.json"), "utf8"),
    );
    outcome.stop_rule = "no_finding_left";
    outcome.findings = outcome.findings.filter(
      (finding: { status: string }) => finding.status !== "open",
    );
    expect(validateOutcome(outcome)).toBe(true);
    writeFileSync(join(loop, "outcome.json"), JSON.stringify(outcome));
    const out = join(newFolder(), "out");
    expect(runScript(["--loop", loop, "--out", out]).status).toBe(0);
    expect(readPageData(out).subtitle).toContain("no finding was left");
  });
});

// The schema cannot hold the rule that no finding is open or worse when stop_rule is
// no_finding_left without narrowing the slow layer (AC-2), so only the script refuses these files,
// and the schema accepting them records that (crit-7yt).
describe("the outcomes that only the script refuses", () => {
  const folder = join(FIXTURES, "script-only-refusals");
  const fileName = "open-with-no-finding-left.json";
  it("has a test for every file", () => {
    expect(readdirSync(folder).sort()).toEqual([fileName]);
  });
  for (const status of ["open", "worse"]) {
    it(`the schema accepts and the script refuses ${fileName} with the finding ${status}`, () => {
      const outcome = JSON.parse(readFileSync(join(folder, fileName), "utf8"));
      outcome.findings[1].status = status;
      expect(
        validateOutcome(outcome),
        JSON.stringify(validateOutcome.errors),
      ).toBe(true);
      const loop = copyFixture("single-page");
      writeFileSync(join(loop, "outcome.json"), JSON.stringify(outcome));
      const result = runScript([
        "--loop",
        loop,
        "--out",
        join(newFolder(), "out"),
      ]);
      expect(result.status).toBe(2);
      expect(result.lines).toHaveLength(1);
      expect(result.lines[0]).toContain(
        "stop_rule is no_finding_left, but these findings are open or worse",
      );
      expect(result.lines[0]).toContain(
        `cramped-footer "The footer links touch" (${status})`,
      );
      expect(result.lines[0]).not.toContain("faint-body-copy");
    });
  }
});

describe("before-after.mjs --loop on a single page", () => {
  const out = join(newFolder(), "out");
  const result = runScript([
    "--loop",
    join(FIXTURES, "single-page"),
    "--out",
    out,
  ]);

  it("writes the page, the images of both viewports, and a copy of outcome.json", () => {
    expect(result.status).toBe(0);
    expect(listFiles(out)).toEqual([
      "img/pair-1/after-desktop.png",
      "img/pair-1/after-phone.png",
      "img/pair-1/before-desktop.png",
      "img/pair-1/before-phone.png",
      "index.html",
      "outcome.json",
    ]);
  });

  it("inlines one pair with the sizes and the three lists", () => {
    const data = readPageData(out);
    expect(data.kind).toBe("page");
    expect(data.title).toBe("Before and after");
    expect(data.subtitle).toContain("round 2");
    expect(data.changes).toBe(2);
    expect(data.pairs).toHaveLength(1);
    const pair = data.pairs[0];
    expect(pair?.viewports.map((viewport) => viewport.name)).toEqual([
      "desktop",
      "phone",
    ]);
    expect(pair?.viewports[1]?.before).toEqual({
      src: "img/pair-1/before-phone.png",
      width: 20,
      height: 42,
    });
    expect(pair?.viewports[1]?.after?.height).toBe(60);
    expect(pair?.changed.map((item) => item.title)).toEqual([
      "The body copy is faint",
      "The main button glows",
    ]);
    expect(pair?.changed[1]?.new_problem).toContain("gradient");
    expect(pair?.kept.map((item) => item.title)).toEqual([
      "The headline is vague",
      "The plan row has no units",
    ]);
    expect(pair?.kept[1]?.reason).toContain("fact");
    expect(pair?.open).toEqual([
      expect.objectContaining({
        title: "The footer links touch",
        worse: false,
      }),
    ]);
  });

  it("writes into .deskcrit/before-after/<date>-<n> when --out is not given", () => {
    const project = newFolder();
    const loop = join(FIXTURES, "single-page");
    expect(runScript(["--loop", loop], project).status).toBe(0);
    expect(
      runScript(["--loop", loop, "--title", "Home page"], project).status,
    ).toBe(0);
    const pages = readdirSync(
      join(project, ".deskcrit", "before-after"),
    ).sort();
    expect(pages).toHaveLength(2);
    expect(pages[0]).toMatch(/^\d{4}-\d{2}-\d{2}-1$/);
    expect(pages[1]).toMatch(/^\d{4}-\d{2}-\d{2}-2$/);
    const second = join(project, ".deskcrit", "before-after", pages[1] ?? "");
    expect(readPageData(second).title).toBe("Home page");
    expect(existsSync(join(second, "outcome.json"))).toBe(true);
  });
});

describe("before-after.mjs --loop on a deck", () => {
  it("pairs the slides by the slides map, with a cut and a new slide", () => {
    const out = join(newFolder(), "out");
    expect(
      runScript(["--loop", join(FIXTURES, "deck"), "--out", out]).status,
    ).toBe(0);
    const data = readPageData(out);
    expect(data.kind).toBe("deck");
    expect(data.counts).toEqual({ before: 3, after: 3, noun: "slides" });
    expect(data.pairs.map((pair) => pair.title)).toEqual([
      "Slide 1",
      "Slide 2, cut",
      "Slide 2 (was slide 3)",
      "Slide 3, new",
    ]);
    const cut = data.pairs[1]?.viewports[0];
    expect(cut?.after).toBeNull();
    expect(cut?.before?.src).toBe("img/pair-2/before-widescreen.png");
    expect(data.pairs[3]?.viewports[0]?.before).toBeNull();
    expect(data.pairs[1]?.kept.map((item) => item.title)).toEqual([
      "The slide repeats an earlier card",
    ]);
    expect(data.pairs[2]?.open).toEqual([
      expect.objectContaining({ worse: true }),
    ]);
    expect(data.pairs[3]?.open.map((item) => item.title)).toEqual([
      "The last slide is thin",
    ]);
    expect(listFiles(out)).toContain("img/pair-4/after-widescreen.png");
    expect(listFiles(out)).not.toContain("img/pair-4/before-widescreen.png");
  });

  it("refuses a deck whose slide count changed when outcome.json has no slides map", () => {
    const loop = copyFixture("deck");
    const outcome = JSON.parse(
      readFileSync(join(loop, "outcome.json"), "utf8"),
    );
    delete outcome.slides;
    writeFileSync(join(loop, "outcome.json"), JSON.stringify(outcome));
    cpSync(join(loop, "round-2", "slide-3"), join(loop, "round-2", "slide-4"), {
      recursive: true,
    });
    const result = runScript([
      "--loop",
      loop,
      "--out",
      join(newFolder(), "out"),
    ]);
    expect(result.status).toBe(2);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toContain("no slides map");
  });

  // The deck fixture cuts slide 2 and adds a new slide 3, so its count stays 3. That is why
  // crit-loop must write the slides map whenever a slide is cut, added, or moved: with the map
  // deleted, as here, the script cannot tell and pairs slide k with slide k.
  it("pairs by slide number when there is no map and the slide numbers match", () => {
    const loop = copyFixture("deck");
    const outcome = JSON.parse(
      readFileSync(join(loop, "outcome.json"), "utf8"),
    );
    delete outcome.slides;
    outcome.findings = outcome.findings.filter(
      (finding: { slide?: number }) => finding.slide !== undefined,
    );
    writeFileSync(join(loop, "outcome.json"), JSON.stringify(outcome));
    const out = join(newFolder(), "out");
    expect(runScript(["--loop", loop, "--out", out]).status).toBe(0);
    expect(readPageData(out).pairs.map((pair) => pair.title)).toEqual([
      "Slide 1",
      "Slide 2",
      "Slide 3",
    ]);
  });

  it("refuses a slides map that leaves out a slide", () => {
    const loop = copyFixture("deck");
    const outcome = JSON.parse(
      readFileSync(join(loop, "outcome.json"), "utf8"),
    );
    outcome.slides = outcome.slides.slice(0, 3);
    outcome.findings = [];
    writeFileSync(join(loop, "outcome.json"), JSON.stringify(outcome));
    const result = runScript([
      "--loop",
      loop,
      "--out",
      join(newFolder(), "out"),
    ]);
    expect(result.status).toBe(2);
    expect(result.lines[0]).toContain("exactly once");
  });
});

describe("before-after.mjs --before and --after", () => {
  it("pairs two folders by file name and writes no lists", () => {
    const out = join(newFolder(), "out");
    const result = runScript([
      "--before",
      join(FIXTURES, "images", "before"),
      "--after",
      join(FIXTURES, "images", "after"),
      "--out",
      out,
    ]);
    expect(result.status).toBe(0);
    const data = readPageData(out);
    expect(data.changes).toBeNull();
    expect(data.pairs.map((pair) => pair.title)).toEqual([
      "a",
      "b, cut",
      "c, new",
    ]);
    for (const pair of data.pairs) {
      expect(pair.changed.length + pair.kept.length + pair.open.length).toBe(0);
    }
    expect(listFiles(out)).toEqual([
      "img/pair-1/after-image.png",
      "img/pair-1/before-image.png",
      "img/pair-2/before-image.png",
      "img/pair-3/after-image.png",
      "index.html",
    ]);
  });

  it("makes one pair from two PNG files", () => {
    const out = join(newFolder(), "out");
    const images = join(FIXTURES, "images");
    expect(
      runScript([
        "--before",
        join(images, "before", "a.png"),
        "--after",
        join(images, "after", "a.png"),
        "--out",
        out,
      ]).status,
    ).toBe(0);
    expect(readPageData(out).pairs).toHaveLength(1);
  });

  it("escapes < in the data so no text closes the script element", () => {
    const out = join(newFolder(), "out");
    const images = join(FIXTURES, "images");
    const title = "</script><b>$& title";
    expect(
      runScript([
        "--before",
        join(images, "before", "a.png"),
        "--after",
        join(images, "after", "a.png"),
        "--out",
        out,
        "--title",
        title,
      ]).status,
    ).toBe(0);
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(html).not.toContain("</script><b>");
    expect(readPageData(out).title).toBe(title);
    // The Artifact tool names a published page by its <title> element.
    expect(html).toContain(
      "<title>&lt;/script&gt;&lt;b&gt;$&amp; title</title>",
    );
  });
});

describe("before-after.mjs refuses with exit 2 and one line", () => {
  const folder = newFolder();
  const images = join(FIXTURES, "images");
  const notPng = join(folder, "text.png");
  writeFileSync(notPng, "not a png");
  const full = join(folder, "full");
  mkdirSync(full);
  writeFileSync(join(full, "keep.txt"), "x");
  const roundOne = copyFixture("single-page");
  writeFileSync(
    join(roundOne, "outcome.json"),
    JSON.stringify({
      version: 1,
      stop_rule: "no_finding_left",
      last_round: 1,
      findings: [],
    }),
  );
  const missingRound = copyFixture("single-page");
  const outcome = JSON.parse(
    readFileSync(join(missingRound, "outcome.json"), "utf8"),
  );
  writeFileSync(
    join(missingRound, "outcome.json"),
    JSON.stringify({ ...outcome, last_round: 5 }),
  );
  const noOutcome = copyFixture("single-page");
  writeFileSync(join(noOutcome, "outcome.json"), "{ not json");
  const out = join(folder, "out");
  const cases: [string, string[], string][] = [
    ["no arguments", [], "usage:"],
    [
      "both modes",
      ["--loop", noOutcome, "--before", notPng, "--after", notPng],
      "usage:",
    ],
    ["--before alone", ["--before", notPng], "usage:"],
    ["an unknown flag", ["--loop", noOutcome, "--bogus", "x"], "usage:"],
    ["a flag twice", ["--loop", noOutcome, "--loop", noOutcome], "usage:"],
    [
      "a missing loop folder",
      ["--loop", join(folder, "nope"), "--out", out],
      "does not exist",
    ],
    [
      "an outcome.json that is not JSON",
      ["--loop", noOutcome, "--out", out],
      "outcome.json",
    ],
    [
      "a loop that stopped in round 1",
      ["--loop", roundOne, "--out", out],
      "round 1",
    ],
    ["a missing last round", ["--loop", missingRound, "--out", out], "round-5"],
    [
      "a non-PNG image",
      [
        "--before",
        notPng,
        "--after",
        join(images, "after", "a.png"),
        "--out",
        out,
      ],
      "not a PNG",
    ],
    [
      "a missing image",
      ["--before", join(folder, "gone.png"), "--after", notPng, "--out", out],
      "does not exist",
    ],
    [
      "a file and a folder",
      [
        "--before",
        join(images, "before", "a.png"),
        "--after",
        join(images, "after"),
        "--out",
        out,
      ],
      "two PNG files or two folders",
    ],
    [
      "an output folder that is not empty",
      ["--loop", join(FIXTURES, "single-page"), "--out", full],
      "not empty",
    ],
  ];
  for (const [label, commandArguments, expected] of cases) {
    it(label, () => {
      const result = runScript(commandArguments);
      expect(result.status).toBe(2);
      expect(result.lines).toHaveLength(1);
      expect(result.lines[0]).toContain(expected);
    });
  }
  it("writes nothing when it refuses", () => {
    expect(existsSync(out)).toBe(false);
  });
});

describe("before-after.mjs writes the page and exits 3 over the Artifact limits", () => {
  /** Writes a file that passes the PNG check, a real signature and IHDR chunk, padded to a size. */
  function writeLargePng(path: string, bytes: number) {
    const header = readFileSync(join(FIXTURES, "images", "before", "a.png"));
    const file = Buffer.alloc(bytes);
    header.copy(file, 0, 0, 33);
    writeFileSync(path, file);
  }

  it("names the image over 15 MB", () => {
    const folder = newFolder();
    const big = join(folder, "big.png");
    writeLargePng(big, 16 * 1024 * 1024);
    const result = runScript([
      "--before",
      big,
      "--after",
      join(FIXTURES, "images", "after", "a.png"),
      "--out",
      join(folder, "out"),
    ]);
    expect(result.status).toBe(3);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toContain("15.0 MB for one image");
    expect(result.lines[0]).toContain(big);
    expect(result.lines[0]).toContain("16.0 MB");
    expect(result.lines[0]).toContain(join(folder, "out", "index.html"));
    expect(existsSync(join(folder, "out", "index.html"))).toBe(true);
  });

  it("names the largest files and the total over 64 MB", () => {
    const folder = newFolder();
    for (const side of ["before", "after"]) {
      mkdirSync(join(folder, side));
      for (const name of ["a", "b", "c"]) {
        writeLargePng(join(folder, side, `${name}.png`), 11 * 1024 * 1024);
      }
    }
    const result = runScript([
      "--before",
      join(folder, "before"),
      "--after",
      join(folder, "after"),
      "--out",
      join(folder, "out"),
    ]);
    expect(result.status).toBe(3);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toContain("64.0 MB in all");
    expect(result.lines[0]).toMatch(/66\.0 MB in all; largest/);
    expect(result.lines[0]).toContain(join(folder, "before", "a.png"));
    expect(existsSync(join(folder, "out", "index.html"))).toBe(true);
  });

  it("names the file count over 255", () => {
    const folder = newFolder();
    const image = join(FIXTURES, "images", "before", "a.png");
    for (const side of ["before", "after"]) {
      mkdirSync(join(folder, side));
      for (let index = 1; index <= 128; index++) {
        cpSync(image, join(folder, side, `screen-${index}.png`));
      }
    }
    const result = runScript([
      "--before",
      join(folder, "before"),
      "--after",
      join(folder, "after"),
      "--out",
      join(folder, "out"),
    ]);
    expect(result.status).toBe(3);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toContain("255 files in one publish");
    expect(result.lines[0]).toContain("257 files");
    expect(existsSync(join(folder, "out", "index.html"))).toBe(true);
  });
});

describe("template.html", () => {
  const template = readFileSync(join(SKILL_FOLDER, "template.html"), "utf8");

  it("loads nothing from outside", () => {
    expect(template).not.toMatch(/https?:\/\//);
    expect(template).not.toMatch(/\bsrc=["']?\/\//);
  });

  it("never builds markup from text", () => {
    expect(template).not.toContain("innerHTML");
    expect(template).not.toContain("outerHTML");
    expect(template).not.toContain("insertAdjacentHTML");
    expect(template).not.toContain("document.write");
  });

  it("holds the data placeholder once, and a title of two to four words", () => {
    expect(template.split("__BEFORE_AFTER_DATA__").length - 1).toBe(1);
    const title = /<title>([^<]*)<\/title>/.exec(template)?.[1] ?? "";
    const words = title.split(/\s+/).filter((word) => word !== "");
    expect(words.length).toBeGreaterThanOrEqual(2);
    expect(words.length).toBeLessThanOrEqual(4);
  });

  it("defines its colors on :root and redefines them for dark mode twice", () => {
    expect(template).not.toContain("light-dark(");
    expect(template).toContain("@media (prefers-color-scheme: dark)");
    expect(template).toContain(':root:not([data-theme="light"])');
    expect(template).toContain(':root[data-theme="dark"]');
  });

  it("picks the opening view only until the person picks one", () => {
    expect(template).toContain("pickMode && !viewChosenByPerson");
    expect(template).toContain("viewChosenByPerson = true;");
  });
});
