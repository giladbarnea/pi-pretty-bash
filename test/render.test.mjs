import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { createAgentSession, createBashToolDefinition, DefaultResourceLoader, highlightCode, initTheme, SessionManager, SettingsManager, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import prettyBash from "../index.ts";

initTheme("dark", false);
const native = createBashToolDefinition(process.cwd());
let resolver;
const handlers = new Map();
await prettyBash({
  registerToolRenderer: (registered) => { resolver = registered; },
  on: (event, handler) => { handlers.set(event, handler); },
});
const renderers = resolver("bash", () => native);
let drawingTheme;
const definition = { ...native, ...renderers, renderResult: (result, options, theme, context) => { drawingTheme = theme; return renderers.renderResult(result, options, theme, context); } };

function render(command, output, { width = 80, expanded = false, isError = false, details, partial = false } = {}) {
  const component = new ToolExecutionComponent("bash", "fixture", { command }, { showImages: false }, definition, { requestRender() {} }, process.cwd());
  component.setExpanded(expanded);
  const result = { content: [{ type: "text", text: output }], details, isError, durationMs: partial ? undefined : 1200 };
  component.updateResult(result, partial);
  const lines = component.render(width);
  return { component, result, lines, plain: lines.map(stripVTControlCharacters).join("\n") };
}

function rowOf(lines, pattern) {
  return lines.find(line => pattern.test(stripVTControlCharacters(line)));
}

function colorCount(line) {
  return new Set(line.match(/\x1b\[(?:38;[^m]+|3[0-7])m/g)).size;
}

test("short commands have syntax colors and results use the old rich Bash box", () => {
  const command = 'name="Ada" printf "%s\\n" "$name"';
  const { lines, plain } = render(command, "Ada\n");
  assert.match(plain, /● Bash name="Ada" printf/, "The familiar rich Bash header must replace the native $ header");
  assert.match(plain, /┌─ ✓ · 1\.2s · 1 line/, "The result box must name success, duration and line count");
  assert.match(plain, /│ Ada\s+│/, "Actual output must appear inside its box without expanding");
  const commandLine = lines.find(line => stripVTControlCharacters(line).includes('name="Ada"'));
  const colors = new Set(commandLine.match(/\x1b\[(?:38;[^m]+|3[0-7])m/g));
  assert.ok(colors.size >= 3, `Short commands need token colors, not one accent color: ${colors.size} colors`);
  assert.equal((plain.match(/┌/g) ?? []).length, 1, "A short command must not gain an unnecessary command box");
});

// The surface text color (38;5;252) is the box default, not a token color.
const FOREGROUND = "\\x1b\\[(?!38;5;252m)(?:38;[0-9;]+|3[0-7])m(?:\\x1b\\[[0-9;]*m)*";

/** Whether `token` is drawn as one colored run, delimited by the escape that ends its color. */
function coloredToken(line, token) {
  return new RegExp(`${FOREGROUND}${token.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")}\\x1b`).test(line);
}

test("external commands, subcommands and flags are colored; ordinary arguments are not builtins", () => {
  const command = "git show --stat && printf '%s' test";
  const { lines, plain } = render(command, "ok");
  const header = lines.find(line => stripVTControlCharacters(line).includes("git show"));
  for (const token of ["git", "show", "--stat", "printf"]) assert.ok(coloredToken(header, token), `${token} must be one colored run: ${JSON.stringify(header)}`);
  assert.ok(!coloredToken(header, "test"), `The argument "test" must not be colored as the test builtin: ${JSON.stringify(header)}`);
  assert.ok(plain.includes(command), "Highlighting must preserve the command text");
});

test("colors stay aligned with their tokens after wide Unicode text", () => {
  const command = 'echo "שלום 🚀" --flag | grep -c 🚀';
  const { lines, plain } = render(command, "1");
  const header = lines.find(line => stripVTControlCharacters(line).includes("--flag"));
  for (const token of ['"שלום 🚀"', "--flag", "grep", "-c"]) assert.ok(coloredToken(header, token), `${token} must be one colored run: ${JSON.stringify(header)}`);
  assert.ok(plain.includes(command), "Highlighting must preserve the command text");
});

test("multiline input retains its numbered command box and complete text", () => {
  const command = '# Check services\nfor service in api worker; do\n  printf "%s\\n" "$service"\ndone';
  const { plain } = render(command, "api\nworker\n");
  assert.match(plain, /│\s+1 # Check services/, "Command line numbers must start at 1");
  assert.match(plain, /│\s+4 .*done/, "The last command line must remain visible");
  assert.equal((plain.match(/┌/g) ?? []).length, 2, "Multiline input and output must have separate boxes");
});

test("direct Bash paints labelled heredoc bodies in their language while streaming", () => {
  const header = "cat <<'PY'\n";
  const body = 'import json\nprint(json.dumps({"ok": True}))\n';
  const command = header + body + "PY\nprintf after";
  // Pi's Python keyword run; the box re-applies its surface color after each reset, so whole lines are not compared.
  const pythonKeyword = highlightCode("import json", "python")[0].split(" ")[0];
  const component = new ToolExecutionComponent("bash", "heredoc-stream", { command: "" }, { showImages: false }, definition, { requestRender() {} }, process.cwd());
  for (let length = header.length + "import json".length; length <= command.length; length++) {
    const prefix = command.slice(0, length);
    const args = { command: prefix };
    component.updateArgs(args);
    const rows = component.render(100);
    assert.equal(args.command, prefix, "Rendering must not mutate streamed arguments");
    assert.ok(rows.every(row => visibleWidth(row) <= 100));
    assert.ok(rows.some(row => row.includes(pythonKeyword)), `Direct Bash lost Python colors at prefix ${length}`);
  }
  const rendered = component.render(100).map(stripVTControlCharacters).join("\n");
  assert.match(rendered, /2 import json/);
  assert.match(rendered, /5 printf after/, "The command following the terminator remains visible");
});

test("node -e in a pipeline uses the same colors as a JavaScript heredoc", () => {
  const body = [
    "import { readFile } from 'node:fs/promises';",
    "const orders = JSON.parse(await readFile('orders.json', 'utf8'));",
    "for (const order of orders.filter(o => o.total > 100)) {",
    "  console.log(order.id, order.total); // large ones only",
    "}",
  ];
  const options = { expanded: true, width: 120 };
  const inline = render(`node --input-type=module -e "\n${body.join("\n")}\n" | sort -u`, "", options);
  const heredoc = render(`node --input-type=module <<'EOF' | sort -u\n${body.join("\n")}\nEOF`, "", options);
  const rows = draw => draw.lines.filter(line => /│\s+[2-6] /.test(stripVTControlCharacters(line)));
  assert.equal(rows(inline).length, body.length);
  assert.deepEqual(rows(inline), rows(heredoc), "The quoted script must draw exactly like the heredoc body");
  assert.match(inline.plain, /│\s+1 node --input-type=module -e "\s+│/);
  assert.match(inline.plain, /│\s+7 " \| sort -u\s+│/);
});

test("a long list of inline scripts colors in one responsive draw", () => {
  const command = Array(860).fill("node -e '1'").join(" && ");
  const startedAt = performance.now();
  const { lines } = render(command, "", { expanded: true, width: 120 });
  const elapsed = performance.now() - startedAt;
  assert.ok(elapsed < 1_000, `Drawing the list took ${elapsed.toFixed(0)} ms`);
  const number = highlightCode("1", "javascript")[0];
  const coloredScripts = lines.join("\n").split(number).length - 1;
  assert.equal(coloredScripts, 860, "The list should draw every script with JavaScript colors");
});

test("direct Bash keeps JavaScript colors on a JS body line that starts with the label", () => {
  const { lines, plain } = render("node <<'JS'\nJSON.stringify({a: true});\nJS\nprintf after", "");
  const bodyRow = lines.find(line => /│\s+2 JSON\.stringify/.test(stripVTControlCharacters(line)));
  const javascriptTrue = highlightCode("true", "javascript")[0];
  assert.ok(bodyRow.includes(javascriptTrue), `The body line must keep JavaScript colors: ${JSON.stringify(bodyRow)}`);
  assert.match(plain, /4 printf after/);
});

test("direct Bash ends a <<- Python body at its tab-indented terminator", () => {
  const { lines, plain } = render("cat <<-'PY'\n\timport os\n\tPYTHONPATH = 1\n\tprint(True)\n\tPY\nprintf after", "");
  const pythonPrint = highlightCode("print", "python")[0];
  const printRow = lines.find(line => /│\s+4\s+print\(True\)/.test(stripVTControlCharacters(line)));
  assert.ok(printRow.includes(pythonPrint), `The body after a label-prefixed line must keep Python colors: ${JSON.stringify(printRow)}`);
  assert.match(plain, /6 printf after/);
});

test("direct Bash keeps Python colors past indented label lines that Bash treats as body text", () => {
  const pythonTrue = highlightCode("True", "python")[0];
  for (const command of [
    "cat <<'PY'\nvalue = 1\n  PY\nvalue = True\nPY\nprintf after",
    "cat <<'PY'\nvalue = 1\n\tPY\nvalue = True\nPY\nprintf after",
    "cat <<-'PY'\n\tvalue = 1\n  PY\n\tvalue = True\n\tPY\nprintf after",
  ]) {
    const { lines, plain } = render(command, "");
    const trueRow = lines.find(line => /│\s+4\s+value = True/.test(stripVTControlCharacters(line)));
    assert.ok(trueRow?.includes(pythonTrue), `The body after the indented label must keep Python colors: ${JSON.stringify(command)} → ${JSON.stringify(trueRow)}`);
    assert.equal(rowOf(lines, /│\s+6 printf after/), rowOf(render("true\n".repeat(5) + "printf after", "").lines, /│\s+6 printf after/), `The command after the real terminator keeps Bash colors: ${JSON.stringify(command)}`);
  }
});

test("direct Bash ends a <<- body at its tab-indented terminator although the display expands tabs", () => {
  const { lines } = render("cat <<-'PY'\n\tvalue = True\n\tPY\nprintf after", "");
  assert.equal(rowOf(lines, /│\s+4 printf after/), rowOf(render("true\n".repeat(3) + "printf after", "").lines, /│\s+4 printf after/), "The command after the tab-indented terminator keeps Bash colors");
});

test("direct Bash ends a <<- body on a numbered descriptor at its tab-indented terminator", () => {
  const { lines } = render("exec 3<<-'PY'\n\tvalue = True\n\tPY\nprintf after", "");
  assert.equal(rowOf(lines, /│\s+4 printf after/), rowOf(render("true\n".repeat(3) + "printf after", "").lines, /│\s+4 printf after/), "The command after the tab-indented terminator keeps Bash colors");
});

test("a literal tab draws exactly like its three displayed spaces at the plain-text size cutoff", () => {
  const padding = "x".repeat(16_383 - "true\nprintf '%s' '\t'\nprintf after".length);
  const command = `true\nprintf '%s' '${padding}\t'\nprintf after`;
  assert.equal(command.length, 16_383);
  assert.deepEqual(render(command, "", { width: 90 }).lines, render(command.replace("\t", "   "), "", { width: 90 }).lines, "Tabs must not move the size cutoff");
});

test("direct Bash keeps quoted EOF heredocs as Bash strings", () => {
  const { lines } = render("cat <<'EOF'\nimport json\nEOF", "import json");
  const bodyRow = lines.find(line => /│\s+2 import json/.test(stripVTControlCharacters(line)));
  assert.ok(!bodyRow.includes(highlightCode("import json", "python")[0].split(" ")[0]), `An unlabelled body must not get Python colors: ${JSON.stringify(bodyRow)}`);
});

test("direct Bash keeps complete source and layout for a long body, colored in its language", () => {
  const command = "cat <<'PY'\n" + "print(True)\n".repeat(400) + "PY\nprintf END";
  const { lines, plain, result } = render(command, "unchanged result", { width: 60, expanded: true });
  const bodyRows = lines.filter(line => /│\s+\d+ print\(True\)/.test(stripVTControlCharacters(line)));
  assert.equal(bodyRows.length, 400, "Every body line must remain inspectable");
  assert.ok(bodyRows.every(line => line.includes(highlightCode("print(True)", "python")[0])), "Every line of a long body must get Python colors");
  assert.match(plain, /402 PY/);
  assert.match(plain, /403 printf END/);
  assert.ok(lines.every(line => visibleWidth(line) <= 60));
  assert.equal(result.content[0].text, "unchanged result");
});

test("long single-line commands wrap without losing their end", () => {
  const command = 'printf "%s\\n" ' + '"padding" '.repeat(20) + '"COMMAND_END"';
  for (const expanded of [false, true]) {
    const { plain } = render(command, "result", { expanded, width: 44 });
    assert.ok(plain.includes('"COMMAND_END"'), "The complete command must remain inspectable in both views");
    assert.doesNotMatch(plain, /│\s+1 printf/, "A single-line command must not get a meaningless number gutter");
  }
});

for (const expanded of [false, true]) {
  for (const width of [40, 80]) {
    test(`JSON gets colors without changing data (expanded=${expanded}, width=${width})`, () => {
      const output = '{\n  "status": "ok",\n  "checks": 12,\n  "cached": false\n}';
      const { lines, plain, result } = render("jq . result.json", output, { expanded, width });
      assert.equal(result.content[0].text, output, "Display must not change the result sent to the model");
      assert.match(plain, /"status": "ok"/, "JSON spacing and values must survive rendering");
      const row = lines.find(line => stripVTControlCharacters(line).includes('"status"'));
      assert.ok(colorCount(row) >= 3, "JSON strings and keys must not be one plain output color");
    });
  }
}

test("streamed output stays visible and receives JSON colors only on completion", () => {
  const output = '{"status":"ok"}';
  const { component, lines } = render("query", output, { partial: true });
  const partialRow = lines.find(line => stripVTControlCharacters(line).includes(output));
  assert.ok(partialRow, "Partial output must be shown immediately");
  const partialColors = colorCount(partialRow);
  component.updateResult({ content: [{ type: "text", text: output }], details: undefined, isError: false, durationMs: 1200 });
  const finalRow = component.render(80).find(line => stripVTControlCharacters(line).includes(output));
  assert.ok(colorCount(finalRow) > partialColors, "Only the complete JSON result should be syntax highlighted");
});

for (const output of ["hello world", "enabled: true\ncount: 3", "<enabled>true</enabled>"]) {
  test(`unrecognized output stays plain: ${output.split("\n")[0]}`, () => {
    const { lines, result } = render("inspect", output);
    assert.equal(result.content[0].text, output);
    const row = lines.find(line => stripVTControlCharacters(line).includes(output.split("\n")[0]));
    assert.ok(colorCount(row) <= 2, "Do not guess additional output languages");
  });
}

test("collapsed output keeps ten visual tail rows and expansion reveals the start", () => {
  const output = Array.from({ length: 30 }, (_, index) => `row-${index + 1}`).join("\n");
  const collapsed = render("inspect", output, { width: 60 });
  assert.match(collapsed.plain, /20 earlier lines/, "The hidden-line count must describe the omitted rows");
  assert.doesNotMatch(collapsed.plain, /│ row-1\s/, "Collapsed output must keep the tail, not the beginning");
  assert.match(collapsed.plain, /│ row-30\s/, "The final output row must stay visible");
  const expanded = render("inspect", output, { width: 60, expanded: true });
  assert.match(expanded.plain, /│ row-1\s/, "Expansion must reveal the first output row");
  assert.doesNotMatch(expanded.plain, /earlier lines/);
});

for (const width of [40, 80, 120]) {
  test(`Pi's collapse toggle shortens and restores both input and output (width=${width})`, () => {
    const command = Array.from({ length: 30 }, (_, index) => `echo cmd-${index + 1}`).join("\n");
    const output = Array.from({ length: 30 }, (_, index) => `row-${index + 1}`).join("\n");
    const { component } = render(command, output, { width });
    const draw = () => component.render(width).map(stripVTControlCharacters).join("\n");
    for (const expanded of [false, true, false, true]) {
      component.setExpanded(expanded);
      const plain = draw();
      const shown = name => Array.from({ length: 30 }, (_, index) => index + 1).filter(number => new RegExp(`│\\s*(\\d+ echo )?${name}-${number}\\s`).test(plain));
      const everyLine = Array.from({ length: 30 }, (_, index) => index + 1);
      assert.deepEqual(shown("cmd"), expanded ? everyLine : [1, 2, 3, 4, 5, 26, 27, 28, 29, 30], "Collapsed input keeps its start and end; expanded input is complete");
      assert.equal(/… 20 more lines · .*to expand/.test(plain), !expanded, "Only collapsed input names its hidden middle lines");
      assert.deepEqual(shown("row"), expanded ? everyLine : everyLine.slice(20), "Collapsed output keeps its tail; expanded output is complete");
      assert.equal(/… 20 earlier lines/.test(plain), !expanded, "Only collapsed output names its hidden earlier lines");
      assert.ok(component.render(width).every(line => visibleWidth(line) <= width), `Every row must fit width ${width}`);
    }
  });
}

test("collapsed condensed chains hide their formatted middle rows and keep both ends", () => {
  const command = `printf COMMAND_START; ${'printf "padding"; '.repeat(60)}printf COMMAND_END`;
  for (const width of [44, 80]) {
    const collapsed = render(command, "result", { width });
    assert.match(collapsed.plain, /COMMAND_START/, "The command's beginning must stay visible");
    assert.match(collapsed.plain, /COMMAND_END/, "The command's end must stay visible");
    assert.match(collapsed.plain, /… \d+ more lines · .*to expand/, "The hidden middle must be named");
    assert.ok(collapsed.lines.length < render(command, "result", { width, expanded: true }).lines.length, "Collapsing must shorten the input box");
  }
});

test("collapsed input of ten rows or fewer is not truncated", () => {
  const command = Array.from({ length: 10 }, (_, index) => `echo cmd-${index + 1}`).join("\n");
  const { plain } = render(command, "result", { width: 60 });
  assert.match(plain, /│\s+1 echo cmd-1\s/);
  assert.match(plain, /│\s+10 echo cmd-10\s/);
  assert.doesNotMatch(plain, /more lines/, "Input that fits the preview needs no hint");
});

test("success output that resembles a failure footer stays successful and visible", () => {
  const { plain } = render("echo status", "Command exited with code 99");
  assert.match(plain, /┌─ ✓/, "The actual error flag, not output text, determines success");
  assert.match(plain, /│ Command exited with code 99/, "Do not consume text as metadata on success");
  assert.doesNotMatch(plain, /✗/);
});

for (const [footer, caption] of [
  ["Command exited with code 7", "✗ exit 7"],
  ["Command aborted", "✗ aborted"],
  ["Command timed out after 3 seconds", "✗ timeout 3s"],
  ["Command timed out after 1 seconds. The shell exited with code 0 after 0.1 seconds, but background processes it started kept writing output until the timeout.", "✗ timeout 1s"],
]) {
  test(`failed calls show their status once: ${caption}`, () => {
    const { plain } = render("failing command", `diagnostic\n\n${footer}`, { isError: true });
    assert.ok(plain.includes(caption), "The error caption must retain the reason");
    assert.match(plain, /│ diagnostic\s+│/, "The command's diagnostic output must remain visible");
    assert.ok(!plain.includes(footer), "The footer should become a caption, not duplicated output");
  });
}

for (const [output, caption] of [
  ["Command exited with code 7", "✗ exit 7"],
  ["Command aborted", "✗ aborted"],
  ["Command timed out after 3 seconds", "✗ timeout 3s"],
  ["Operation aborted", "✗ failed"],
]) {
  test(`a failed call's header bullet is red and its caption stays red: ${caption}`, () => {
    const { lines } = render("failing command", output, { isError: true });
    assert.ok(rowOf(lines, /● Bash/).includes(drawingTheme.fg("error", "● ")), `The header bullet must use the error color: ${JSON.stringify(rowOf(lines, /● Bash/))}`);
    assert.ok(lines.some(line => line.includes(drawingTheme.fg("error", caption))), `Expected the red ${caption} caption in ${JSON.stringify(lines)}`);
  });
}

test("a successful call's header bullet stays the accent color, even when its output reads like a failure", () => {
  for (const output of ["ok", "Command exited with code 99"]) {
    const { lines } = render("echo status", output);
    assert.ok(rowOf(lines, /● Bash/).includes(drawingTheme.fg("accent", "● ")), `The header bullet must use the accent color: ${JSON.stringify(rowOf(lines, /● Bash/))}`);
    assert.ok(rowOf(lines, /┌─ ✓/).includes(drawingTheme.fg("success", "✓")), "The caption keeps its green status");
  }
});

test("a running call's header bullet stays the warning color until its result arrives", () => {
  const component = new ToolExecutionComponent("bash", "running", { command: "long command" }, { showImages: false }, definition, { requestRender() {} }, process.cwd());
  component.markExecutionStarted();
  component.updateResult({ content: [{ type: "text", text: "partial" }], details: undefined, isError: false }, true);
  const lines = component.render(80);
  assert.ok(rowOf(lines, /● Bash/).includes(drawingTheme.fg("warning", "● ")), `A running bullet must use the warning color: ${JSON.stringify(rowOf(lines, /● Bash/))}`);
  assert.ok(rowOf(lines, /┌─ running/).includes(drawingTheme.fg("warning", "running")), "The running caption is unchanged");
  component.updateResult({ content: [{ type: "text", text: "Command exited with code 1" }], details: undefined, isError: true });
  assert.ok(rowOf(component.render(80), /● Bash/).includes(drawingTheme.fg("error", "● ")), "The bullet turns red once the failed result arrives");
});

test("truncated results retain the complete-output path and accurate summary", () => {
  const details = { fullOutputPath: "/tmp/complete-output.txt", truncation: { truncated: true, outputLines: 1, totalLines: 500 } };
  const { plain } = render("large command", "kept\n\n[Showing lines 500-500 of 500. Full output: /tmp/complete-output.txt]", { details });
  assert.match(plain, /1\/500 lines · truncated/, "The caption must use the producer's truncation metadata");
  assert.match(plain, /Full output: \/tmp\/complete-output.txt/, "The complete output must remain findable");
  assert.doesNotMatch(plain, /\[Showing lines/, "Do not repeat the producer's truncation footer inside the box");
});

test("Pi's own truncation shows a dimmed returned/total size after the truncated label", async () => {
  const result = await native.execute("large", { command: "seq 1 100000" }, undefined, undefined, { cwd: process.cwd(), sessionManager: SessionManager.inMemory(process.cwd()) });
  const { lines, plain } = render("seq 1 100000", result.content[0].text, { details: result.details });
  assert.match(plain, /2000\/100000 lines · truncated 11\.7 kB \/ 575\.1 kB ─/, "12,000 of 588,895 bytes must read as 11.7 kB / 575.1 kB right after truncated");
  const caption = lines.find(line => stripVTControlCharacters(line).includes("truncated"));
  assert.ok(caption.includes(`${drawingTheme.fg("warning", "truncated")} ${drawingTheme.fg("dim", "11.7 kB / 575.1 kB")}`), `The size must be dim and follow the yellow label: ${JSON.stringify(caption)}`);
});

test("sampled truncation from another producer shows its returned/total size", () => {
  const details = { truncation: { truncated: true, outputLines: 2, totalLines: 2, outputBytes: 5120, totalBytes: 28000 } };
  const { plain } = render("one long line", "head … tail\nend", { details });
  assert.match(plain, /2\/2 lines · truncated 5\.0 kB \/ 27\.3 kB ─/);
});

test("untruncated results show no size indicator", () => {
  const details = { truncation: { truncated: false, outputLines: 1, totalLines: 1, outputBytes: 3, totalBytes: 3 } };
  const { plain } = render("echo ok", "ok\n", { details });
  assert.match(plain, /┌─ ✓ · 1\.2s · 1 line ─/);
  assert.doesNotMatch(plain, /kB/);
});

test("empty output has a compact success summary", () => {
  const { plain } = render("true", "");
  assert.match(plain, /✓ · 1\.2s · no output/);
  assert.doesNotMatch(plain, /┌/, "Do not draw an empty output box");
});

test("terminal controls in output are display-only data, not terminal instructions", () => {
  const output = "before\x1b[2Jcleared\x1b[5Aup\x1b]0;evil-title\x07\x1b[31mred\x1b[0m\x00\x07bell after";
  for (const partial of [false, true]) {
    const { lines, plain, result } = render("printf ...", output, { partial, expanded: true });
    const withoutStyles = lines.join("\n").replace(/\x1b\[[\d;]*m/g, "");
    assert.doesNotMatch(withoutStyles, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/, "Only renderer-generated styling may reach terminal rows");
    assert.match(plain, /beforeclearedupredbell after/, "Visible output must survive removing terminal instructions");
    assert.equal(result.content[0].text, output, "Sanitization must not change model-facing output");
    assert.ok(!lines.join("\n").includes("\x1b[31m"), "Source-provided color sequences must not survive");
  }
});

test("command input and recovery paths cannot inject terminal controls", () => {
  const controls = "\x1b[2J\x1b[5A\x1b]52;c;YWJj\x07\x00\x07\x08\x7f\x9b2J";
  const command = `printf 'hello${controls} world'\necho END`;
  const details = { fullOutputPath: `/tmp/${controls}result.txt` };
  const before = structuredClone(details);
  for (const width of [20, 80]) {
    const { lines, result } = render(command, "safe", { details, expanded: true, width });
    const withoutStyles = lines.join("\n").replace(/\x1b\[[\d;]*m/g, "");
    assert.doesNotMatch(withoutStyles, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/, "Commands and metadata are untrusted display text too");
    assert.deepEqual(result.details, before, "Rendering must not mutate producer metadata");
    assert.ok(lines.every(line => visibleWidth(line) <= width));
  }
});

test("streamed non-numeric timeouts cannot inject terminal instructions before validation", () => {
  const payload = "\x1b]0;PWNED-TITLE\x07\x1b]52;c;UE9JU09O\x07\x1b[2J";
  const component = new ToolExecutionComponent("bash", "streamed-timeout", { command: "echo hi" }, { showImages: false }, definition, { requestRender() {} }, process.cwd());
  for (const command of ["echo hi", ["echo hi"]]) {
    const args = { command, timeout: payload };
    const original = structuredClone(args);
    for (const expanded of [false, true]) {
      component.setExpanded(expanded);
      component.updateArgs(args);
      const withoutStyles = component.render(100).join("\n").replace(/\x1b\[[\d;]*m/g, "");
      assert.match(withoutStyles, /● Bash echo hi/, `An unvalidated command still uses the Bash renderer (expanded=${expanded})`);
      assert.doesNotMatch(withoutStyles, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/, "Partial arguments are unvalidated and must not control the terminal");
      assert.doesNotMatch(withoutStyles, /PWNED-TITLE|timeout/, "A non-numeric timeout must not become a timeout caption");
    }
    assert.deepEqual(args, original, "Drawing must leave validation of the actual arguments to Pi");
  }
  component.updateArgs({ command: "echo hi", timeout: 30 });
  assert.match(component.render(100).map(stripVTControlCharacters).join("\n"), /timeout 30s/, "Valid numeric timeouts must remain visible");
});

test("Unicode and ANSI output stay inside narrow terminal widths", () => {
  for (const width of [1, 2, 8, 20, 80]) {
    const { lines } = render('printf "שלום 世界"', "שלום 世界\n\x1b[31mred diagnostic\x1b[0m", { width });
    assert.ok(lines.every(line => visibleWidth(line) <= width), `Every rendered row must fit width ${width}`);
  }
});

test("oversized JSON stays complete and skips syntax highlighting", () => {
  for (const payload of ["x".repeat(210000), "א".repeat(110000)]) {
    const output = JSON.stringify({ payload, enabled: true }, null, 2);
    const { lines, result, plain } = render("large JSON", output, { expanded: true });
    assert.equal(result.content[0].text, output, "The display must not change large model-facing output");
    assert.match(plain, /"enabled": true/, "Expanded output must retain the final field");
    const row = lines.find(line => stripVTControlCharacters(line).includes('"enabled"'));
    assert.ok(colorCount(row) <= 2, "Oversized JSON must use plain output colors");
  }
});

test("the 200 KiB JSON boundary retains syntax colors", () => {
  const empty = JSON.stringify({ payload: "", enabled: true }, null, 2);
  const output = JSON.stringify({ payload: "x".repeat(200 * 1024 - Buffer.byteLength(empty)), enabled: true }, null, 2);
  assert.equal(Buffer.byteLength(output), 200 * 1024);
  const { lines } = render("JSON boundary", output);
  const row = lines.find(line => stripVTControlCharacters(line).includes('"enabled"'));
  assert.ok(colorCount(row) >= 3, "JSON exactly at 200 KiB must still get syntax colors");
});

/** The output box's rows, colors stripped, after asserting each shows exactly its output line followed only by padding. */
function assertVisibleLines(lines, output) {
  const plain = lines.map(stripVTControlCharacters);
  const top = plain.findIndex(line => line.trimStart().startsWith("┌─"));
  const bottom = plain.findIndex((line, index) => index > top && line.trimStart().startsWith("└"));
  const rows = lines.slice(top + 1, bottom);
  const expected = output.split("\n");
  assert.equal(rows.length, expected.length, "Every output line must be one row: no lines joined or split");
  rows.forEach((row, index) => {
    const shown = /^\s*│ (.*) │$/.exec(stripVTControlCharacters(row))[1];
    assert.ok(shown.startsWith(expected[index]) && !shown.slice(expected[index].length).trim(), `Row ${index} must show its line byte for byte: ${JSON.stringify(shown)} vs ${JSON.stringify(expected[index])}`);
  });
  return rows;
}

const JSON_LINES = {
  "gh api --jq": '{"number":12,"title":"Fix <JSON> & \\"lines\\" \\u00e9","state":"open"}\n{"number":13,"title":"Keep  spacing","draft":false}',
  "jq -c": '{"name":"a","tags":["x","y"]}\n[1, 2,  3]\n  {"nested":{"ok":true,"none":null,"n":-0.5e3}}',
  "--format json logs with blank lines": '{"level":"info","msg":"start"}\n\n{"level":"warn","ms":1200}\n   \n{"level":"info","msg":"done"}',
};

for (const [name, output] of Object.entries(JSON_LINES)) {
  test(`JSON Lines color each line as written: ${name}`, () => {
    const { lines, result } = render("jsonl", output, { expanded: true, width: 120 });
    assert.equal(result.content[0].text, output, "Display must not change the result sent to the model");
    const rows = assertVisibleLines(lines, output);
    output.split("\n").forEach((line, index) => {
      if (!line.trim()) return;
      assert.ok(rows[index].includes(highlightCode(line, "json")[0]), `Line ${index} must carry its own JSON colors: ${JSON.stringify(rows[index])}`);
      assert.ok(!rows[index].includes(drawingTheme.fg("toolOutput", line)), `Line ${index} must not be plain output`);
    });
  });
}

const SEQ_10 = Array.from({ length: 10 }, (_, index) => String(index + 1)).join("\n");
for (const [name, output, options] of [
  ["one non-JSON line", '{"id":1}\nnot json\n{"id":2}'],
  ["seq 10", SEQ_10],
  ["a list of strings", '"alpha"\n"beta"\n"gamma"'],
  ["a column of booleans", "true\nfalse\nnull"],
  ["a running result", JSON_LINES["jq -c"], { partial: true }],
  ["a truncated result", JSON_LINES["jq -c"], { details: { truncation: { truncated: true, outputLines: 3, totalLines: 3, outputBytes: 81, totalBytes: 81 } } }],
]) {
  test(`output that is not finished JSON Lines stays plain: ${name}`, () => {
    const { lines, result } = render("inspect", output, { expanded: true, width: 120, ...options });
    assert.equal(result.content[0].text, output);
    const rows = assertVisibleLines(lines, output);
    output.split("\n").forEach((line, index) => assert.ok(rows[index].includes(drawingTheme.fg("toolOutput", line)), `Line ${index} must stay plain output: ${JSON.stringify(rows[index])}`));
  });
}

test("one whole JSON value keeps its whole-value colors", () => {
  const output = '{"a": 1,\n "b": [true, null]}';
  const { lines } = render("jq . small.json", output, { expanded: true, width: 120 });
  const rows = assertVisibleLines(lines, output);
  highlightCode(output, "json").forEach((line, index) => assert.ok(rows[index].includes(line), `Row ${index} must keep the whole value's colors`));
});

test("JSON Lines color only within the 200 KiB budget", () => {
  const last = '{"last":true}';
  const sized = bytes => `{"pad":"${"x".repeat(bytes - '{"pad":""}\n'.length - last.length)}"}\n${last}`;
  assert.equal(Buffer.byteLength(sized(200 * 1024)), 200 * 1024);
  const row = output => render("jsonl", output).lines.find(line => stripVTControlCharacters(line).includes(last));
  assert.ok(row(sized(200 * 1024)).includes(highlightCode(last, "json")[0]), "JSON Lines exactly at 200 KiB must still get colors");
  assert.ok(row(sized(200 * 1024 + 1)).includes(drawingTheme.fg("toolOutput", last)), "JSON Lines one byte over 200 KiB must stay plain");
});

test("redrawing a JSON Lines result does not parse its lines again", () => {
  const output = Array.from({ length: 50 }, (_, index) => JSON.stringify({ index })).join("\n");
  const { component } = render("jsonl", output);
  const parse = JSON.parse;
  let parses = 0;
  JSON.parse = (...args) => { parses++; return parse(...args); };
  try {
    component.invalidate();
    component.render(80);
  } finally {
    JSON.parse = parse;
  }
  assert.ok(parses <= 1, `A redraw may repeat only the whole-JSON check, not one parse per line: ${parses} parses`);
});

test("a theme change recolors a redrawn JSON Lines result", () => {
  const output = JSON_LINES["jq -c"];
  const { component, lines: dark } = render("jsonl", output, { expanded: true });
  try {
    initTheme("light", false);
    component.invalidate();
    const redrawn = component.render(80);
    assert.notDeepEqual(redrawn, dark, "The fixture's themes must draw differently");
    assert.deepEqual(redrawn, render("jsonl", output, { expanded: true }).lines, "After a theme change, a redraw must match a fresh render");
  } finally {
    initTheme("dark", false);
  }
});

test("live timers stop at completion and interruption", (context) => {
  context.mock.timers.enable({ apis: ["setInterval", "Date"] });
  let redraws = 0;
  const component = new ToolExecutionComponent("bash", "live", { command: "long command" }, {}, definition, { requestRender() { redraws++; } }, process.cwd());
  component.markExecutionStarted();
  const started = redraws;
  context.mock.timers.tick(2000);
  assert.equal(redraws - started, 2, "A running call must update elapsed time");
  handlers.get("agent_end")();
  const interrupted = redraws;
  component.invalidate();
  context.mock.timers.tick(2000);
  assert.equal(redraws, interrupted, "An interrupted call must not keep or restart its timer");
  const second = new ToolExecutionComponent("bash", "finished", { command: "short command" }, {}, definition, { requestRender() { redraws++; } }, process.cwd());
  second.markExecutionStarted();
  second.updateResult({ content: [{ type: "text", text: "done" }], details: undefined, isError: false });
  const finished = redraws;
  context.mock.timers.tick(2000);
  assert.equal(redraws, finished, "Completed calls must release their timers");
  handlers.get("session_shutdown")({ type: "session_shutdown", reason: "quit" });
});

test("pretty-bash owns only its renderer, not execution or other tools", () => {
  const other = { renderShell: "default" };
  assert.equal(resolver("read", () => other), other);
  const chosen = resolver("bash", () => ({ renderShell: "default", renderCall() { throw new Error("wrong renderer"); } }));
  assert.equal(chosen.renderShell, "self", "Rich Bash must own its box layout instead of inheriting another renderer's shell");
  assert.equal(chosen.execute, undefined);
  assert.equal(chosen.parameters, undefined);
});

for (const ownerFirst of [true, false]) {
  test(`real Pi keeps the customized Bash tool (ownerFirst=${ownerFirst})`, async () => {
    const directory = mkdtempSync(join(tmpdir(), "pretty-bash-owner-"));
    const original = createBashToolDefinition(directory);
    const owned = { ...original, parameters: { ...original.parameters, properties: { ...original.parameters.properties, forceFull: { type: "boolean" } } } };
    const owner = pi => pi.registerTool(owned);
    const settingsManager = SettingsManager.inMemory({});
    const loader = new DefaultResourceLoader({ cwd: directory, agentDir: directory, settingsManager, noExtensions: true, noSkills: true, noThemes: true, noContextFiles: true, noPromptTemplates: true, extensionFactories: ownerFirst ? [owner, prettyBash] : [prettyBash, owner] });
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, [], "Renderer and execution owner must coexist without diagnostics");
    const { session } = await createAgentSession({ cwd: directory, resourceLoader: loader, settingsManager, sessionManager: SessionManager.inMemory(directory) });
    try {
      assert.equal(session.getToolDefinition("bash"), owned, "The complete customized tool definition must remain with its owner");
      const bash = session.agent.state.tools.find(tool => tool.name === "bash");
      const result = await bash.execute("real-bash", { command: 'printf "%s" "$PI_SESSION_ID"', forceFull: true });
      assert.equal(result.structuredContent.output, session.sessionManager.getSessionId(), "Execution must preserve Pi session metadata");
      const drawing = session.extensionRunner.resolveToolRenderers("bash", () => owned);
      const component = new ToolExecutionComponent("bash", "real-bash", { command: "session identity" }, { showImages: false }, drawing, { requestRender() {} }, directory);
      component.updateResult({ ...result, isError: false });
      assert.match(component.render(80).map(stripVTControlCharacters).join("\n"), /┌─ ✓/, "The independently registered renderer must draw the actual result");
    } finally {
      session.dispose();
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
