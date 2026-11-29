import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const STREAMED_HEREDOC = "mkdir -p output && cat > output/file <<EOF\n$PYTHONPATH = True\n$PYTHONPATH = True\nEOF\npython3 - <<EOF\nprint(True)\nEOF";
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

test("a 45-character heredoc prefix finishes highlighting", () => {
  const child = runFixture("test/fixtures/highlight-prefix.mjs", STREAMED_HEREDOC.slice(0, 45));
  assert.equal(child.signal, null, `highlighting the 45-character prefix did not finish within ${CHILD_TIMEOUT_MS} ms`);
  assert.equal(child.status, 0);
});
