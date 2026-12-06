#!/usr/bin/env node
// Builds a before-and-after page of a design: one HTML file and the images it shows, in one
// folder, so a person can open it from disk or publish it (FR-89). The page is the fixed
// template.html of this skill with the data inlined as JSON, so no agent writes HTML.
//
// Usage:
//   node before-after.mjs --loop LOOP_FOLDER [--out FOLDER] [--title TEXT]
//   node before-after.mjs --before PNG_OR_FOLDER --after PNG_OR_FOLDER [--out FOLDER] [--title TEXT]
//
// --loop reads LOOP_FOLDER/outcome.json (schemas/loop-outcome.schema.json), which the crit-loop
// skill writes when it stops, and pairs round-1 with the last round. For one page it pairs each
// viewport that the facts.json of both rounds lists. For a deck it pairs the slide-<k> folders by
// the outcome's slides map. crit-loop writes that map whenever a slide was cut, added, or moved,
// so with no map it pairs slide k with slide k, and it refuses when the slide numbers of the two
// rounds differ. --before and --after take two PNG files, or
// two folders whose PNG files it pairs by file name, and the page then has no lists.
//
// It writes FOLDER/index.html, FOLDER/img/pair-<n>/<before|after>-<viewport>.png, and, with
// --loop, a copy of outcome.json. FOLDER defaults to .deskcrit/before-after/<yyyy-mm-dd>-<n>/ in
// the working directory, with the first n from 1 that does not exist yet. Reason: crit-loop keeps
// its loop folder in the system temp folder, which the operating system clears, so the page and
// what it needs are copied into the project.
//
// It uses only Node's own modules, so the installed plugin needs no install step.
//
// Exit codes: 0 when it wrote the page. 2 for a wrong command line or bad input: a missing or
// non-PNG image, an outcome.json that fails its checks, a deck it cannot pair, or an output folder
// that is not empty; it then writes nothing. 3 when it wrote the page but the page is over the
// Artifact limits for one publish (15 MB for one image, 64 MB in all, or 255 files): the page
// still works from disk. On codes 2 and 3 it prints exactly one line.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const EXIT_USAGE = 2;

const USAGE =
  "usage: node before-after.mjs --loop LOOP_FOLDER [--out FOLDER] [--title TEXT] | --before PNG_OR_FOLDER --after PNG_OR_FOLDER [--out FOLDER] [--title TEXT]";

// The Artifact tool's limits (its tool description, 2026-11-30): one image file, and one publish.
// Review trigger: the Artifact tool changes its limits.
/** The largest image file one publish takes, in bytes (15 MB). */
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
/** The largest total of one publish, in bytes (64 MB). */
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
/** The most files one publish takes, the page included. */
export const MAX_FILES = 255;

/** The exit code when the page is written but is too large to publish as one Artifact. */
export const EXIT_TOO_LARGE = 3;

/** The text in template.html that the data replaces. */
const DATA_PLACEHOLDER = "__BEFORE_AFTER_DATA__";

/**
 * The <title> element of template.html, which the script replaces with the page title. Reason: the
 * Artifact tool names a published page by its <title> element, not by what a script sets later.
 */
const TEMPLATE_TITLE_ELEMENT = "<title>Before and After</title>";

/** Escapes the three characters that can change the meaning of text inside an HTML element. */
function escapeHtmlText(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** The template file, one folder above this script. */
const TEMPLATE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "template.html",
);

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** The plain words the page shows for each reason the loop left a finding as it is. */
const SKIP_REASON_WORDS = {
  settled: "The maker decided to keep it as it is.",
  fact_not_given: "It needs a fact from the maker that nobody gave.",
  choice_not_picked: "The maker picked another option.",
  deck_pattern_wins: "The pattern the whole deck shares wins over this slide.",
  out_of_scope: "Out of scope for this pass.",
  opposite_of_higher_finding:
    "It asks for the opposite of a more important finding.",
  fixed_entry: "Only a change to a fixed part of the brief would fix it.",
  real_thing_not_given:
    "It needs the real thing that the design mocks, which nobody gave.",
};

/** The sentence the page shows for each stop rule of the crit-loop skill. */
const STOP_RULE_WORDS = {
  no_finding_left: "The loop stopped because no finding was left.",
  nothing_closed_two_rounds:
    "The loop stopped because two rounds in a row closed nothing.",
  stopped_on_error:
    "The loop stopped early because a script or a critic could not run.",
  stopped_by_person: "The loop stopped because the person asked it to stop.",
};

/** An error whose message says why the script cannot make the page; the script prints it as one line. */
export class PageRefusal extends Error {}

/**
 * Reads the command line into the mode, the inputs, the output folder, and the title. It throws a
 * PageRefusal with the usage line for a wrong command line.
 *
 * @param {string[]} commandArguments
 */
export function parseCommandLine(commandArguments) {
  const values = {};
  for (let index = 0; index < commandArguments.length; index++) {
    const argument = commandArguments[index] ?? "";
    const known = ["--loop", "--before", "--after", "--out", "--title"];
    if (!known.includes(argument)) {
      throw new PageRefusal(USAGE);
    }
    const name = argument.slice(2);
    const value = commandArguments[index + 1];
    if (value === undefined || value === "" || name in values) {
      throw new PageRefusal(USAGE);
    }
    values[name] = value;
    index += 1;
  }
  const hasLoop = values.loop !== undefined;
  const hasPair = values.before !== undefined || values.after !== undefined;
  if (hasLoop === hasPair) {
    throw new PageRefusal(USAGE);
  }
  if (hasPair && (values.before === undefined || values.after === undefined)) {
    throw new PageRefusal(USAGE);
  }
  return {
    mode: hasLoop ? "loop" : "pair",
    loopFolder: values.loop,
    before: values.before,
    after: values.after,
    outputFolder: values.out,
    title: values.title,
  };
}

/**
 * Returns the width and height of a PNG file from its IHDR chunk. It throws a PageRefusal when the
 * file is missing or is not a PNG.
 *
 * @param {string} path
 * @returns {{ width: number, height: number, bytes: number }}
 */
export function readPngSize(path) {
  let bytes;
  try {
    bytes = readFileSync(path);
  } catch {
    throw new PageRefusal(`image ${path} does not exist`);
  }
  const isPng =
    bytes.length >= 24 &&
    bytes.subarray(0, 8).equals(PNG_SIGNATURE) &&
    bytes.subarray(12, 16).toString("latin1") === "IHDR";
  if (!isPng) {
    throw new PageRefusal(`image ${path} is not a PNG file`);
  }
  // The IHDR chunk starts at byte 8: 4 bytes of length, 4 of type, then width and height.
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    bytes: bytes.length,
  };
}

/** Returns true when the value is a plain object, not null and not an array. */
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Returns true when the value is a whole number of 1 or more. */
function isSlideNumber(value) {
  return Number.isInteger(value) && value >= 1;
}

/**
 * Checks outcome.json against the rules of schemas/loop-outcome.schema.json, by hand, because the
 * plugin has no install step and so no schema library. It also refuses a stop_rule of
 * no_finding_left while a finding is open or worse, a rule the schema does not hold, so the page
 * never states a stop rule that did not fire (FR-89). It throws a PageRefusal that names the
 * first problem.
 *
 * @param {unknown} outcome
 */
export function checkOutcome(outcome) {
  const refuse = (problem) => {
    throw new PageRefusal(`outcome.json: ${problem}`);
  };
  if (!isObject(outcome)) {
    refuse("is not a JSON object");
  }
  const topFields = [
    "version",
    "stop_rule",
    "last_round",
    "slides",
    "findings",
  ];
  for (const field of Object.keys(outcome)) {
    if (!topFields.includes(field)) refuse(`unknown field ${field}`);
  }
  if (outcome.version !== 1) refuse("version must be 1");
  if (!Object.hasOwn(STOP_RULE_WORDS, String(outcome.stop_rule))) {
    refuse(
      `stop_rule must be one of ${Object.keys(STOP_RULE_WORDS).join(", ")}`,
    );
  }
  if (!isSlideNumber(outcome.last_round)) {
    refuse("last_round must be a whole number of 1 or more");
  }
  if (outcome.slides !== undefined) {
    if (!Array.isArray(outcome.slides) || outcome.slides.length === 0) {
      refuse("slides must be a list with at least one entry");
    }
    outcome.slides.forEach((entry, index) => {
      const keys = isObject(entry) ? Object.keys(entry).sort().join(",") : "";
      if (keys !== "after,before") {
        refuse(`slides[${index}] must have exactly before and after`);
      }
      for (const side of ["before", "after"]) {
        if (entry[side] !== null && !isSlideNumber(entry[side])) {
          refuse(`slides[${index}].${side} must be a slide number or null`);
        }
      }
      if (entry.before === null && entry.after === null) {
        refuse(`slides[${index}] has both before and after null`);
      }
    });
  }
  if (!Array.isArray(outcome.findings)) refuse("findings must be a list");
  const findingFields = [
    "id",
    "slide",
    "slide_before",
    "title",
    "status",
    "skip_reason",
    "new_problem",
    "change",
    "why",
  ];
  const statuses = [
    "closed",
    "closed_new_problem",
    "settled",
    "open",
    "worse",
    "skipped",
  ];
  outcome.findings.forEach((finding, index) => {
    const where = `findings[${index}]`;
    if (!isObject(finding)) refuse(`${where} is not an object`);
    for (const field of Object.keys(finding)) {
      if (!findingFields.includes(field)) {
        refuse(`${where} has the unknown field ${field}`);
      }
    }
    if (
      typeof finding.id !== "string" ||
      !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(finding.id)
    ) {
      refuse(`${where}.id must be a lowercase work-order id`);
    }
    for (const field of ["title", "why"]) {
      if (typeof finding[field] !== "string" || finding[field] === "") {
        refuse(`${where}.${field} must be a text`);
      }
    }
    if (!statuses.includes(finding.status)) {
      refuse(`${where}.status must be one of ${statuses.join(", ")}`);
    }
    for (const field of ["slide", "slide_before"]) {
      if (finding[field] !== undefined && !isSlideNumber(finding[field])) {
        refuse(`${where}.${field} must be a slide number`);
      }
    }
    if (finding.slide !== undefined && finding.slide_before !== undefined) {
      refuse(`${where} has both slide and slide_before`);
    }
    const needsReason = ["skipped", "settled"].includes(finding.status);
    if (finding.skip_reason !== undefined || needsReason) {
      if (!Object.hasOwn(SKIP_REASON_WORDS, String(finding.skip_reason))) {
        refuse(
          `${where}.skip_reason must be one of ${Object.keys(SKIP_REASON_WORDS).join(", ")}`,
        );
      }
    }
    const needsNewProblem = finding.status === "closed_new_problem";
    if (finding.new_problem !== undefined || needsNewProblem) {
      if (
        typeof finding.new_problem !== "string" ||
        finding.new_problem === ""
      ) {
        refuse(`${where}.new_problem must be a text`);
      }
    }
    const needsChange = ["closed", "closed_new_problem"].includes(
      finding.status,
    );
    const changeIsText =
      typeof finding.change === "string" && finding.change !== "";
    if (needsChange && !changeIsText) {
      refuse(`${where}.change must be a text for a closed finding`);
    }
    if (
      finding.change !== undefined &&
      finding.change !== null &&
      !changeIsText
    ) {
      refuse(`${where}.change must be a text or null`);
    }
  });
  if (outcome.stop_rule === "no_finding_left") {
    const notDone = outcome.findings.filter(
      (finding) => finding.status === "open" || finding.status === "worse",
    );
    if (notDone.length > 0) {
      const names = notDone
        .map(
          (finding) => `${finding.id} "${finding.title}" (${finding.status})`,
        )
        .join(", ");
      refuse(
        `stop_rule is no_finding_left, but these findings are open or worse: ${names}; write stop_rule nothing_closed_two_rounds, stopped_on_error, or stopped_by_person, or mark each one skipped with its skip_reason`,
      );
    }
  }
}

/** Returns true when the path is a folder. */
function isFolder(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Compares two names so that "slide-2" comes before "slide-10". */
function compareNames(first, second) {
  return first.localeCompare(second, "en", { numeric: true });
}

/**
 * Returns the captures of one capture folder as a list of { name, path }. When the folder has a
 * facts.json, they are the screenshots it lists, in its viewport order. Otherwise they are the
 * PNG files at the top of the folder, by file name, for a loop that captured with its own tool.
 *
 * @param {string} folder
 * @returns {{ name: string, path: string }[]}
 */
function listCaptures(folder) {
  const factsPath = join(folder, "facts.json");
  if (existsSync(factsPath)) {
    let facts;
    try {
      facts = JSON.parse(readFileSync(factsPath, "utf8"));
    } catch {
      throw new PageRefusal(`${factsPath} is not valid JSON`);
    }
    const viewports = Array.isArray(facts?.viewports) ? facts.viewports : [];
    const captures = [];
    for (const viewport of viewports) {
      const name = viewport?.name;
      const screenshot = viewport?.screenshot;
      const safeName =
        typeof name === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name);
      // A screenshot is a file name in the same folder; a path that leaves the folder is refused.
      const safeScreenshot =
        typeof screenshot === "string" && basename(screenshot) === screenshot;
      if (!safeName || !safeScreenshot) {
        throw new PageRefusal(
          `${factsPath} lists a viewport with no usable name or screenshot`,
        );
      }
      captures.push({ name, path: join(folder, screenshot) });
    }
    return captures;
  }
  return listPngFiles(folder).map((fileName) => ({
    name: fileName.replace(/\.png$/i, ""),
    path: join(folder, fileName),
  }));
}

/** Returns the PNG file names at the top of a folder, sorted by name. */
function listPngFiles(folder) {
  return readdirSync(folder)
    .filter((fileName) => /\.png$/i.test(fileName))
    .sort(compareNames);
}

/** Returns the slide numbers k of the slide-<k> folders in a round folder, sorted. */
function listSlideNumbers(roundFolder) {
  const numbers = [];
  for (const entry of readdirSync(roundFolder, { withFileTypes: true })) {
    const match = /^slide-([1-9][0-9]*)$/.exec(entry.name);
    if (entry.isDirectory() && match) {
      numbers.push(Number(match[1]));
    }
  }
  return numbers.sort((first, second) => first - second);
}

/**
 * Pairs the captures of a before folder and an after folder by viewport name. When both exist,
 * only the viewports both list are kept, in the before order. When one side is missing (a cut or
 * a new slide), every viewport of the other side is kept with null on the missing side.
 */
function pairCaptures(beforeFolder, afterFolder, where) {
  const before = beforeFolder === null ? null : listCaptures(beforeFolder);
  const after = afterFolder === null ? null : listCaptures(afterFolder);
  if (before === null || after === null) {
    const present = before ?? after ?? [];
    return present.map((capture) => ({
      name: capture.name,
      before: before === null ? null : capture.path,
      after: after === null ? null : capture.path,
    }));
  }
  const pairs = [];
  for (const capture of before) {
    const match = after.find((candidate) => candidate.name === capture.name);
    if (match !== undefined) {
      pairs.push({
        name: capture.name,
        before: capture.path,
        after: match.path,
      });
    }
  }
  if (pairs.length === 0) {
    throw new PageRefusal(
      `${where}: the before and after captures share no viewport`,
    );
  }
  return pairs;
}

/** Returns the list items of one pair's findings, sorted into the page's three lists. */
function sortFindings(findings) {
  const changed = [];
  const kept = [];
  const open = [];
  for (const finding of findings) {
    if (
      finding.status === "closed" ||
      finding.status === "closed_new_problem"
    ) {
      changed.push({
        title: finding.title,
        change: finding.change,
        why: finding.why,
        new_problem: finding.new_problem ?? null,
      });
    } else if (finding.status === "skipped" || finding.status === "settled") {
      kept.push({
        title: finding.title,
        reason: SKIP_REASON_WORDS[finding.skip_reason],
        why: finding.why,
      });
    } else {
      open.push({
        title: finding.title,
        worse: finding.status === "worse",
        why: finding.why,
      });
    }
  }
  return { changed, kept, open };
}

/**
 * Plans the pairs of a loop folder: the captures of round 1 against the last round, with the
 * findings of each pair. It throws a PageRefusal when the loop cannot be paired.
 *
 * @param {string} loopFolder
 */
function planLoop(loopFolder) {
  if (!isFolder(loopFolder)) {
    throw new PageRefusal(`loop folder ${loopFolder} does not exist`);
  }
  const outcomePath = join(loopFolder, "outcome.json");
  let outcome;
  try {
    outcome = JSON.parse(readFileSync(outcomePath, "utf8"));
  } catch {
    throw new PageRefusal(
      `${outcomePath} does not exist or is not valid JSON; the crit-loop skill writes it when it stops`,
    );
  }
  checkOutcome(outcome);
  if (outcome.last_round === 1) {
    throw new PageRefusal(
      "outcome.json: the loop stopped in round 1, so there is no after capture",
    );
  }
  const beforeRound = join(loopFolder, "round-1");
  const afterRound = join(loopFolder, `round-${outcome.last_round}`);
  for (const round of [beforeRound, afterRound]) {
    if (!isFolder(round)) {
      throw new PageRefusal(`round folder ${round} does not exist`);
    }
  }
  const beforeSlides = listSlideNumbers(beforeRound);
  const afterSlides = listSlideNumbers(afterRound);
  const lastRoundName = `round-${outcome.last_round}`;

  if (beforeSlides.length === 0 && afterSlides.length === 0) {
    return {
      kind: "page",
      outcome,
      counts: null,
      pairs: [
        {
          title: "",
          label: "",
          viewports: pairCaptures(beforeRound, afterRound, lastRoundName),
          lists: sortFindings(outcome.findings),
        },
      ],
    };
  }
  if (beforeSlides.length === 0 || afterSlides.length === 0) {
    throw new PageRefusal(
      "round-1 and the last round must both be a deck, with slide-<k> folders, or both a single page",
    );
  }

  let slideMap = outcome.slides;
  if (slideMap === undefined) {
    const sameSlides =
      beforeSlides.length === afterSlides.length &&
      beforeSlides.every((number, index) => number === afterSlides[index]);
    if (!sameSlides) {
      throw new PageRefusal(
        `the deck has ${beforeSlides.length} slides in round-1 and ${afterSlides.length} in ${lastRoundName}, and outcome.json has no slides map; crit-loop writes one whenever a slide was cut, added, or moved`,
      );
    }
    slideMap = beforeSlides.map((number) => ({
      before: number,
      after: number,
    }));
  }
  checkSlideMap(slideMap, beforeSlides, afterSlides, lastRoundName);

  const pairs = slideMap.map((entry) => {
    const beforeFolder =
      entry.before === null ? null : join(beforeRound, `slide-${entry.before}`);
    const afterFolder =
      entry.after === null ? null : join(afterRound, `slide-${entry.after}`);
    const findings = outcome.findings.filter((finding) => {
      if (entry.after !== null) return finding.slide === entry.after;
      return finding.slide_before === entry.before;
    });
    return {
      ...describeSlide(entry),
      viewports: pairCaptures(
        beforeFolder,
        afterFolder,
        `slide ${entry.before ?? entry.after}`,
      ),
      lists: sortFindings(findings),
    };
  });
  // Every finding of a deck must land on one slide, or the page would drop it without a word.
  outcome.findings.forEach((finding, index) => {
    const onSlide = slideMap.some((entry) =>
      entry.after !== null
        ? finding.slide === entry.after
        : finding.slide_before === entry.before,
    );
    if (!onSlide) {
      throw new PageRefusal(
        `outcome.json: findings[${index}] names no slide of the deck; give slide, or slide_before for a cut slide`,
      );
    }
  });
  return {
    kind: "deck",
    outcome,
    counts: {
      before: beforeSlides.length,
      after: afterSlides.length,
      noun: "slides",
    },
    pairs,
  };
}

/**
 * Checks that the slide map names every slide of both rounds exactly once, and only slides that
 * exist. It throws a PageRefusal that names the first problem.
 */
function checkSlideMap(slideMap, beforeSlides, afterSlides, lastRoundName) {
  for (const [side, slides, round] of [
    ["before", beforeSlides, "round-1"],
    ["after", afterSlides, lastRoundName],
  ]) {
    const named = slideMap
      .map((entry) => entry[side])
      .filter((number) => number !== null)
      .sort((first, second) => first - second);
    const matches =
      named.length === slides.length &&
      named.every((number, index) => number === slides[index]);
    if (!matches) {
      throw new PageRefusal(
        `outcome.json: the slides map must name each slide of ${round} exactly once (${slides.join(", ")})`,
      );
    }
  }
  for (const entry of slideMap) {
    if (entry.before === null && entry.after === null) {
      throw new PageRefusal(
        "outcome.json: a slides entry has both before and after null",
      );
    }
  }
}

/** Returns the heading and the short strip label of one slide pair. */
function describeSlide(entry) {
  if (entry.after === null) {
    return { title: `Slide ${entry.before}, cut`, label: "Cut" };
  }
  if (entry.before === null) {
    return { title: `Slide ${entry.after}, new`, label: `${entry.after} new` };
  }
  if (entry.before === entry.after) {
    return { title: `Slide ${entry.after}`, label: String(entry.after) };
  }
  return {
    title: `Slide ${entry.after} (was slide ${entry.before})`,
    label: String(entry.after),
  };
}

/**
 * Plans the pairs of --before and --after: two PNG files, or two folders whose PNG files pair by
 * file name. A name on one side only becomes a cut or a new image.
 */
function planImages(beforePath, afterPath) {
  for (const path of [beforePath, afterPath]) {
    if (!existsSync(path)) {
      throw new PageRefusal(`${path} does not exist`);
    }
  }
  const beforeIsFolder = isFolder(beforePath);
  if (beforeIsFolder !== isFolder(afterPath)) {
    throw new PageRefusal(
      "--before and --after must be two PNG files or two folders",
    );
  }
  const noLists = { changed: [], kept: [], open: [] };
  if (!beforeIsFolder) {
    return {
      kind: "images",
      outcome: null,
      counts: null,
      pairs: [
        {
          title: "",
          label: "",
          viewports: [{ name: "image", before: beforePath, after: afterPath }],
          lists: noLists,
        },
      ],
    };
  }
  const beforeFiles = listPngFiles(beforePath);
  const afterFiles = listPngFiles(afterPath);
  if (beforeFiles.length === 0 && afterFiles.length === 0) {
    throw new PageRefusal("the --before and --after folders hold no PNG file");
  }
  const allNames = [...new Set([...beforeFiles, ...afterFiles])].sort(
    compareNames,
  );
  const pairs = allNames.map((fileName) => {
    const name = fileName.replace(/\.png$/i, "");
    const hasBefore = beforeFiles.includes(fileName);
    const hasAfter = afterFiles.includes(fileName);
    let title = name;
    let label = name;
    if (!hasAfter) {
      title = `${name}, cut`;
      label = `${name} cut`;
    } else if (!hasBefore) {
      title = `${name}, new`;
      label = `${name} new`;
    }
    return {
      title,
      label,
      viewports: [
        {
          name: "image",
          before: hasBefore ? join(beforePath, fileName) : null,
          after: hasAfter ? join(afterPath, fileName) : null,
        },
      ],
      lists: noLists,
    };
  });
  return {
    kind: "images",
    outcome: null,
    counts: {
      before: beforeFiles.length,
      after: afterFiles.length,
      noun: "images",
    },
    pairs,
  };
}

/** Formats a byte count as megabytes with one decimal, such as "15.2 MB". */
function formatMegabytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Turns a plan into the page data and the list of image copies, and checks each image size and
 * the total against the Artifact limits. It throws a PageRefusal that names the largest files.
 */
function buildPage(plan, title, templateText) {
  const copies = [];
  const pairs = plan.pairs.map((pair, pairIndex) => {
    const pairId = `pair-${pairIndex + 1}`;
    const viewports = pair.viewports.map((viewport) => {
      const sides = {};
      for (const side of ["before", "after"]) {
        const source = viewport[side];
        if (source === null) {
          sides[side] = null;
          continue;
        }
        const size = readPngSize(source);
        const target = `img/${pairId}/${side}-${viewport.name}.png`;
        copies.push({ source, target, bytes: size.bytes });
        sides[side] = { src: target, width: size.width, height: size.height };
      }
      return { name: viewport.name, before: sides.before, after: sides.after };
    });
    return {
      id: pairId,
      title: pair.title,
      label: pair.label,
      viewports,
      changed: pair.lists.changed,
      kept: pair.lists.kept,
      open: pair.lists.open,
    };
  });

  const changes = pairs.reduce((total, pair) => total + pair.changed.length, 0);
  const subtitle =
    plan.outcome === null
      ? ""
      : `Round 1 of the fix loop against round ${plan.outcome.last_round}. ${STOP_RULE_WORDS[plan.outcome.stop_rule]}`;
  const data = {
    title: title ?? "Before and after",
    subtitle,
    kind: plan.kind,
    counts: plan.counts,
    changes: plan.outcome === null ? null : changes,
    pairs,
  };
  // "<" is written as <, so no text in the data can close the <script> element early.
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  // split and join swap the placeholder as plain text; String.replace would read "$" in the data as a pattern.
  const html = templateText
    .split(DATA_PLACEHOLDER)
    .join(json)
    .split(TEMPLATE_TITLE_ELEMENT)
    .join(`<title>${escapeHtmlText(data.title)}</title>`);

  return { html, copies, sizeProblem: findSizeProblem(html, copies) };
}

/**
 * Returns one sentence that says which Artifact limit the page goes over, with the largest files
 * and the total, or null when the page fits in one publish. The page is still written: it works
 * from disk, and only publishing it needs it to fit.
 */
function findSizeProblem(html, copies) {
  const limitsHit = [];
  const tooLargeImage = copies.find((copy) => copy.bytes > MAX_IMAGE_BYTES);
  if (tooLargeImage !== undefined) {
    limitsHit.push(`${formatMegabytes(MAX_IMAGE_BYTES)} for one image`);
  }
  const total = copies.reduce(
    (sum, copy) => sum + copy.bytes,
    Buffer.byteLength(html),
  );
  if (total > MAX_TOTAL_BYTES) {
    limitsHit.push(`${formatMegabytes(MAX_TOTAL_BYTES)} in all`);
  }
  // The page itself is one file of the publish, and each image is one more.
  const fileCount = copies.length + 1;
  if (fileCount > MAX_FILES) {
    limitsHit.push(`${MAX_FILES} files in one publish`);
  }
  if (limitsHit.length === 0) {
    return null;
  }
  const largest = [...copies]
    .sort((first, second) => second.bytes - first.bytes)
    .slice(0, 3)
    .map((copy) => `${copy.source} (${formatMegabytes(copy.bytes)})`)
    .join(", ");
  return `over the limit of ${limitsHit.join(" and ")}: ${fileCount} files, ${formatMegabytes(total)} in all; largest: ${largest}`;
}

/** Returns today's date in local time as yyyy-mm-dd. */
function todayText() {
  const now = new Date();
  // padStart adds a leading zero, so May is "05".
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * Returns the output folder: the one given, or .deskcrit/before-after/<yyyy-mm-dd>-<n> in the
 * working directory with the first n from 1 that does not exist. It refuses a given folder that
 * is not empty, so it never mixes two pages.
 */
function chooseOutputFolder(outputFolder) {
  if (outputFolder !== undefined) {
    const folder = resolve(outputFolder);
    if (
      existsSync(folder) &&
      (!isFolder(folder) || readdirSync(folder).length > 0)
    ) {
      throw new PageRefusal(`output folder ${folder} is not empty`);
    }
    return folder;
  }
  const parent = resolve(".deskcrit", "before-after");
  const date = todayText();
  let number = 1;
  while (existsSync(join(parent, `${date}-${number}`))) {
    number += 1;
  }
  return join(parent, `${date}-${number}`);
}

/**
 * Builds the page from the command line and writes it. It returns the lines to print and an exit
 * code, and never throws for a bad input.
 *
 * @param {string[]} commandArguments the arguments after the script path
 * @returns {{ exitCode: number, lines: string[] }}
 */
export function runBeforeAfter(commandArguments) {
  try {
    const options = parseCommandLine(commandArguments);
    const plan =
      options.mode === "loop"
        ? planLoop(resolve(options.loopFolder))
        : planImages(resolve(options.before), resolve(options.after));
    const { html, copies, sizeProblem } = buildPage(
      plan,
      options.title,
      readFileSync(TEMPLATE_PATH, "utf8"),
    );
    const folder = chooseOutputFolder(options.outputFolder);

    mkdirSync(folder, { recursive: true });
    for (const copy of copies) {
      const target = join(folder, copy.target);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(copy.source, target);
    }
    if (options.mode === "loop") {
      copyFileSync(
        join(resolve(options.loopFolder), "outcome.json"),
        join(folder, "outcome.json"),
      );
    }
    const pagePath = join(folder, "index.html");
    writeFileSync(pagePath, html);
    if (sizeProblem !== null) {
      return {
        exitCode: EXIT_TOO_LARGE,
        lines: [
          `too large to publish: ${sizeProblem}; the page works from disk: ${pagePath}`,
        ],
      };
    }
    return {
      exitCode: 0,
      lines: [
        `page: ${pagePath}`,
        `images: ${copies.length} in ${join(folder, "img")}`,
      ],
    };
  } catch (error) {
    if (error instanceof PageRefusal) {
      return { exitCode: EXIT_USAGE, lines: [error.message] };
    }
    const reason = error instanceof Error ? error.message : String(error);
    return {
      exitCode: EXIT_USAGE,
      lines: [`cannot make the page: ${reason.split("\n")[0]}`],
    };
  }
}

/** Returns true when Node runs this file as the script, and false when a test imports it. */
function isRunAsScript() {
  const scriptPath = process.argv[1];
  if (scriptPath === undefined) {
    return false;
  }
  // import.meta.url is this module's own file:// URL; realpathSync resolves symbolic links on both sides.
  return (
    realpathSync(scriptPath) === realpathSync(fileURLToPath(import.meta.url))
  );
}

if (isRunAsScript()) {
  const result = runBeforeAfter(process.argv.slice(2));
  for (const line of result.lines) {
    console.log(line);
  }
  process.exitCode = result.exitCode;
}
