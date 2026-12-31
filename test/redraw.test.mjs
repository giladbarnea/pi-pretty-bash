import assert from "node:assert/strict";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { takeWork } from "../bench/work-counter.mjs";
import { highlightCode, initTheme, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { mountSession, sessionCommands } from "../bench/session.mjs";

const PAST_CALLS = 200;
const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { loadAllHighlightLanguages } = await import(new URL("utils/syntax-highlight.js", packageRoot).href);

test("when Pi loads its remaining grammars, affected scripts are recolored and no other past call is prepared again", async () => {
  // Pi draws a resumed transcript before loading its deferred grammars (diff among them), then redraws everything.
  const commands = [
    "git apply <<'PATCH'\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\nPATCH",
    "cat > index.html <<'EOF'\n<h1 class=\"title\">Hello</h1>\nEOF",
    "node -e 'const page = html`<b>hey</b>`;'",
  ];
  const draw = ({ components }) => components.map(row => { row.invalidate(); return row.render(120); });
  const session = await mountSession(commands, { expanded: true });
  const beforeLoad = draw(session);
  const heredocFree = await mountSession(sessionCommands(PAST_CALLS).filter(command => !command.includes("<<")));
  heredocFree.frame();
  await loadAllHighlightLanguages();
  takeWork();
  heredocFree.frame();
  assert.deepEqual(takeWork(), { formats: 0, parses: 0, queries: 0 }, "New grammars cannot change a command without a heredoc");
  const fresh = draw(await mountSession(commands, { expanded: true }));
  for (const [index, command] of commands.entries()) {
    assert.notDeepEqual(fresh[index], beforeLoad[index], `The fixture needs a deferred grammar: ${command}`);
  }
  assert.deepEqual(draw(session), fresh, "After the deferred grammars load, a redraw must match a fresh render");
  takeWork();
  draw(session);
  assert.deepEqual(takeWork(), { formats: 0, parses: 0, queries: 0 }, "Now that the grammars have loaded, file colors must survive redraw without preparing the commands again");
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

test("quoted scripts in a long saved session keep their colors on redraw, including calls older than 256", async () => {
  const commands = Array.from({ length: 1024 }, (_, index) => index % 2
    ? `node -e 'const total = ${index}; console.log(total);'`
    : `python3 -c 'import json; print(${index})'`);
  const session = await mountSession(commands, { rebuilt: true });
  const initial = session.frame();
  assert.ok(initial.find(line => line.includes("import"))?.includes(highlightCode("import", "python")[0]), "The first Python call keeps its keyword color");
  assert.ok(initial.find(line => line.includes("const"))?.includes(highlightCode("const", "javascript")[0]), "The first Node call keeps its keyword color");
  takeWork();
  assert.deepEqual(session.frame(), initial);
  assert.deepEqual(takeWork(), { formats: 0, parses: 0, queries: 0 }, "A redraw must not re-prepare any saved script");
  session.shutDown("quit");
});

test("rebuilding saved calls prepares only the rows Pi asks to draw", async () => {
  takeWork();
  const { components } = await mountSession(sessionCommands(PAST_CALLS), { rebuilt: true });
  assert.deepEqual(takeWork(), { formats: 0, parses: 0, queries: 0 }, "Pi has not drawn any of these rows yet");
  assert.match(components.at(-1).render(120).join("\n"), /ok 199/, "The requested row must include its result");
  assert.equal(takeWork().formats, 1, "Only the requested command should be formatted");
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
  (await mountSession(Array.from({ length: PAST_CALLS }, (_, index) => `git log --oneline -${index}`))).frame();
  assert.equal(takeWork().parses, PAST_CALLS);
});

test("/reload draws the finished calls again without preparing them, and forgets them once the session has started", async () => {
  const commands = sessionCommands(PAST_CALLS);
  const mountAndDraw = async options => { const session = await mountSession(commands, options); return { ...session, drawn: session.frame() }; };
  const before = await mountAndDraw({ rebuilt: true });
  before.shutDown("reload");
  takeWork();
  const after = await mountAndDraw({ rebuilt: true, reloaded: true });
  assert.deepEqual(takeWork(), { formats: 0, parses: 0, queries: 0 }, "The commands are the same, so their colors are too");
  assert.deepEqual(after.drawn, before.drawn);
  after.shutDown("quit");
  await mountAndDraw({ rebuilt: true, reloaded: true });
  assert.ok(takeWork().formats >= PAST_CALLS, "Only a reload hands rows over");
});

test("rows handed over by /reload still follow the theme, the width and their own content", async () => {
  const before = await mountSession(["echo one", "echo two"], { rebuilt: true });
  before.frame();
  before.shutDown("reload");
  const changed = { themeName: "light", width: 46, rebuilt: true };
  const after = await mountSession(["echo one", "echo changed"], { ...changed, reloaded: true });
  assert.deepEqual(after.frame(), (await mountSession(["echo one", "echo changed"], changed)).frame());
});

test("a call handed over by /reload does not keep the earlier load's formatter in memory", async () => {
  const command = "git log --oneline";
  const liveCallThenReload = async () => {
    const formatJavascript = source => source;
    const { definition, shutDown } = await mountSession([], { formatJavascript });
    const row = new ToolExecutionComponent("bash", "call-0", { command: "git log" }, { showImages: false }, definition, { requestRender() {} }, process.cwd());
    // The last text and the end of the arguments reach the row between two frames, so its command is first prepared with the formatter at hand.
    row.updateArgs({ command });
    row.setArgsComplete();
    row.updateResult({ content: [{ type: "text", text: "ok 0\n" }], isError: false, durationMs: 1200 }, false);
    row.render(120);
    shutDown("reload");
    return new WeakRef(formatJavascript);
  };
  const formatter = await liveCallThenReload();
  takeWork();
  const reloaded = await mountSession([command], { rebuilt: true, reloaded: true });
  reloaded.frame();
  assert.equal(takeWork().formats, 0, "The fixture must hand the call over");
  setFlagsFromString("--expose-gc");
  const collectGarbage = runInNewContext("gc");
  for (let turn = 0; turn < 5 && formatter.deref(); turn++) {
    await new Promise(resolve => setImmediate(resolve));
    collectGarbage();
  }
  assert.equal(formatter.deref(), undefined, "The formatter of the load before the reload must be collectable");
  assert.equal(reloaded.components.length, 1);
});

test("redrawing does not color a JSON output again", async () => {
  const output = JSON.stringify(Array.from({ length: 2000 }, (_, index) => ({ index, name: `item ${index}` })), null, 1);
  const { components: [row] } = await mountSession(["cat data.json"]);
  const timed = draw => { const startedAt = performance.now(); draw(); row.render(120); return performance.now() - startedAt; };
  const first = Math.min(...Array.from({ length: 5 }, (_, index) => timed(() => row.updateResult({ content: [{ type: "text", text: output.replace("item 0", `item ${index}`) }], isError: false, durationMs: 1200 }, false))));
  const redraw = Math.min(...Array.from({ length: 5 }, () => timed(() => row.invalidate())));
  assert.ok(redraw < first / 3, `The first draw took ${first.toFixed(2)} ms, a redraw ${redraw.toFixed(2)} ms`);
});

test("a theme that differs only in its border color recolors finished boxes", async () => {
  const { definition } = await mountSession([]);
  const theme = border => ({ fg: (color, text) => `\x1b[${color === "borderMuted" ? border : 37}m${text}\x1b[39m`, bold: text => text, italic: text => text });
  const args = { command: "echo one\necho two" }, result = { content: [{ type: "text", text: "one\ntwo" }] };
  const draw = (state, colors) => {
    const context = { state, args, toolCallId: "call", isPartial: false, isError: false, expanded: true, durationMs: 1200, invalidate() {} };
    return [definition.renderCall(args, colors, context), definition.renderResult(result, { expanded: true, isPartial: false }, colors, context)].flatMap(component => component.render(60));
  };
  const state = {};
  draw(state, theme(31));
  assert.deepEqual(draw(state, theme(32)), draw({}, theme(32)));
});

test("the header of a command with more lines has the colors its first line has alone", async () => {
  const { components: [one, more] } = await mountSession(["git log --oneline", "git log --oneline\necho done"]);
  const [short, long] = [one, more].map(row => row.render(120)[1]);
  assert.ok(long.startsWith(short), JSON.stringify([short, long]));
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
