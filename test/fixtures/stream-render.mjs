// Streams a Bash command prefix by prefix through Pi's ToolExecutionComponent, with a stand-in for Pretty Codemode's
// formatter offered, then completes the arguments; prints each streamed render's time and the formatter calls as JSON.
import { createBashToolDefinition, createEventBus, initTheme, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import prettyBash from "../../index.ts";

initTheme("dark", false);
const native = createBashToolDefinition(process.cwd());
const events = createEventBus();
let formatterCalls = 0;
events.on("pi-pretty-bash:javascript-formatter", request => {
  request.format = source => { formatterCalls++; return source; };
  request.createPreviewWindow = () => ({ sync() {}, add() {}, includes: () => true });
});
let resolver;
const handlers = new Map();
await prettyBash({ registerToolRenderer: registered => { resolver = registered; }, on: (event, handler) => { handlers.set(event, handler); }, events });
handlers.get("session_start")({ type: "session_start" }, { sessionManager: { buildContextEntries: () => [] } });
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
const streamedFormatterCalls = formatterCalls;
component.setArgsComplete();
component.render(80);
console.log(JSON.stringify({ renders: durations.length, maxMs: Math.max(...durations), streamedFormatterCalls, formatterCalls }));
