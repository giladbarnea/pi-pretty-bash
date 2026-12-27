import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { createAgentSession, createBashToolDefinition, DefaultResourceLoader, highlightCode, initTheme, SessionManager, SettingsManager, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import prettyBash from "../index.ts";

initTheme("dark", false);

// The request Pretty Codemode answers with its JavaScript formatter; this stand-in plays Codemode's part.
const CHANNEL = "pi-pretty-bash:javascript-formatter";
const COMPACT = "const a={b:1};console.log(a.b);";
const COMMAND = `node <<'JS'\n${COMPACT}\nJS\necho done`;
// What a JavaScript formatter makes of COMPACT; like dprint, it ends the text with a newline.
const FORMATTED = "const a = { b: 1 };\nconsole.log(a.b);\n";

/** A formatter that knows only COMPACT and declines everything else, recording every call. */
function stubFormatter() {
  const calls = [];
  return { calls, format: source => { calls.push(source); return source.trim() === COMPACT ? FORMATTED : source; } };
}

// Codemode also lends its newest-256 window over call IDs; this stand-in keeps the newest `limit` of the IDs it is given.
const newestWindow = (limit = 256) => () => {
  let ids = [];
  return { sync(list) { ids = [...list]; }, add(id) { ids.push(id); }, includes: id => ids.slice(-limit).includes(id) };
};
const codemode = (format, createPreviewWindow = newestWindow()) => pi => {
  pi.events.on(CHANNEL, request => { request.format = format; request.createPreviewWindow = createPreviewWindow; });
};

/** An assistant message as Pi saves it, calling `name` with `id`. */
const savedCall = (id, name = "bash", args = { command: COMMAND }) => ({
  role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }], api: "fixture", provider: "fixture", model: "fixture",
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: "toolUse", timestamp: Date.now(),
});

/** Run `use` on a real Pi session whose saved history holds `saved` assistant messages. */
async function withSession(factories, use, saved = []) {
  const directory = mkdtempSync(join(tmpdir(), "pretty-bash-format-"));
  const settingsManager = SettingsManager.inMemory({});
  const loader = new DefaultResourceLoader({ cwd: directory, agentDir: directory, settingsManager, noExtensions: true, noSkills: true, noThemes: true, noContextFiles: true, noPromptTemplates: true, extensionFactories: factories });
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, []);
  const sessionManager = SessionManager.inMemory(directory);
  for (const message of saved) sessionManager.appendMessage(message);
  const { session } = await createAgentSession({ cwd: directory, resourceLoader: loader, settingsManager, sessionManager });
  try {
    await session.bindExtensions({});
    const native = createBashToolDefinition(directory);
    const definition = { ...native, ...session.extensionRunner.resolveToolRenderers("bash", () => native) };
    const call = (args, { argsComplete = true, id = "fixture" } = {}) => {
      const component = new ToolExecutionComponent("bash", id, args, { showImages: false }, definition, { requestRender() {} }, directory);
      component.setExpanded(true);
      if (argsComplete) component.setArgsComplete();
      return { component, plain: (width = 100) => component.render(width).map(stripVTControlCharacters).join("\n") };
    };
    await use({ call, session });
  } finally {
    session.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
}

const formattedBody = /│\s+2 const a = \{ b: 1 \};\s+│\n│\s+3 console\.log\(a\.b\);\s+│\n│\s+4 JS\s+│\n│\s+5 echo done/;
const originalBody = /│\s+2 const a=\{b:1\};console\.log\(a\.b\);\s+│\n│\s+3 JS\s+│\n│\s+4 echo done/;

for (const codemodeFirst of [false, true]) {
  test(`a complete JS heredoc shows Codemode's formatting when Codemode offers its formatter (codemodeFirst=${codemodeFirst})`, async () => {
    const { calls, format } = stubFormatter();
    await withSession(codemodeFirst ? [codemode(format), prettyBash] : [prettyBash, codemode(format)], ({ call }) => {
      const plain = call({ command: COMMAND }).plain();
      assert.match(plain, formattedBody, `The body must be drawn as the formatter returned it:\n${plain}`);
      assert.deepEqual(calls.map(body => body.trim()), [COMPACT], "The formatter must receive exactly the heredoc body");
    });
  });
}

test("without Codemode, a complete JS heredoc keeps its original text", async () => {
  await withSession([prettyBash], ({ call }) => {
    const plain = call({ command: COMMAND }).plain();
    assert.match(plain, originalBody, `The body must stay as written:\n${plain}`);
  });
});

test("nothing is formatted while the arguments stream or before the closing delimiter", async () => {
  const { calls, format } = stubFormatter();
  await withSession([prettyBash, codemode(format)], ({ call }) => {
    const streaming = call({ command: "" }, { argsComplete: false });
    for (let length = 1; length <= COMMAND.length; length++) {
      streaming.component.updateArgs({ command: COMMAND.slice(0, length) });
      assert.doesNotMatch(streaming.plain(), /const a = \{/, `Prefix ${length} must not be drawn formatted`);
    }
    assert.match(streaming.plain(), originalBody, "A fully delimited heredoc stays original while Pi still streams its arguments");
    assert.equal(calls.length, 0, "No formatter call may happen while the arguments stream");
    const unclosed = call({ command: `node <<'JS'\n${COMPACT}\nJ` });
    assert.match(unclosed.plain(), /2 const a=\{b:1\};console\.log\(a\.b\);/, "A heredoc without its closing delimiter stays original");
    assert.equal(calls.length, 0, "A heredoc without its closing delimiter is never formatted");
    streaming.component.setArgsComplete();
    assert.match(streaming.plain(), formattedBody, "Once Pi completes the arguments, the closed heredoc is formatted");
    assert.equal(calls.length, 1);
  });
});

test("a saved-history row, which Pi draws without completing its arguments, formats once its final result is set", async () => {
  const { calls, format } = stubFormatter();
  await withSession([prettyBash, codemode(format)], ({ call }) => {
    // As Pi's chat rebuild draws a saved call: full arguments, no setArgsComplete, then the saved result.
    const { component, plain } = call({ command: COMMAND }, { argsComplete: false });
    assert.match(plain(), originalBody, "Without a final result or complete arguments, the body stays original");
    component.updateResult({ content: [{ type: "text", text: "1\ndone" }], details: undefined, isError: false });
    assert.match(plain(), formattedBody, "A row with its final result had complete arguments, so its body is formatted");
    assert.equal(calls.length, 1);
  }, [savedCall("fixture")]);
});

/** Draw a saved call as Pi's chat rebuild does: full arguments, no setArgsComplete, then its saved result. */
function savedRow(call, id) {
  const row = call({ command: COMMAND }, { argsComplete: false, id });
  row.component.updateResult({ content: [{ type: "text", text: "1\ndone" }], details: undefined, isError: false });
  return row.plain();
}

test("only the newest 256 saved Bash calls format their JS heredocs; other tools do not count, and live rows always format", async () => {
  const { format } = stubFormatter();
  const saved = Array.from({ length: 257 }, (_, index) => savedCall(`saved-${index}`));
  saved.splice(100, 0, ...Array.from({ length: 10 }, (_, index) => savedCall(`read-${index}`, "read", { path: "x" })));
  await withSession([prettyBash, codemode(format)], ({ call }) => {
    assert.match(savedRow(call, "saved-0"), originalBody, "The 257th-newest saved Bash call shows its body as written");
    assert.match(savedRow(call, "saved-1"), formattedBody, "The 256th-newest saved Bash call is formatted");
    assert.match(savedRow(call, "saved-256"), formattedBody, "The newest saved Bash call is formatted");
    assert.match(call({ command: COMMAND }, { id: "live" }).plain(), formattedBody, "A live call formats once its arguments complete");
  }, saved);
});

test("exactly 256 saved Bash calls all format their JS heredocs", async () => {
  const { format } = stubFormatter();
  await withSession([prettyBash, codemode(format)], ({ call }) => {
    assert.match(savedRow(call, "saved-0"), formattedBody, "The oldest of 256 saved Bash calls is still formatted");
  }, Array.from({ length: 256 }, (_, index) => savedCall(`saved-${index}`)));
});

test("a stream aborted before the closing delimiter gets its final error result and stays original", async () => {
  const { calls, format } = stubFormatter();
  await withSession([prettyBash, codemode(format)], ({ call }) => {
    const { component, plain } = call({ command: `node <<'JS'\n${COMPACT}\nJ` }, { argsComplete: false });
    // As Pi ends an aborted assistant message: an error result, and no setArgsComplete.
    component.updateResult({ content: [{ type: "text", text: "Operation aborted" }], isError: true });
    assert.match(plain(), /2 const a=\{b:1\};console\.log\(a\.b\);/, "An unclosed body stays original");
    assert.equal(calls.length, 0, "An unclosed body is never offered to the formatter");
  });
});

test("redraws, width changes, expansion toggles and theme changes reuse one formatter call", async () => {
  const { calls, format } = stubFormatter();
  await withSession([prettyBash, codemode(format)], ({ call }) => {
    const { component, plain } = call({ command: COMMAND });
    try {
      for (const width of [100, 60, 100]) assert.match(plain(width), formattedBody);
      for (const expanded of [false, true, false, true]) {
        component.setExpanded(expanded);
        plain();
      }
      component.invalidate();
      plain();
      initTheme("light", false);
      component.invalidate();
      assert.match(plain(), formattedBody, "A theme change redraws the formatted body");
    } finally {
      initTheme("dark", false);
    }
    assert.equal(calls.length, 1, `One formatter call per body, got ${calls.length}`);
  });
});

test("a body the formatter declines stays original and is not offered again", async () => {
  const { calls, format } = stubFormatter();
  await withSession([prettyBash, codemode(format)], ({ call }) => {
    const { component, plain } = call({ command: "node <<'JS'\nconst = !;\nJS" });
    for (const expanded of [true, false, true]) {
      component.setExpanded(expanded);
      component.invalidate();
      assert.match(plain(), /2 const = !;/, "A declined body keeps its original text");
    }
    assert.deepEqual(calls.map(body => body.trim()), ["const = !;"], "The decline is cached: one call");
  });
});

test("only quoted JavaScript bodies in commands within the size limit reach the formatter, and a <<- terminator keeps its indented line", async () => {
  const { calls, format } = stubFormatter();
  await withSession([prettyBash, codemode(format)], ({ call }) => {
    for (const label of ["JS", "JAVASCRIPT", "NODE", "JXA"]) {
      assert.match(call({ command: `node <<'${label}'\n${COMPACT}\n${label}` }).plain(), /2 const a = \{ b: 1 \};\s+│\n│\s+3 console\.log\(a\.b\);/, `'${label}' bodies are JavaScript`);
    }
    assert.match(call({ command: `node --input-type=module <<'EOF'\n${COMPACT}\nEOF` }).plain(), /2 const a = \{ b: 1 \};\s+│\n│\s+3 console\.log\(a\.b\);/, "A body that node runs is JavaScript under any quoted marker");
    assert.match(call({ command: `node <<-'JS'\n\t${COMPACT}\n\tJS\necho done` }).plain(), /3 console\.log\(a\.b\);\s+│\n│\s+4 {4}JS\s+│\n│\s+5 echo done/, "The tab-indented terminator keeps its own indented line");
    assert.equal(calls.length, 6);
    const oversized = `${COMPACT}/*${"x".repeat(16_384)}*/`;
    for (const command of [`cat <<JS\n${COMPACT}\nJS`, `node <<'TS'\n${COMPACT}\nTS`, `node <<'JS'\n${oversized}\nJS`]) call({ command }).plain();
    assert.equal(calls.length, 6, "Unquoted, non-JavaScript and oversized bodies are never offered");
  });
});

test("a file that takes its JavaScript colors from its filename is shown as written", async () => {
  const { calls, format } = stubFormatter();
  await withSession([prettyBash, codemode(format)], ({ call }) => {
    const command = `cat > index.mjs <<'EOF'\n${COMPACT}\nEOF`;
    const { component, plain } = call({ command });
    assert.match(plain(), /2 const a=\{b:1\};console\.log\(a\.b\);/, "The saved file's contents must be shown verbatim");
    const colors = highlightCode(COMPACT, "javascript")[0];
    assert.ok(component.render(100).some(line => line.includes(colors)), "Pi must color the file as JavaScript");
    assert.equal(calls.length, 0, "A file inferred from its extension does not ask Codemode to format it");
  });
});

test("formatting the display leaves the Bash command bytes unchanged", async () => {
  const { format } = stubFormatter();
  await withSession([prettyBash, codemode(format)], async ({ call, session }) => {
    const args = { command: COMMAND };
    const { plain } = call(args);
    assert.match(plain(), formattedBody, "Precondition: the display is formatted");
    assert.equal(args.command, COMMAND, "Rendering must not change the arguments Pi executes, saves and sends to the model");
    const bash = session.agent.state.tools.find(tool => tool.name === "bash");
    const result = await bash.execute("format-bytes", args);
    assert.equal(result.content[0].text.trim(), "1\ndone", "Bash runs the original command");
  });
});
