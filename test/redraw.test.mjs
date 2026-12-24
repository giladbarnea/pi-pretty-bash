import assert from "node:assert/strict";
import { test } from "node:test";
import { takeWork } from "../bench/work-counter.mjs";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { mountSession, sessionCommands } from "../bench/session.mjs";

const PAST_CALLS = 200;
const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { loadAllHighlightLanguages } = await import(new URL("utils/syntax-highlight.js", packageRoot).href);

test("when Pi loads its remaining grammars, heredoc bodies are recolored and no other past call is prepared again", async () => {
  // Pi draws a resumed transcript before loading its deferred grammars (diff among them), then redraws everything.
  const patch = ["git apply <<'PATCH'\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\nPATCH"];
  const session = await mountSession(patch, { expanded: true });
  const beforeLoad = session.frame();
  const heredocFree = await mountSession(sessionCommands(PAST_CALLS).filter(command => !command.includes("<<")));
  heredocFree.frame();
  await loadAllHighlightLanguages();
  takeWork();
  heredocFree.frame();
  assert.deepEqual(takeWork(), { formats: 0, parses: 0, queries: 0 }, "New grammars cannot change a command without a heredoc");
  const fresh = (await mountSession(patch, { expanded: true })).frame();
  assert.notDeepEqual(fresh, beforeLoad, "The fixture must draw the PATCH body differently once diff is loaded");
  assert.deepEqual(session.frame(), fresh, "After the deferred grammars load, a redraw must match a fresh render");
});

test("redrawing a long session does not re-format or re-highlight its past Bash calls", async () => {
  const { frame } = await mountSession(sessionCommands(PAST_CALLS));
  frame();
  takeWork();
  frame();
  const redraw = takeWork();
  // Generous: any per-frame work that scales with past calls lands far above this.
  assert.ok(redraw.formats + redraw.parses + redraw.queries <= 5, `A redraw of ${PAST_CALLS} past calls must not repeat their formatting or highlighting: ${JSON.stringify(redraw)}`);
});

test("rebuilding saved calls with Codemode's formatter prepares each call once, plus once per JavaScript heredoc", async () => {
  const commands = sessionCommands(PAST_CALLS);
  const javascriptCalls = commands.filter(command => command.startsWith("node <<'JS'")).length;
  takeWork();
  // Pi draws a saved call before setting its result; only a call with a JavaScript body may need a second preparation.
  await mountSession(commands, { rebuilt: true, formatJavascript: source => source.replace("const table = {", "const table = {\n") });
  const { formats } = takeWork();
  assert.ok(formats <= PAST_CALLS + javascriptCalls, `${PAST_CALLS} saved calls with ${javascriptCalls} JavaScript heredocs were prepared ${formats} times`);
});

test("redrawn past calls match a fresh render, and a theme change recolors them", async () => {
  const session = await mountSession(sessionCommands(14));
  session.frame();
  const darkRedraw = session.frame();
  assert.deepEqual(darkRedraw, (await mountSession(sessionCommands(14))).frame(), "A redraw must draw exactly what a fresh render draws");
  initTheme("light", false);
  const lightRedraw = session.frame();
  assert.notDeepEqual(lightRedraw, darkRedraw, "The fixture's themes must draw differently");
  assert.deepEqual(lightRedraw, (await mountSession(sessionCommands(14), { themeName: "light" })).frame(), "After a theme change, a redraw must use the new theme's colors");
});

test("a one-line command is colored once, for its title and its box", async () => {
  takeWork();
  await mountSession(Array.from({ length: PAST_CALLS }, (_, index) => `git log --oneline -${index}`));
  assert.equal(takeWork().parses, PAST_CALLS);
});

const longLines = Array.from({ length: 1500 }, (_, index) => `echo "line ${index} ${"some words that wrap ".repeat(12)}"`).join("\n");

for (const [part, command, output] of [["command", longLines.slice(0, 15_000), "ok"], ["output", "cat log", longLines]]) {
  test(`folding a long ${part} does not wrap it again`, async () => {
    const folds = [];
    const firstDraws = [];
    for (let run = 0; run < 5; run++) {
      const { components: [row] } = await mountSession([command]);
      row.updateResult({ content: [{ type: "text", text: output }], isError: false, durationMs: 1200 }, false);
      const drawnIn = expanded => { row.setExpanded(expanded); const startedAt = performance.now(); row.render(120); return performance.now() - startedAt; };
      firstDraws.push(drawnIn(false));
      drawnIn(true);
      folds.push(drawnIn(false));
    }
    const [first, fold] = [Math.min(...firstDraws), Math.min(...folds)];
    // Wrapping is nearly all of a folded draw, so a fold that wraps again costs about as much as the first draw.
    assert.ok(fold < first / 3, `The first draw took ${first.toFixed(2)} ms, folding it again ${fold.toFixed(2)} ms`);
  });
}

test("a row that changes width, output, theme and folding draws what a fresh row would", async () => {
  const command = longLines.slice(0, 2000);
  const draw = (row, output, expanded, width) => {
    row.updateResult({ content: [{ type: "text", text: output }], isError: false, durationMs: 1200 }, false);
    row.setExpanded(expanded);
    return row.render(width);
  };
  const { components: [row] } = await mountSession([command]);
  for (const [output, expanded, width, themeName] of [
    [longLines, false, 120, "dark"], [longLines, true, 120, "dark"], [longLines, true, 46, "dark"], [longLines, false, 46, "dark"],
    [`${longLines}\nmore`, false, 46, "dark"], [longLines.replace("line 1499", "tail 1499"), false, 46, "dark"], [longLines, false, 46, "light"], [longLines, false, 120, "light"],
  ]) {
    const { components: [fresh] } = await mountSession([command], { themeName });
    row.invalidate();
    assert.deepEqual(draw(row, output, expanded, width), draw(fresh, output, expanded, width), JSON.stringify({ expanded, width, themeName }));
  }
});
