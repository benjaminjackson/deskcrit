---
name: before-after
description: Builds one page that shows a design before and after a fix loop, for the person to open or send to a colleague. Use after a crit-loop or design-critic run when the person asks for a before/after page, a before-and-after comparison of the design, or to see the design changes the loop made. It also takes two images or two folders of images that the person gives. The page shows each pair with wipe, side-by-side, and flip views, a tab per viewport, a strip of slides for a deck, and for a loop the lists "What changed, and why", "Left as is, on purpose", and "Still open". It builds the page from a fixed template with a script; it writes no HTML of its own and changes no design file.
---

# Before and after

This skill builds a page that compares a design before and after. A script fills a fixed template from files on disk, so the page is the same every time and only the data changes. You never write or edit HTML. The rules are FR-89 in `docs/PRD.md` of the deskcrit repository.

In the steps below, `<skill folder>` is the base directory Claude Code gave when it loaded this skill.

## Find the input

- **After a crit-loop run**, use its loop folder. The crit-loop stop message names the path of the loop folder. Take the path from that message. When the message is not in the conversation, ask the person for the path. Never search the system temp folder or `.deskcrit/` for a loop folder: the person may have several, and a wrong guess shows them the wrong design. Reason: the plugin reads only what it is given.
- **Two images or two folders** that the person names: use them as they are. Each folder holds PNG files, and the script pairs them by file name. The page then has no lists, because no loop wrote any. Use this mode only for images or folders the person gives, never for the round folders of a loop: a round folder also holds one-screen crops, which would show as extra pairs, and the slides of a deck need the loop's slide map.

## Build the page

1. Run the script.
   - For a loop: `node <skill folder>/scripts/before-after.mjs --loop <loop folder>`
   - For two images or two folders: `node <skill folder>/scripts/before-after.mjs --before <before image or folder> --after <after image or folder>`

   For a deck, the script pairs the slides by the slide map that crit-loop writes in `outcome.json` whenever a fix cut, added, or moved a slide. With no map, it pairs each slide with the slide of the same number, and it refuses when the two rounds have different slide numbers.

   Add `--title "<title>"` when the person names the page or the design; the default title is "Before and after". Add `--out <folder>` only when the person names a folder. Without it, the script writes into `.deskcrit/before-after/<yyyy-mm-dd>-<n>/` in the working directory. Reason: crit-loop keeps its loop folder in the system temp folder, which the operating system clears, so the script copies the images and `outcome.json` into the project, and the person can open or publish the page again later.
2. On exit 0, the script prints the path of `index.html` and of its `img/` folder. Give the page to the person, as below.
3. On exit 3, the script wrote the page, but the page is over the Artifact limits for one publish: 15 MB for one image, 64 MB in all, or 255 files. Its one line names the limit, the largest files, the total, and the path of `index.html`. Do not publish it. Give the person the path of `index.html`, which opens from disk, and tell them which limit the page is over.
4. On exit 2, it prints one line that says what is wrong, and it writes nothing. Tell the person that line, and stop. Do not retry with other input that you guessed. When the line says that `outcome.json` does not exist, the loop stopped before it wrote that file: tell the person that this loop has no outcome to show.

## Give the page to the person

- When the script exited 0 and you have the Artifact tool, publish `index.html` with the Artifact tool. Give every file under `img/` as a supporting file, each at its path under the page folder, such as `img/pair-1/before-desktop.png`. Give the person the link. The page is private until they share it.
- Without the Artifact tool, give the person the path of `index.html`. It opens from disk in a browser.

Do not describe the changes again in your reply: the page holds the lists. Say in one line what the page compares, such as "round 1 against round 4, at desktop and phone".
