import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import {
  getLanguageFromPath,
  highlightCode,
  keyHint,
  type BashToolDetails,
  type ExtensionAPI,
  type ExtensionContext,
  type Theme,
  type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import { createBashHighlighter, MAX_SOURCE_LENGTH, type BashHighlighter } from "./highlighting.js";
import { createFromBuffer } from "@dprint/formatter";
import { getBuffer } from "@dprint/shfmt";

const formatter = createFromBuffer(getBuffer());
formatter.setConfig({}, { dialect: "bash", useTabs: false, indentWidth: 2, binaryNextLine: true, switchCaseIndent: true, spaceRedirects: true });

const JSON_HIGHLIGHT_MAX_BYTES = 200 * 1024;
const PREVIEW_ROWS = 10;
const RESET = "\x1b[0m";
// Every theme color a formatted, highlighted command can contain, including Pi's highlightCode for heredoc bodies and JSON output.
const COMMAND_COLORS = [
  "syntaxFunction", "syntaxKeyword", "syntaxType", "syntaxString", "syntaxVariable", "syntaxOperator",
  "syntaxComment", "syntaxNumber", "syntaxPunctuation", "text", "muted", "mdCodeBlock", "toolDiffAdded", "toolDiffRemoved",
] as const;
// Pi loads all deferred grammars together. Probe one per event-loop turn until they arrive, not once per row on every redraw.
const GRAMMAR_PROBE = "<b>x</b>";
let deferredLoaded = false;
let checkedGrammars = false;
const grammarSet = (): boolean => {
  if (deferredLoaded || checkedGrammars) return deferredLoaded;
  checkedGrammars = true;
  queueMicrotask(() => { checkedGrammars = false; });
  deferredLoaded = highlightCode(GRAMMAR_PROBE, "html")[0] !== highlightCode(GRAMMAR_PROBE)[0];
  return deferredLoaded;
};
// File extensions can also pick any language Pi knows, including a deferred grammar.
const LATE_LANGUAGES = new Set(["diff", "javascript", "typescript"]);
let usedGrammars: boolean | undefined;
// Pretty Bash carries no JavaScript formatter. At session start it emits a request on Pi's extension event bus;
// Pretty Codemode, when loaded, answers with its formatter (`format`) and the newest-256 window its own previews use
// (`createPreviewWindow`), so saved calls format only among the newest 256 Bash calls. Unanswered, bodies stay as written.
const JAVASCRIPT_FORMATTER_CHANNEL = "pi-pretty-bash:javascript-formatter";

const KEPT_ROWS = Symbol.for("pi-pretty-bash.kept-rows");
// Pi builds every row anew on /reload. What the finished rows drew passes to the next load of this same file, which would
// otherwise color and wrap it all again. After an update the file differs, and its rows start fresh.
const SOURCE = `${import.meta.url} ${statSync(fileURLToPath(import.meta.url)).ctimeMs}`;
const handover = globalThis as { [KEPT_ROWS]?: { source: string; rows: Map<string, KeptRow> } };

type BashArguments = { command?: string; timeout?: number };
type FormatJavascript = (source: string) => string;
/** Pretty Codemode's window over the chat's newest calls; see its src/previews.ts. */
type PreviewWindow = { sync(toolCallIds: Iterable<string>): void; add(toolCallId: string): void; includes(toolCallId: string, owner: object, invalidate: () => void): boolean };
type FormatterRequest = { format?: FormatJavascript; createPreviewWindow?: () => PreviewWindow };
type SavedEntry = { type: string; message?: { role?: string; content?: unknown } };
type Result = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0];
type PreparedCommand = { input: string; colors: string; grammars?: boolean; formatJavascript?: FormatJavascript; offered: boolean; command: string; sourceLines: string[]; highlighted: string[]; title: string; titleColored?: string; boxed?: Boxed };
type Boxed = { text: string; border: string; limit: number; rows: string[] };
type RenderState = { startedAt?: number; endedAt?: number; timer?: ReturnType<typeof setInterval>; command?: PreparedCommand; formatJavascript?: FormatJavascript; json?: { body: string; colors: string; styled?: string }; output?: Boxed };
type KeptRow = Pick<RenderState, "command" | "json" | "output">;
type Context = Omit<Parameters<NonNullable<ToolRenderers["renderCall"]>>[2], "state"> & { state: RenderState };
type ParsedOutput = { body: string; status: string };
type Draw = (width: number, limit: number) => string[];

class BashDisplay implements Component {
  private width?: number;
  private lines?: string[];
  private draw: Draw;

  /** Prepare on the first draw; subsequent widths reuse the prepared text. */
  constructor(prepare: () => Draw) {
    this.draw = (width, limit) => (this.draw = prepare())(width, limit);
  }

  invalidate(): void {
    this.lines = undefined;
  }

  render(width: number): string[] {
    if (this.lines && this.width === width) return this.lines;
    this.width = width;
    this.lines = this.draw(Math.max(1, width - 1), width);
    return this.lines;
  }
}

/** Name the command after environment assignments and common launch prefixes.
 * @example commandName('MODE=test env bash script.sh') // "bash"
 */
function commandName(command: string): string {
  return command.trim().split(/\s+/).find(word => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) && !["command", "env", "nohup", "sudo", "time"].includes(word)) ?? "Bash";
}

/** Describe multiline commands, pipelines, heredocs and timeouts.
 * @example commandFacts('cat file | sort', undefined) // ["1 pipe"]
 */
function commandFacts(command: string, timeout: number | undefined): string[] {
  const lines = command.split("\n").length;
  const pipes = command.match(/(?<!\|)\|(?!\|)/g)?.length ?? 0;
  return [
    ...(lines > 1 ? [`${lines} lines`] : []),
    ...(pipes > 0 ? [`${pipes} pipe${pipes === 1 ? "" : "s"}`] : []),
    ...(/(^|[^<])<<-?/.test(command) ? ["heredoc"] : []),
    ...(typeof timeout === "number" ? [`timeout ${timeout}s`] : []),
  ];
}

/** Cut a line that is wider than the limit; callers that know its width save the measuring.
 * @example fit("hello world", 8) // "hello..."
 */
function fit(line: string, limit: number, width = visibleWidth(line)): string {
  return width <= limit ? line : truncateToWidth(line, limit);
}

/** Wrap styled lines into finished box rows, each measured once: a long session draws tens of thousands. The gutter stands before a line's first row.
 * @example boxRows(["hello"], 12, 13, theme) // ["│ hello    │"]
 */
function boxRows(lines: string[], width: number, limit: number, theme: Theme, gutters?: string[]): string[] {
  const border = theme.fg("borderMuted", "│");
  const gutterWidth = gutters ? visibleWidth(gutters[0]) : 0;
  const innerWidth = Math.max(1, width - 4);
  const textWidth = Math.max(1, innerWidth - gutterWidth);
  const row = (gutter: string, text: string, columns: number): string =>
    fit(`${border} ${gutter}${text}${" ".repeat(Math.max(0, innerWidth - gutterWidth - columns))}${RESET} ${border}`, limit, 4 + Math.max(innerWidth, gutterWidth + columns));
  return lines.flatMap((line, index) => {
    const gutter = gutters?.[index] ?? "";
    const columns = visibleWidth(line);
    if (columns <= textWidth) return [row(gutter, line, columns)];
    return wrapTextWithAnsi(line, textWidth).map((text, part) => row(part ? " ".repeat(gutterWidth) : gutter, text, visibleWidth(text)));
  });
}

/** Close box rows into a box at the available width.
 * @example box(boxRows(["hello"], 12, 13, theme), 12, 13, theme) // A three-row box containing hello.
 */
function box(rows: string[], width: number, limit: number, theme: Theme, caption = ""): string[] {
  const border = (text: string) => theme.fg("borderMuted", text);
  const title = truncateToWidth(caption, Math.max(1, width - 6));
  const top = title
    ? `${border("┌─")} ${title} ${border("─".repeat(Math.max(1, width - 5 - visibleWidth(title))) + "┐")}`
    : border(`┌${"─".repeat(Math.max(1, width - 2))}┐`);
  return [fit(top, limit), ...rows, fit(border(`└${"─".repeat(Math.max(1, width - 2))}┘`), limit)];
}

/** Format display-only Bash with shfmt, leaving incomplete or unsupported syntax as written.
 * @example formatCommand("echo one;echo two") // "echo one\necho two"
 */
function formatCommand(command: string): string {
  try {
    return formatter.formatText({ filePath: "display.bash", fileText: command }).replace(/\n$/, "");
  } catch (error) {
    if (error instanceof Error && error.constructor === Error) return command;
    throw error;
  }
}

/** Top-level Bash call IDs in the entries Pi rebuilds the chat from, oldest first.
 * @example bashCallIds([{ type: "message", message: { role: "assistant", content: [{ type: "toolCall", name: "bash", id: "a" }] } }]) // ["a"]
 */
function bashCallIds(entries: Iterable<SavedEntry>): string[] {
  return Array.from(entries).flatMap(({ type, message }) => type === "message" && message?.role === "assistant" && Array.isArray(message.content)
    ? (message.content as { type?: unknown; name?: unknown; id?: unknown }[]).flatMap(block => block.type === "toolCall" && block.name === "bash" && typeof block.id === "string" ? [block.id] : [])
    : []);
}

/** Format each JavaScript body once; a declined body is cached too.
 * @example cachedJavascriptFormat(source => source.replace("=", " = "))("a=1\n") // "a = 1\n"
 */
function cachedJavascriptFormat(format: FormatJavascript): FormatJavascript {
  const displays = new Map<string, string>();
  return body => {
    if (!displays.has(body)) displays.set(body, format(body));
    return displays.get(body)!;
  };
}

/** Color a heredoc body with Pi's highlighter, noting the grammar set when a later one could color it differently.
 * @example highlightBody("print(1)", "python") // One Python-colored line.
 */
function highlightBody(body: string, language: string, fromFile?: boolean): string[] {
  if (fromFile || LATE_LANGUAGES.has(language)) usedGrammars = grammarSet();
  return highlightCode(body, language);
}

/** Fingerprint the theme colors highlighted text can contain, since renderers cannot tell a theme change from any other redraw.
 * @example themeColors(theme) === themeColors(theme) // true
 */
function themeColors(theme: Theme): string {
  return COMMAND_COLORS.map(color => theme.fg(color, "")).join("");
}

/** Format and highlight a command once per input, theme colors, grammar set and JavaScript formatter; Pi redraws past calls on every transcript-wide invalidation.
 * @example preparedCommand(state, "echo hi", theme, highlighter, undefined).titleColored // A syntax-colored "echo hi".
 */
function preparedCommand(state: RenderState, input: string, theme: Theme, highlighter: BashHighlighter, formatJavascript: FormatJavascript | undefined): PreparedCommand {
  const colors = themeColors(theme);
  // A formatter change matters only to a command whose highlighting offered a JavaScript body.
  if (state.command?.input === input && state.command.colors === colors && (state.command.grammars === undefined || state.command.grammars === grammarSet()) && (state.command.formatJavascript === formatJavascript || !state.command.offered)) return state.command;
  usedGrammars = undefined;
  let offered = false;
  let reshaped = false;
  const reshape = (body: string): string => {
    offered = true;
    const display = formatJavascript ? formatJavascript(body) : body;
    reshaped ||= display !== body;
    return display;
  };
  // The highlighter sees tabs, because only leading tabs may precede a <<- terminator;
  // the size cutoff still measures the displayed text.
  const source = sanitizedText(formatCommand(input));
  const expanded = expandTabs(source);
  const highlightedText = expanded.length > MAX_SOURCE_LENGTH ? expanded : expandTabs(highlighter.highlight(source, theme, reshape));
  // A formatted body changes the lines, so number and wrap what is drawn.
  const command = reshaped ? stripVTControlCharacters(highlightedText) : expanded;
  const sourceLines = command.split("\n");
  const highlighted = highlightedText.split("\n");
  const title = sourceLines[0].trim() || "…";
  // /reload hands commands over, and the formatter would keep the load it came from in memory with them.
  state.command = { input, colors, grammars: usedGrammars, formatJavascript: offered ? formatJavascript : undefined, offered, command, sourceLines, highlighted, title, titleColored: title === command ? highlightedText : undefined };
  return state.command;
}

/** Keep a text's box rows per width and border color: Ctrl+O and transcript-wide redraws draw every past call again.
 * @example boxedOnce(undefined, "hello", 13, theme, () => boxRows(["hello"], 12, 13, theme)).rows // ["│ hello    │"]
 */
function boxedOnce(last: Boxed | undefined, text: string, limit: number, theme: Theme, draw: () => string[]): Boxed {
  const border = theme.fg("borderMuted", "");
  return last?.limit === limit && last.text === text && last.border === border ? last : { text, border, limit, rows: draw() };
}

/** Draw the command, using a numbered box for multiline formatted input; collapsed boxes hide their middle rows.
 * @example commandRows(preparedCommand(state, "echo hi", theme, highlighter, undefined), highlighter, undefined, theme, "accent", false)(79, 80) // A syntax-colored Bash header.
 */
function commandRows(prepared: PreparedCommand, highlighter: BashHighlighter, timeout: number | undefined, theme: Theme, bullet: "warning" | "error" | "accent", expanded: boolean): Draw {
  const { command, sourceLines, highlighted, title } = prepared;
  const prefix = `${theme.fg(bullet, "● ")}${theme.bold("Bash ")}`;
  const facts = commandFacts(command, timeout);
  const suffix = facts.length ? theme.fg("dim", ` · ${facts.join(" · ")}`) : "";
  const prefixWidth = visibleWidth(prefix), suffixWidth = visibleWidth(suffix), titleWidth = visibleWidth(title);
  /** The fullest header that fits; the title is colored only for one that shows it. */
  const header = (width: number): string => {
    if (prefixWidth + titleWidth <= width) {
      prepared.titleColored ??= highlighter.highlight(title, theme);
      return `${prefix}${prepared.titleColored}${prefixWidth + titleWidth + suffixWidth <= width ? suffix : ""}`;
    }
    const name = commandName(command);
    const nameWidth = prefixWidth + visibleWidth(name);
    return nameWidth <= width ? `${prefix}${theme.fg("accent", name)}${nameWidth + suffixWidth <= width ? suffix : ""}` : prefix.trimEnd();
  };
  return (width, limit) => {
    const heading = fit(header(width), limit);
    if (sourceLines.length === 1 && prefixWidth + titleWidth + suffixWidth <= width) return [heading];
    const numberWidth = sourceLines.length > 1 ? Math.max(2, String(sourceLines.length).length) : 0;
    const numbers = numberWidth ? highlighted.map((_line, index) => `${theme.fg("muted", String(index + 1).padStart(numberWidth))} `) : undefined;
    const { rows } = prepared.boxed = boxedOnce(prepared.boxed, command, limit, theme, () => boxRows(highlighted.map(line => line || " "), width, limit, theme, numbers));
    if (expanded || rows.length <= PREVIEW_ROWS) return [heading, ...box(rows, width, limit, theme)];
    const hint = boxRows([`${theme.fg("muted", `… ${rows.length - PREVIEW_ROWS} more lines · `)}${keyHint("app.tools.expand", "to expand")}`], width, limit, theme);
    return [heading, ...box([...rows.slice(0, PREVIEW_ROWS / 2), ...hint, ...rows.slice(-PREVIEW_ROWS / 2)], width, limit, theme)];
  };
}

/** Remove untrusted terminal instructions before applying renderer-owned styling.
 * @example displayText('\x1b[31mhello\x1b[0m\x07') // "hello"
 */
function displayText(text: string): string {
  return expandTabs(sanitizedText(text));
}

/** Remove untrusted terminal instructions, keeping tabs.
 * @example sanitizedText('\x1b[31m\tok\x07') // "\tok"
 */
function sanitizedText(text: string): string {
  return stripVTControlCharacters(text).replace(/\r\n|\r/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

/** @example expandTabs('\tok') // "   ok" */
function expandTabs(text: string): string {
  return text.replace(/\t/g, "   ");
}

/** Interpret Pi's error footer only when Pi marks the call as failed.
 * @example parseOutput("Command exited with code 99", false, false) // {body: "Command exited with code 99", status: "✓"}
 */
function parseOutput(output: string, isError: boolean, partial: boolean): ParsedOutput {
  const body = displayText(output).trimEnd();
  if (partial) return { body, status: "running" };
  if (!isError) return { body, status: "✓" };
  const match = /(?:^|\n)(Command exited with code (\d+)|Command aborted|Command timed out after (\d+) seconds(?:\. [^\n]*)?)\s*$/.exec(body);
  if (!match) return { body, status: "✗ failed" };
  const status = match[2] ? `✗ exit ${match[2]}` : match[3] ? `✗ timeout ${match[3]}s` : "✗ aborted";
  return { body: body.slice(0, match.index).trimEnd(), status };
}

/** Spell a byte count in kB, using Pi's 1024-byte unit so it matches Pi's truncation notices.
 * @example kilobytes(588895) // "575.1 kB"
 */
function kilobytes(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} kB`;
}

/** Recognize complete JSON within the highlighting budget, without reformatting it.
 * @example isJson('{"enabled":true}') // true
 */
function isJson(output: string): boolean {
  if (output.length > JSON_HIGHLIGHT_MAX_BYTES || Buffer.byteLength(output, "utf8") > JSON_HIGHLIGHT_MAX_BYTES) return false;
  try {
    JSON.parse(output);
    return true;
  } catch {
    return false;
  }
}

/** Recognize JSON Lines: every non-empty line, as written, is one JSON object or array.
 * @example isJsonLines('{"id":1}\n\n[2]') // true
 * @example isJsonLines('1\n2') // false
 */
function isJsonLines(output: string): boolean {
  const lines = output.split("\n").filter(line => line.trim());
  return lines.length > 0 && lines.every(line => {
    try {
      const value: unknown = JSON.parse(line);
      return typeof value === "object" && value !== null;
    } catch {
      return false;
    }
  });
}

/** Color a body that is one JSON document or JSON Lines, as written, once per body and theme colors; undefined for any other body.
 * Pi draws every past result again on each transcript-wide invalidation.
 * @example styledJson({}, '{"id":1}\n{"id":2}', colors) // Two JSON-colored lines.
 */
function styledJson(state: RenderState, body: string, colors: string): string | undefined {
  if (state.json?.body !== body || state.json.colors !== colors) {
    const parts = isJson(body) ? [body] : isJsonLines(body) ? body.split("\n") : undefined;
    state.json = { body, colors, styled: parts?.map(part => highlightCode(part, "json").join("\n")).join("\n") };
  }
  return state.json.styled;
}

export default async function prettyBash(pi: ExtensionAPI): Promise<void> {
  const highlighter = await createBashHighlighter(highlightBody, getLanguageFromPath);
  const active = new Set<RenderState>();
  const finish = (state: RenderState): void => {
    if (state.timer) clearInterval(state.timer);
    state.timer = undefined;
    state.endedAt ??= Date.now();
    active.delete(state);
  };
  const keptRows = handover[KEPT_ROWS]?.source === SOURCE ? handover[KEPT_ROWS].rows : new Map<string, KeptRow>();
  delete handover[KEPT_ROWS];
  // Weak, so that rows Pi drops, as after a compaction, can go.
  const finished = new Map<string, WeakRef<RenderState>>();
  const keepRows = (): void => {
    const rows = Array.from(finished).flatMap(([id, reference]): [string, KeptRow][] => {
      const state = reference.deref();
      // A copy: the old rows may still be drawn after their highlighter is gone.
      return state?.command ? [[id, { command: { ...state.command }, json: state.json, output: state.output }]] : [];
    });
    handover[KEPT_ROWS] = { source: SOURCE, rows: new Map(rows) };
  };
  const stopTimers = (): void => { for (const state of active) finish(state); };
  pi.on("agent_end", stopTimers);
  pi.on("session_shutdown", ({ reason }) => { stopTimers(); if (reason === "reload") keepRows(); highlighter.dispose(); });
  let javascript: { format: FormatJavascript; savedCalls: PreviewWindow } | undefined;
  const syncSavedCalls = (_event: unknown, context: ExtensionContext): void => javascript?.savedCalls.sync(bashCallIds(context.sessionManager.buildContextEntries()));
  pi.on("session_start", (event, context) => {
    const request: FormatterRequest = {};
    pi.events.emit(JAVASCRIPT_FORMATTER_CHANNEL, request);
    javascript = request.format && request.createPreviewWindow ? { format: request.format, savedCalls: request.createPreviewWindow() } : undefined;
    syncSavedCalls(event, context);
    keptRows.clear();
  });
  pi.on("session_tree", syncSavedCalls);
  pi.on("session_compact", syncSavedCalls);
  pi.on("tool_execution_start", event => {
    if (!event.parentToolCallId && event.toolName === "bash") javascript?.savedCalls.add(event.toolCallId);
  });

  const renderers: ToolRenderers = {
    renderShell: "self",
    renderCall(args: unknown, theme: Theme, context: Context) {
      const { state } = context;
      Object.assign(state, keptRows.get(context.toolCallId));
      keptRows.delete(context.toolCallId);
      if (context.executionStarted && context.isPartial && state.startedAt === undefined && state.endedAt === undefined) {
        state.startedAt = Date.now();
        state.timer = setInterval(context.invalidate, 1000);
        state.timer.unref?.();
        active.add(state);
      }
      if (!context.isPartial) finish(state);
      const { command, timeout } = (args ?? {}) as BashArguments;
      // Let Pi fall back for malformed arguments before it hands the component to the TUI.
      if (typeof (command ?? "") !== "string") throw new TypeError("Bash command must be a string");
      // The bullet turns red exactly when the result caption does: a final result Pi marks as an error.
      const bullet = context.executionStarted && context.isPartial && state.endedAt === undefined ? "warning" : !context.isPartial && context.isError ? "error" : "accent";
      const { toolCallId, invalidate, argsComplete, isPartial, expanded } = context;
      return new BashDisplay(() => {
        // Saved calls never get argsComplete, but a final result lets the newest 256 format their JavaScript.
        const format = javascript && (argsComplete || (!isPartial && javascript.savedCalls.includes(toolCallId, state, invalidate)))
          ? (state.formatJavascript ??= cachedJavascriptFormat(javascript.format))
          : undefined;
        return commandRows(preparedCommand(state, command ?? "", theme, highlighter, format), highlighter, timeout, theme, bullet, expanded);
      });
    },
    renderResult(result: Result, options, theme: Theme, context: Context) {
      if (!options.isPartial) {
        finish(context.state);
        if (finished.get(context.toolCallId)?.deref() !== context.state) finished.set(context.toolCallId, new WeakRef(context.state));
      }
      const duration = context.durationMs ?? (context.state.startedAt === undefined ? undefined : (context.state.endedAt ?? Date.now()) - context.state.startedAt);
      const { state, isError } = context;
      return new BashDisplay(() => {
        const output = result.content.filter(part => part.type === "text").map(part => part.text).join("\n");
        const details = result.details as BashToolDetails | undefined;
        const truncation = details?.truncation;
        const parsed = parseOutput(output, isError, options.isPartial);
        if (truncation?.truncated) parsed.body = parsed.body.replace(/\n*\[Showing [^\]]*\]\s*$/, "");
        const count = parsed.body ? parsed.body.split("\n").length : 0;
        const countLabel = truncation?.truncated ? `${truncation.outputLines}/${truncation.totalLines} lines` : `${count} line${count === 1 ? "" : "s"}`;
        const caption = [
          theme.fg(options.isPartial ? "warning" : isError ? "error" : "success", parsed.status),
          ...(duration === undefined ? [] : [theme.fg("muted", `${(duration / 1000).toFixed(1)}s`)]),
          ...(count ? [theme.fg("muted", countLabel)] : []),
          ...(truncation?.truncated ? [`${theme.fg("warning", "truncated")} ${theme.fg("dim", `${kilobytes(truncation.outputBytes)} / ${kilobytes(truncation.totalBytes)}`)}`] : []),
        ].join(theme.fg("dim", " · "));
        const highlightable = !options.isPartial && !truncation?.truncated && output.length <= JSON_HIGHLIGHT_MAX_BYTES && Buffer.byteLength(output, "utf8") <= JSON_HIGHLIGHT_MAX_BYTES;
        const json = highlightable ? styledJson(state, parsed.body, themeColors(theme)) : undefined;
        const styled = json ?? parsed.body.split("\n").map(line => theme.fg("toolOutput", line)).join("\n");
        return (width, limit) => {
          if (!parsed.body.trim()) return ["", fit(`${caption}${theme.fg("dim", " · ")}${theme.fg("muted", options.isPartial ? "waiting for output" : "no output")}`, limit)];
          const { rows } = state.output = boxedOnce(state.output, styled, limit, theme, () => boxRows(styled.split("\n"), width, limit, theme));
          const skippedCount = options.expanded ? 0 : Math.max(0, rows.length - PREVIEW_ROWS);
          const visualLines = rows.slice(skippedCount);
          const hint = skippedCount ? boxRows([`${theme.fg("muted", `… ${skippedCount} earlier lines · `)}${keyHint("app.tools.expand", "to expand")}`], width, limit, theme) : [];
          const outputPath = details?.fullOutputPath ? wrapTextWithAnsi(theme.fg("muted", `Full output: ${displayText(details.fullOutputPath)}`), width).map(line => fit(line, limit)) : [];
          return ["", ...box([...hint, ...visualLines], width, limit, theme, caption), ...outputPath];
        };
      });
    },
  };
  pi.registerToolRenderer((name, next) => name === "bash" ? renderers : next());
}
