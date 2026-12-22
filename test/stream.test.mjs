import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const STREAMED_HEREDOC = "mkdir -p output && cat > output/file <<EOF\n$PYTHONPATH = True\n$PYTHONPATH = True\nEOF\npython3 - <<EOF\nprint(True)\nEOF";
// The shape that froze 1.0.15 at prefix 45, at full length: 21 lines of an unquoted heredoc, then a Python heredoc.
const LEGACY = "mkdir -p output && cat > output/file <<EOF\n" + Array(21).fill("$PYTHONPATH = True").join("\n")
  + "\nEOF\npython3 - <<EOF\n" + Array(21).fill("print(True)").join("\n") + "\nEOF\nprintf 'BENCH_RESULT\\n'";
const BUDGET_MS = 2_000;
const CHILD_TIMEOUT_MS = 8_000;

function runFixture(fixture, argument) {
  return spawnSync(process.execPath, [fixture, argument], { encoding: "utf8", timeout: CHILD_TIMEOUT_MS, killSignal: "SIGKILL" });
}

test("a long heredoc streamed piece by piece renders every piece within budget", () => {
  const child = runFixture("test/fixtures/stream-render.mjs", STREAMED_HEREDOC);
  assert.equal(child.signal, null, `streaming render did not finish within ${CHILD_TIMEOUT_MS} ms`);
  const { renders, maxMs } = JSON.parse(child.stdout);
  assert.equal(renders, STREAMED_HEREDOC.length);
  assert.ok(maxMs < BUDGET_MS, `slowest render took ${maxMs.toFixed(0)} ms`);
});

for (const [markers, source] of [["unquoted", LEGACY], ["quoted, so the second body takes Python's colors from its command", LEGACY.replaceAll("<<EOF", "<<'EOF'")]]) {
  test(`the 1.0.15 freeze shape streams to completion beside Codemode's formatter and is never formatted (${markers})`, () => {
    const child = runFixture("test/fixtures/stream-render.mjs", source);
    assert.equal(child.signal, null, `streaming render did not finish within ${CHILD_TIMEOUT_MS} ms`);
    const { renders, maxMs, streamedFormatterCalls, formatterCalls } = JSON.parse(child.stdout);
    assert.equal(renders, source.length);
    assert.ok(maxMs < BUDGET_MS, `slowest render took ${maxMs.toFixed(0)} ms`);
    assert.deepEqual({ streamedFormatterCalls, formatterCalls }, { streamedFormatterCalls: 0, formatterCalls: 0 }, "No JavaScript body, so no formatter call");
  });
}

test("a 45-character heredoc prefix finishes highlighting", () => {
  const child = runFixture("test/fixtures/highlight-prefix.mjs", STREAMED_HEREDOC.slice(0, 45));
  assert.equal(child.signal, null, `highlighting the 45-character prefix did not finish within ${CHILD_TIMEOUT_MS} ms`);
  assert.equal(child.status, 0);
});
