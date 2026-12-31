import assert from "node:assert/strict";
import { after, test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { getLanguageFromPath, highlightCode, initTheme } from "@earendil-works/pi-coding-agent";
import { createBashHighlighter } from "../highlighting.js";

initTheme("dark", false);
const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { theme } = await import(new URL("modes/interactive/theme/theme.js", packageRoot).href);
const highlighter = await createBashHighlighter(highlightCode, getLanguageFromPath);
after(highlighter.dispose);

test("source at the size limit is colored; one character more is returned complete and plain", () => {
  const boundary = "#" + "x".repeat(16_383);
  const colored = highlighter.highlight(boundary, theme);
  assert.notEqual(colored, boundary, "Source at the size limit must still receive colors");
  assert.equal(stripVTControlCharacters(colored), boundary);
  const oversized = boundary + "שלום 🚀";
  assert.ok(highlighter.highlight(oversized, theme) === oversized, "Oversized source must be returned unchanged, without spending work on colors");
});

for (const [name, source] of [
  ["deep substitutions", "echo " + "$(echo ".repeat(1000) + "x" + ")".repeat(1000)],
  ["long pipelines", Array(2000).fill("true").join(" | ")],
]) {
  test(`expensive ${name} decline colors and leave later calls healthy`, () => {
    const normal = highlighter.highlight("git show --stat", theme);
    for (let redraw = 0; redraw < 3; redraw++) {
      const result = highlighter.highlight(source, theme);
      assert.ok(result === source, `${name} must stop optional coloring and retain all source`);
      assert.equal(highlighter.highlight("git show --stat", theme), normal, "An interrupted parse must not resume against another command");
    }
  });
}

test("redraws follow theme changes and recreated highlighters agree", async () => {
  const source = "git show --stat | grep -c '\\.ts$'\ncat <<'PY'\nprint(True)\nPY";
  const normal = highlighter.highlight(source, theme);
  const reloaded = await createBashHighlighter(highlightCode);
  try {
    assert.equal(reloaded.highlight(source, theme), normal, "A recreated highlighter must draw identically");
    initTheme("light", false);
    const light = reloaded.highlight(source, theme);
    assert.notEqual(light, normal, "Theme changes must not reuse old colors");
    assert.equal(stripVTControlCharacters(light), source);
    assert.ok(light.includes(highlightCode("print(True)", "python").join("\n")), "Embedded colors must follow the current theme");
  } finally {
    initTheme("dark", false);
    reloaded.dispose();
  }
});

test("disposed highlighters return plain source and tolerate repeated disposal", async () => {
  const retiring = await createBashHighlighter(highlightCode);
  const source = "git status && printf done";
  assert.notEqual(retiring.highlight(source, theme), source, "The fixture must have colors before disposal");
  retiring.dispose();
  assert.equal(retiring.highlight(source, theme), source, "Late draws must be complete and plain");
  assert.doesNotThrow(() => retiring.dispose(), "Repeated shutdown must not free resources twice");
});

test("a labelled body, or one its command runs, gets its language whenever its command gets colors", () => {
  const script = length => "import json\n" + "print(True)\n".repeat(Math.floor((length - 24) / 12)) + "#".padEnd((length - 24) % 12 + 11, "x") + "\n";
  // 5,196 characters is the command that reported this; 16,384 is the limit past which the whole command is plain.
  for (const [commandLength, header, tail] of [
    [5196, "python3 - <<'PY'\n", "PY"],
    [16_384, "python3 - <<'PY'\n", "PY"],
    [16_384, "cat <<'PY'\nimport os\nPY\ncat <<'PY'\n", "PY"],
    [16_384, "python3 - <<'PY'\n", ""],
    [5196, "python3 - <<'EOF'\n", "EOF"],
    [16_384, "uv run python3 - <<'EOF'\n", "EOF"],
    [16_384, "python3 - <<'EOF'\n", ""],
  ]) {
    const body = script(commandLength - header.length - tail.length);
    const source = header + body + tail;
    assert.equal(source.length, commandLength, "The fixture must have the length it claims");
    const result = highlighter.highlight(source, theme);
    assert.ok(result.includes(highlightCode(body, "python").join("\n")), `A ${commandLength}-character command must color its body as Python`);
    assert.equal(stripVTControlCharacters(result), source);
  }
});

test("the streaming reparse shares the work bound", () => {
  const source = "true | ".repeat(1000) + "cat <<'PY'\nimport json";
  const normal = highlighter.highlight("git show --stat", theme);
  for (let redraw = 0; redraw < 3; redraw++) {
    assert.ok(highlighter.highlight(source, theme) === source, "An expensive open heredoc must stop optional coloring and retain all source");
    assert.equal(highlighter.highlight("git show --stat", theme), normal, "An interrupted parse must not resume against another command");
  }
});

test("quoted PY labels select Python colors regardless of the command", () => {
  const body = 'import json\nprint(json.dumps({"enabled": True}))';
  const source = `uv run python3 - <<'PY'\n${body}\nPY`;
  const result = highlighter.highlight(source, theme);
  assert.ok(result.includes(highlightCode(body, "python").join("\n")), "A literal Python heredoc must not be painted as one Bash string");
  assert.equal(stripVTControlCharacters(result), source, "Embedded syntax colors must preserve the entire command");
  const data = `echo python3 <<'PY'\n${body}\nPY`;
  assert.ok(highlighter.highlight(data, theme).includes(highlightCode(body, "python").join("\n")), "The label declares Python text even when echo does not execute it");
});

test("quoted language labels select the declared language, not the interpreter", () => {
  const examples = [
    ["PY", "python", "enabled = True"], ["PYTHON", "python", "enabled = True"], ["PYEOF", "python", "enabled = True"],
    ["JS", "javascript", "const enabled = true;"], ["JAVASCRIPT", "javascript", "const enabled = true;"],
    ["NODE", "javascript", "const enabled = true;"], ["JXA", "javascript", "const enabled = true;"],
    ["TS", "typescript", "const enabled: boolean = true;"], ["JSON", "json", '{"enabled": true}'],
    ["PATCH", "diff", "-old\n+new"], ["DIFF", "diff", "-old\n+new"], ["RUBY", "ruby", "puts :enabled"],
  ];
  for (const [label, language, body] of examples) {
    const expected = highlightCode(body, language).join("\n");
    assert.notEqual(expected, theme.fg("syntaxString", body), `The fixture for ${language} must differ from a Bash string`);
    for (const quote of ["'", '"']) {
      const source = `python3 -m json.tool <<${quote}${label}${quote}\n${body}\n${label}`;
      const result = highlighter.highlight(source, theme);
      assert.ok(result.includes(expected), `${quote}${label}${quote} must select ${language}`);
      assert.equal(stripVTControlCharacters(result), source);
    }
  }
});

// Every way a command names the program that reads its heredoc as a script.
const SCRIPT_READERS = [
  ["python3 - ", "python"], ["python3 ", "python"], ["python ", "python"], ["python3.14 -I - ", "python"], ["/usr/bin/python3 - ", "python"],
  ["uv run python3 - ", "python"], ["uv run -p python3 --with x python3 - ", "python"], ["uv run --no-project --with=x python - ", "python"],
  ["node ", "javascript"], ["node --input-type=module ", "javascript"], ["node --input-type=module - one two ", "javascript"],
  ["MODE=test python3 - ", "python"], ["python3 - one 'two three' > out.txt ", "python"], ["python3 - 2>/dev/null ", "python"],
  ["cd /tmp && python3 - ", "python"], ["cd /tmp; cat data | python3 - ", "python"], ["! python3 - ", "python"],
  ["uv run \\\n  python3 - ", "python"],
];

test("a quoted marker that names no language takes the language of the program that reads the body as its script", () => {
  const bodies = { python: "import json\nprint(True)\n", javascript: "const enabled = true;\n" };
  for (const [command, language] of SCRIPT_READERS) {
    for (const marker of ["'EOF'", '"END"']) {
      const source = `${command}<<${marker}\n${bodies[language]}${marker.slice(1, -1)}\nprintf after`;
      const result = highlighter.highlight(source, theme);
      assert.ok(result.includes(highlightCode(bodies[language], language).join("\n")), `The body must get ${language} colors: ${JSON.stringify(source)}`);
      assert.equal(stripVTControlCharacters(result), source);
      assert.equal(result.split("\n").at(-1), highlighter.highlight("printf after", theme), "Following commands keep Bash colors");
    }
  }
});

test("literal Python and Node eval arguments use their language's colors without changing Bash text", () => {
  const python = 'import json; print("שלום 🚀", True)';
  const javascript = 'const text = "$HOME"; console.log(text);';
  for (const [command, body, language, spelling = body, quote = "'"] of [
    ["python3 -c ", python, "python"],
    ["MODE=dev /usr/bin/python3.14 -I -c ", python, "python"],
    ["uv run --no-project -p python3 python3 -c ", python, "python"],
    ["python -c", python, "python"],
    ["node -e ", javascript, "javascript"],
    ["node --input-type module --eval=", javascript, "javascript"],
    ["node -p ", "40 + 2", "javascript"],
    ["python3 -c ", python, "python", python.replaceAll('"', '\\"'), '"'],
    ["node -e ", javascript, "javascript", javascript.replace(/["$]/g, "\\$&"), '"'],
  ]) {
    const source = `printf '🚀'; ${command}${quote}${spelling}${quote} | sort`;
    const styled = highlightCode(body, language).join("\n");
    const expected = spelling === body ? styled : styled.replace(/["$]/g, "\\$&");
    const actual = highlighter.highlight(source, theme, () => assert.fail("Inline scripts are colored as written, not reformatted"));
    assert.equal(stripVTControlCharacters(actual), source);
    assert.ok(actual.includes(theme.fg("syntaxString", quote) + expected + theme.fg("syntaxString", quote)), `Expected ${language} colors inside the Bash quotes: ${JSON.stringify(actual)}`);
    assert.ok(actual.endsWith(highlighter.highlight("sort", theme)), "The next pipeline stage keeps its Bash colors");
  }
});

test("nonliteral code and non-eval arguments keep their Bash colors", () => {
  for (const argument of [
    '"const x = $VALUE;"', '"const x = ${VALUE:-42};"', '"print($(printf 42))"',
    '"print($((40 + 2)))"', '"console.log(`echo hi`)"', '"$(node -e \'console.log(1)\')"',
    `'const x = '"$VALUE"`, '$CODE', '"const x = 1;', '$"const x = 1;"', "'run()'\\\n'$CODE'",
  ]) {
    const source = `node -e ${argument}`;
    const unchanged = highlighter.highlight(`node -r ${argument.replace("node -e", "node -r")}`, theme).replaceAll("-r", "-e");
    assert.equal(highlighter.highlight(source, theme), unchanged, `Must stay Bash-colored: ${source}`);
  }
  const python = '"import os; print(\'$HOME\')"';
  assert.equal(highlighter.highlight(`python3 -c ${python}`, theme), highlighter.highlight(`python3 -m ${python}`, theme).replace("-m", "-c"));
  for (const invocation of ["node script.mjs -e", "node -- -e", "node --require -e", "python3 -m module -c", "python3 script.py -c", "echo node -e"]) {
    const source = `${invocation} 'const enabled = true;'`;
    assert.ok(highlighter.highlight(source, theme).endsWith(theme.fg("syntaxString", "'const enabled = true;'")), `Must stay a Bash string: ${source}`);
  }
});

test("inline scripts stay Bash-colored inside substitutions but get colors before and after them", () => {
  const before = "const first = 1;";
  const after = "import json; print(True)";
  const hidden = ["const inCommand = 2;", "const inProcess = 3;", "const inHeredoc = 4;"];
  const source = `node -e '${before}' && echo "$(node -e '${hidden[0]}')" > >(node -e '${hidden[1]}')\n`
    + "cat <<EOF\n" + `$(node -e '${hidden[2]}')\nEOF\npython -c '${after}'`;
  const colored = highlighter.highlight(source, theme);
  assert.equal(stripVTControlCharacters(colored), source);
  assert.ok(colored.includes(highlightCode(before, "javascript").join("\n")), "The script before the substitutions keeps JavaScript colors");
  assert.ok(colored.includes(highlightCode(after, "python").join("\n")), "The script after the heredoc keeps Python colors");
  for (const script of hidden) {
    assert.ok(!colored.includes(highlightCode(script, "javascript").join("\n")), `Must not add JavaScript colors inside a substitution: ${script}`);
  }
});

test("cat that writes a quoted heredoc to app.py colors its body as Python", () => {
  const body = 'def greet(name: str) -> str:\n    return f"Hello, {name}!"\n\nprint(greet("Pi"))\n';
  const source = `cat > app.py <<'EOF'\n${body}EOF\nprintf after`;
  const result = highlighter.highlight(source, theme);
  assert.equal(stripVTControlCharacters(result), source, "Coloring must leave the script, delimiter and following command unchanged");
  assert.ok(result.includes(highlightCode(body, "python").join("\n")), `The file body must get Python colors, got ${JSON.stringify(result)}`);
});

test("the output filename colors cat heredocs while streaming and after the delimiter arrives", () => {
  const python = "import json\nprint(True)\n";
  const javascript = 'const enabled=true;\nconsole.log("ready", enabled);\n';
  for (const [header, language, body, end] of [
    ["cat > app.py <<'EOF'", "python", python, "EOF"],
    ["cat > app.py <<'EOF' 2>/dev/null", "python", python, "EOF"],
    ['cat <<"END" > "my script.PY"', "python", python, "END"],
    ["cd /tmp && cat 1>> ./app.mjs <<'EOF'", "javascript", javascript, "EOF"],
    ["cat >> 'app.js' <<-'EOF'", "javascript", javascript, "\tEOF"],
    ["cat > app.mjs <<'PY'", "python", python, "PY"],
    ["node > output.py <<'EOF'", "javascript", javascript, "EOF"],
  ]) {
    for (const trailer of ["", `${end}\nprintf after`]) {
      const source = `${header}\n${body}${trailer}`;
      const result = highlighter.highlight(source, theme);
      assert.ok(result.includes(highlightCode(body, language).join("\n")), `Expected ${language} colors for ${JSON.stringify(source)}`);
      assert.equal(stripVTControlCharacters(result), source);
    }
  }
});

test("cat keeps Bash string colors when the destination or copy is ambiguous", () => {
  for (const [header, marker = "'EOF'"] of [
    ["cat > notes.unknown <<"], ["cat > app.py <<", "EOF"], ["cat > app.constructor <<"],
    ["cat <<"], ["cat 2> errors.py <<"], ["cat data > app.py <<"],
  ]) {
    const source = `${header}${marker}\nprint(True)\nEOF`;
    const result = highlighter.highlight(source, theme);
    assert.equal(result.split("\n")[1], theme.fg("syntaxString", "print(True)"), `Must stay a Bash string: ${JSON.stringify(source)}`);
    assert.equal(stripVTControlCharacters(result), source);
  }
  for (const header of ["cat > app.py <<'EOF' > notes.unknown", "cat > app.py <<'EOF' < input", "cat <<'EOF' && echo data > app.py", "cat > dump.py | cat <<'EOF'", "cat > app.py <<'EOF' another-input"]) {
    const source = `${header}\nprint(True)\nEOF`;
    assert.equal(highlighter.highlight(source, theme).split("\n")[1], theme.fg("syntaxString", "print(True)"), `Must stay a Bash string: ${JSON.stringify(source)}`);
  }
});

test("a body that its command neither runs as a script nor writes verbatim to a recognized file keeps Bash string colors", () => {
  for (const command of [
    "python3 script.py ", "python3 script.py - ", "python3 -c 'import sys' ", "python3 -m json.tool ", "node -e 'run()' ", "node script.mjs ",
    "tee script.py ", "grep python3 ", "echo node ", "ssh host python3 - ", "python3-config ", "uv run script.py ", "uv pip install python3 ",
    "uv run tool.py --language python ", "uv run pytest -k python ", "uv run grep python ", "uv run build.py --target node ",
    "python3 - && wc ", "python3 script.py; wc ", "python3 - | sort ", "while read -r line; do python3; done ", '"$PYTHON" - ',
  ]) {
    for (const tail of ["", " > script.py", " | python3 -", " && python3 script.py"]) {
      const source = `${command}<<'EOF'${tail}\nprint(True)\nEOF`;
      const result = highlighter.highlight(source, theme);
      assert.equal(result.split("\n")[1], theme.fg("syntaxString", "print(True)"), `Must stay a Bash string: ${JSON.stringify(source)}`);
      assert.equal(stripVTControlCharacters(result), source);
    }
  }
});

test("heredocs that start on one command line never take a program's language, finished or at any streamed prefix", async () => {
  // The grammar gives such a heredoc the other one's body, or the commands after both.
  const injected = [];
  const recorder = await createBashHighlighter((source, language) => { injected.push(source); return highlightCode(source, language); }, getLanguageFromPath);
  try {
    for (const source of [
      "python3 - <<'EOF' 2>/dev/null || uv run python3 - <<'noop'\nEOF\nnoop\ngit status --short\ncat > notes.md <<'EOF'\nplain words\nEOF",
      "python3 - <<'EOF' || uv run python3 - <<'NOOP'\nprint(1)\nEOF\nprint(2)\nNOOP\ngit status",
      "cat > d.txt <<'DATA' && python3 - <<'EOF'\nplain data\nDATA\nprint(1)\nEOF\ngit status",
      "cat > app.py <<'EOF' && cat > app.js <<'END'\nprint(1)\nEOF\nconsole.log(2)\nEND\ngit status",
      "python3 - <<'EOF' || \\\n  uv run python3 - <<'NOOP'\nprint(1)\nEOF\nprint(2)\nNOOP\ngit status",
    ]) {
      for (let length = 0; length <= source.length; length++) {
        const prefix = source.slice(0, length);
        assert.equal(stripVTControlCharacters(recorder.highlight(prefix, theme)), prefix);
        assert.deepEqual(injected, [], `No text may get Python colors: ${JSON.stringify(prefix)}`);
      }
    }
  } finally {
    recorder.dispose();
  }
});

test("a body colored by its command or filename takes its colors at every streamed prefix, in surrounding Bash", () => {
  const body = "import os\nEOFS = {'EOF': True}\n  EOF\nprint('שלום 🚀')\n";
  for (const [before, after] of [
    ["python3 - <<'EOF'\n", "EOF\nprintf after"], ["cd /tmp && python3 - <<'EOF' 2>&1 | tail -3\n", "EOF\nprintf after"],
    ["cat > app.py <<'EOF'\n", "EOF\nprintf after"], ["cat <<'EOF' > 'app test.py'\n", "EOF\nprintf after"],
    ["for id in 1 2; do\n  uv run python3 - \"$id\" <<'EOF'\n", "EOF\ndone"], ["output=$(cd /tmp && python3 - <<'EOF'\n", "EOF\n)"],
    ["if true; then python3 - > out.txt <<'EOF'\n", "EOF\nfi"], ["cat <<'EOF' > notes\ntext\nEOF\npython3 - <<'EOF'\n", "EOF"],
  ]) {
    const source = before + body + after;
    for (let length = 0; length <= source.length; length++) {
      const prefix = source.slice(0, length);
      const result = highlighter.highlight(prefix, theme);
      assert.equal(stripVTControlCharacters(result), prefix, `Source changed: ${JSON.stringify(prefix)}`);
      const present = prefix.slice(before.length, before.length + body.length);
      // A last line that is exactly the marker is, so far, a valid terminator.
      if (!present || (length <= before.length + body.length && /\nEOF$/.test(present))) continue;
      assert.ok(result.includes(highlightCode(present, "python").join("\n")), `Python colors are missing: ${JSON.stringify(prefix)}`);
    }
  }
});

test("unquoted heredocs, and unknown markers no program explains, retain Bash string colors", () => {
  const body = "import json";
  for (const [command, delimiter] of [["cat", "'EOF'"], ["cat", '"EOF"'], ["python3 -", "EOF"], ["python3 -", "PY"], ["python3 -", "JSON"]]) {
    const source = `${command} <<${delimiter}\n${body}\n${delimiter.replace(/['"]/g, "")}`;
    const result = highlighter.highlight(source, theme);
    assert.equal(result.split("\n")[1], theme.fg("syntaxString", body), `${delimiter} must not inject a language`);
    assert.equal(stripVTControlCharacters(result), source);
  }
});

test("streamed bodies get their declared colors before the terminator arrives", () => {
  const header = "cat <<'PY'\n";
  const body = 'import json\nprint("שלום 🚀")\n';
  const source = header + body + "PY\nprintf after";
  for (let length = 0; length <= source.length; length++) {
    const prefix = source.slice(0, length);
    const result = highlighter.highlight(prefix, theme);
    assert.equal(stripVTControlCharacters(result), prefix, `Source changed at prefix ${length}`);
    if (length <= header.length || length > header.length + body.length) continue;
    const expected = highlightCode(prefix.slice(header.length), "python").join("\n");
    assert.ok(result.includes(expected), `Python body is missing at prefix ${length}: ${JSON.stringify(prefix)}`);
  }
});

test("every prefix preserves source around pipes, lists, substitutions and multiple heredocs", () => {
  const body = 'import json\nprint("שלום 🚀")\n';
  const json = '{"enabled": true}\n';
  const tabbedBody = '\timport json\n\tprint("שלום 🚀")\n';
  const indentedBody = '\n  import json\nprint("שלום 🚀")\n';
  const fixtures = [
    { source: `printf '🚀'; cat <<'PY'\n${body}PY\nprintf after`, bodies: [[body, "python"]] },
    { source: `cat <<'PY' | head\n${body}PY\nprintf after`, bodies: [[body, "python"]] },
    { source: `cat <<'PY' && echo done\n${body}PY\nprintf after`, bodies: [[body, "python"]] },
    { source: `output=$(cat <<'PY'\n${body}PY\n)\nprintf after`, bodies: [[body, "python"]] },
    { source: `cat <<-'PY'\n${tabbedBody}\tPY\nprintf after`, bodies: [[tabbedBody, "python"]] },
    { source: `cat <<'PY'\n${indentedBody}PY\nprintf after`, bodies: [[indentedBody, "python"]] },
    { source: `cat <<'PY'\n${body}PY\ncat <<'JSON'\n${json}JSON\nprintf after`, bodies: [[body, "python"], [json, "json"]] },
    { source: `cat <<'PY' <<'JSON'\n${body}PY\n${json}JSON`, bodies: [[body, "python"]] },
    { source: `cat <<'PY' "$(cat <<'JSON'\n${json}JSON\n)"\n${body}PY\nprintf after`, bodies: [] },
    { source: `cat <<'PY' | python3 - <<'JS'\n${body}PY\nconsole.log(1)\nJS\nprintf after`, bodies: [] },
  ];
  for (const { source, bodies } of fixtures) {
    for (let length = 0; length <= source.length; length++) {
      const prefix = source.slice(0, length);
      const result = highlighter.highlight(prefix, theme);
      assert.equal(stripVTControlCharacters(result), prefix, `Source changed: ${JSON.stringify(prefix)}`);
      for (const [text, language] of bodies) {
        const start = source.indexOf(text);
        if (length <= start) continue;
        const present = source.slice(start, Math.min(length, start + text.length));
        assert.ok(result.includes(highlightCode(present, language).join("\n")), `${language} colors missing: ${JSON.stringify(prefix)}`);
      }
    }
    if (!source.endsWith("printf after") || bodies.length === 0) continue;
    assert.equal(highlighter.highlight(source, theme).split("\n").at(-1), highlighter.highlight("printf after", theme), "Following commands keep Bash colors");
  }
});

test("body lines that merely start with the label are body text, not terminators", () => {
  const fixtures = [
    ["node <<'JS'\n", "JSON.stringify({a: true});\nconsole.log(1);\n", "JS\nprintf after", "javascript"],
    ["cat <<'PY'\n", "PYTHONPATH = '/tmp'\nprint(PYTHONPATH)\n", "PY\nprintf after", "python"],
    ["cat <<'PY'\n", "import os\nPYTHONPATH = os.environ['HOME']\nprint(True)\n", "PY\nprintf after", "python"],
    ["cat <<'PY'\n", "x = 1\nPY = 2\nPY_x = 3\nprint(PY)\n", "PY\nprintf after", "python"],
  ];
  for (const [header, body, tail, language] of fixtures) {
    const source = header + body + tail;
    const result = highlighter.highlight(source, theme);
    assert.equal(stripVTControlCharacters(result), source);
    assert.ok(result.includes(highlightCode(body, language).join("\n")), `The whole body must get ${language} colors: ${JSON.stringify(source)}`);
    assert.equal(result.split("\n").at(-1), highlighter.highlight("printf after", theme), `The command after the real terminator keeps Bash colors: ${JSON.stringify(source)}`);
  }
});

test("a header-only title line keeps the Bash colors it has in the full command", () => {
  for (const header of ["cat <<'PY'", "python3 - << 'PY'", "python3 - << 'EOF'", "cat > f <<- 'PY'", "cat <<'PY' | head", "node <<'JS'  "]) {
    const full = highlighter.highlight(`${header}\nprint(1)\n${header.match(/'(\w+)'/)[1]}`, theme);
    assert.equal(highlighter.highlight(header, theme), full.split("\n")[0], `The title line must not be highlighted as the body's language: ${JSON.stringify(header)}`);
  }
});

test("<<- bodies end at the tab-indented terminator, not at a label-prefixed line", () => {
  const body = "\tx = 1\n\tPYTHON = 2\n\tprint(x)\n";
  const source = `cat <<-'PY'\n${body}\tPY\nprintf after`;
  const result = highlighter.highlight(source, theme);
  assert.equal(stripVTControlCharacters(result), source);
  assert.ok(result.includes(highlightCode(body, "python").join("\n")), "The tab-stripped body must get Python colors through its last line");
  assert.equal(result.split("\n").at(-1), highlighter.highlight("printf after", theme), "The command after the real terminator keeps Bash colors");
});

test("unterminated streaming bodies with label-prefixed lines stay in their language at every prefix", () => {
  for (const [header, body, language] of [
    ["cat <<'PY'\n", "import os\nPYTHONPATH = os.environ['HOME']\nprint(True)\n", "python"],
    ["node <<'JS'\n", "JSON.stringify({a: true});\nconsole.log(1);\n", "javascript"],
  ]) {
    const source = header + body;
    for (let length = header.length + 1; length <= source.length; length++) {
      const prefix = source.slice(0, length);
      const result = highlighter.highlight(prefix, theme);
      assert.equal(stripVTControlCharacters(result), prefix, `Source changed at prefix ${length}`);
      // A last line that is exactly the label is, so far, a valid terminator.
      if (/\n(PY|JS)$/.test(prefix)) continue;
      assert.ok(result.includes(highlightCode(prefix.slice(header.length), language).join("\n")), `${language} body is missing at prefix ${length}: ${JSON.stringify(prefix)}`);
    }
  }
});

test("indented label lines are body text unless <<- strips their leading tabs", () => {
  const fixtures = [
    ["cat <<'PY'\n", "value = 1\n  PY\nvalue = True\n", "PY\nprintf after"],
    ["cat <<'PY'\n", "value = 1\n\tPY\nvalue = True\n", "PY\nprintf after"],
    ["cat <<-'PY'\n", "\tvalue = 1\n  PY\n\tvalue = True\n", "\tPY\nprintf after"],
    ["cat <<-'PY'\n", "\tvalue = 1\n\t  PY\n\tvalue = True\n", "PY\nprintf after"],
  ];
  for (const [header, body, tail] of fixtures) {
    const source = header + body + tail;
    const result = highlighter.highlight(source, theme);
    assert.equal(stripVTControlCharacters(result), source);
    assert.ok(result.includes(highlightCode(body, "python").join("\n")), `The whole body must get Python colors: ${JSON.stringify(source)}`);
    assert.equal(result.split("\n").at(-1), highlighter.highlight("printf after", theme), `The command after the real terminator keeps Bash colors: ${JSON.stringify(source)}`);
  }
});

test("unterminated streaming bodies with indented label lines stay in their language at every prefix", () => {
  for (const header of ["cat <<'PY'\n", "cat <<-'PY'\n"]) {
    const source = `${header}value = 1\n  PY\n\t  PY\nvalue = True\n`;
    for (let length = header.length + 1; length <= source.length; length++) {
      const prefix = source.slice(0, length);
      const result = highlighter.highlight(prefix, theme);
      assert.equal(stripVTControlCharacters(result), prefix, `Source changed at prefix ${length}`);
      // A last line that is exactly the label is, so far, a valid terminator.
      if (/\nPY$/.test(prefix)) continue;
      assert.ok(result.includes(highlightCode(prefix.slice(header.length), "python").join("\n")), `Python body is missing at prefix ${length}: ${JSON.stringify(prefix)}`);
    }
  }
});
