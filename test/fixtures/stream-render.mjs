// Streams a Bash command prefix by prefix through Pi's ToolExecutionComponent and prints each render's time as JSON.
import { createBashToolDefinition, initTheme, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import prettyBash from "../../index.ts";

initTheme("dark", false);
const native = createBashToolDefinition(process.cwd());
let resolver;
await prettyBash({ registerToolRenderer: registered => { resolver = registered; }, on() {} });
const definition = { ...native, ...resolver("bash", () => native) };
const command = process.argv[2];
const component = new ToolExecutionComponent("bash", "stream", { command: "" }, { showImages: false }, definition, { requestRender() {} }, process.cwd());
const durations = [];
for (let end = 1; end <= command.length; end++) {
  component.updateArgs({ command: command.slice(0, end) });
  const start = performance.now();
  component.render(80);
  durations.push(performance.now() - start);
}
console.log(JSON.stringify({ renders: durations.length, maxMs: Math.max(...durations) }));
