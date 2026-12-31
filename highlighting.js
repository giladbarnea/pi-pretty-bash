// @ts-check
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Language, Parser, Query } from "web-tree-sitter";

/** @typedef {import('./highlighting.d.ts').BashTheme} Theme */
/** @typedef {import('./highlighting.d.ts').BashHighlighter} BashHighlighter */
/** @typedef {import('./highlighting.d.ts').HighlightCode} HighlightCode */
/** @typedef {import('./highlighting.d.ts').LanguageFromPath} LanguageFromPath */
/** @typedef {import('web-tree-sitter').Node} BashNode */
/** @typedef {{name: string, fromFile?: true}} HeredocLanguage */
/** @typedef {{start: number, end: number, pattern: number, style: number}} Span */
/** @typedef {{start: number, end: number, draw: () => string}} EmbeddedCode */
/** @typedef {{switches: RegExp, values: RegExp}} CommandOptions */

// Cooperative work limits, not a wall-clock deadline. Past the source or work limit the source is returned uncolored.
export const MAX_SOURCE_LENGTH = 16_384;
const MAX_WORK_CHECKS = 256;

// A quoted heredoc delimiter declares its body's language, like a Markdown fence; any other quoted one leaves it to the command.
/** @type {ReadonlyMap<string, string>} */
const HEREDOC_LANGUAGES = new Map([
  ['PY', 'python'], ['PYTHON', 'python'], ['PYEOF', 'python'],
  ['JS', 'javascript'], ['JAVASCRIPT', 'javascript'], ['NODE', 'javascript'], ['JXA', 'javascript'],
  ['TS', 'typescript'], ['JSON', 'json'], ['PATCH', 'diff'], ['DIFF', 'diff'], ['RUBY', 'ruby'],
]);
/** @type {ReadonlyMap<string, string>} */
const PROGRAM_LANGUAGES = new Map([['python', 'python'], ['node', 'javascript']]);
const PYTHON_EVAL = /^-[bBdEiIOPqRsSuvx]*c$/;
const NODE_EVAL = /^(?:-[ep]|--eval|--print)$/;
const INTERPRETER_NAME = /^(?:[\w./-]+\/)?(node|python[\d.]*)$/;
const EVAL_FLAG_IN_SOURCE = /\s-(?:[ep]|[bBdEiIOPqRsSuvx]*c|-(?:eval|print))(?=[\s"'=])/;
const INLINE_EXCLUDED_SUBTREES = new Set(['command_substitution', 'process_substitution', 'heredoc_body', 'ERROR']);
// Skip only options whose arity is known: a script operand or a value that looks like -e/-c must not select a language.
/** @type {Record<'node' | 'python' | 'uv', CommandOptions>} */
const OPTIONS = {
  node: {
    switches: /^--(?:no-warnings|enable-source-maps|(?:no-)?experimental-(?:strip-types|transform-types))$/,
    values: /^(?:-[rC]|--(?:input-type|require|import|conditions|(?:experimental-)?loader|env-file(?:-if-exists)?))$/,
  },
  python: { switches: /^-[bBdEiIOPqRsSuvx]+$/, values: /^-[WX]$/ },
  uv: {
    switches: /^(?:-[qv]|--(?:no-project|no-sync|isolated|quiet|verbose|offline|locked|frozen))$/,
    values: /^(?:-p|--(?:python|with(?:-editable|-requirements)?|directory|project))$/,
  },
};
// One rule for every program: it runs the heredoc as its script when only flags, or flags and a lone `-`, follow its name.
// Any other word there may be a file, a module or inline code that reads the body as data, so the body keeps its Bash colors.
// `uv run` may stand before the name, with flags of at most one value each. No flag can also match as the name, so the pattern takes linear time.
const RUNS_HEREDOC = /^(?:uv\s+run\s+(?:-\S+\s+(?:[^\s-]\S*\s+)?)*)?(?:(?!-)\S*\/)?(python|node)[\d.]*(?:\s+-\S+)*(?:\s+-(?:\s.*)?)?$/s;
// From a heredoc's marker: another `<<` before its own, or after it, on the same command line; a trailing backslash continues the line.
// Each search stops at the nearest one, so a line of many heredocs takes linear time.
const SHARES_LINE = /(?<=<<(?:[^\n]|\\\n)*?<<-?[ \t]*)|(?:[^\n]|\\\n)*?<</y;
// From a heredoc's `<<` back to the command it feeds: the last one of the list or pipeline before it.
/** @type {Record<string, 'previousSibling' | 'firstChild' | 'lastNamedChild'>} */
const TOWARD_COMMAND = { file_redirect: 'previousSibling', redirected_statement: 'firstChild', negated_command: 'lastNamedChild', list: 'lastNamedChild', pipeline: 'lastNamedChild' };

/** @type {Record<string, number>} */
const CAPTURE_STYLES = {
  function: 1, subcommand: 2, keyword: 3, label: 3, option: 4,
  string: 5, heredoc: 5, variable: 6, constant: 6, assign: 6,
  operator: 7, redirect: 7, comment: 8, number: 9, glob: 9,
  'variable.parameter': 0, 'string.special': 0, 'string.special.path': 0,
  'punctuation.bracket': 10, 'punctuation.delimiter': 7,
  'punctuation.special': 6, 'character.special': 6, 'keyword.directive': 8,
  none: 0,
};
/** @type {ReadonlyArray<{color: Parameters<Theme['fg']>[0], bold?: boolean, italic?: boolean} | null>} */
const STYLES = [
  null, { color: 'syntaxFunction', bold: true }, { color: 'syntaxFunction' },
  { color: 'syntaxKeyword' }, { color: 'syntaxType' }, { color: 'syntaxString' },
  { color: 'syntaxVariable' }, { color: 'syntaxOperator', bold: true },
  { color: 'syntaxComment', italic: true }, { color: 'syntaxNumber' },
  { color: 'syntaxPunctuation' },
];

// WASM grammars cannot be unloaded, and Pi re-evaluates extension modules on every /reload.
// One grammar per web-tree-sitter runtime (keyed by its Language class) keeps reloads from leaking.
/** @type {WeakMap<typeof Language, Promise<Language>>} */
const grammars = /** @type {Record<symbol, WeakMap<typeof Language, Promise<Language>> | undefined>} */ (/** @type {unknown} */ (globalThis))[Symbol.for('pi-pretty-bash.grammars')] ??= new WeakMap();

/** Load the Bash grammar once per web-tree-sitter runtime.
 * @returns {Promise<Language>}
 * @example await loadGrammar() === await loadGrammar()
 */
function loadGrammar() {
  const cached = grammars.get(Language) ?? Parser.init().then(() => Language.load(fileURLToPath(new URL('./assets/tree-sitter-bash.wasm', import.meta.url))));
  grammars.set(Language, cached);
  return cached;
}

/** Stop at the first argument that isn't a known interpreter or launcher option.
 * @param {BashNode[]} args
 * @param {number} start
 * @param {CommandOptions} options
 * @returns {number}
 * @example afterOptions(args, 0, OPTIONS.node) // 2 for `--input-type module -e '...'`.
 */
function afterOptions(args, start, options) {
  let index = start;
  for (; index < args.length; index++) {
    const text = args[index].text;
    if (options.switches.test(text)) continue;
    const equals = text.indexOf('=');
    const flag = equals < 0 ? text : text.slice(0, equals);
    if (!options.values.test(flag)) break;
    if (equals < 0) index++;
  }
  return index;
}

/** Find the standalone script word selected by a Node or Python eval flag, not by a file or module operand.
 * @param {BashNode} command
 * @param {string} source
 * @returns {{argument: BashNode, language: string} | undefined}
 * @example evalArgument(command, "uv run python3 -c 'print(42)'") // The quoted argument and 'python'.
 */
function evalArgument(command, source) {
  let name = command.childForFieldName('name')?.text ?? '';
  if (!/(?:^|\/)(?:node|python[\d.]*|uv)$/.test(name)) return undefined;
  const args = command.childrenForFieldName('argument');
  let index = 0;
  if (name.split('/').at(-1) === 'uv' && args[0]?.text === 'run') {
    index = afterOptions(args, 1, OPTIONS.uv);
    name = args[index++]?.text ?? '';
  }
  const interpreter = INTERPRETER_NAME.exec(name)?.[1];
  if (!interpreter) return undefined;
  const python = interpreter !== 'node';
  const flags = python ? PYTHON_EVAL : NODE_EVAL;
  index = afterOptions(args, index, python ? OPTIONS.python : OPTIONS.node);
  const option = args[index];
  if (!option) return undefined;
  const following = args[index + 1];
  const gap = following && source.slice(option.endIndex, following.startIndex).replaceAll('\\\n', '');
  let argument = gap && flags.test(option.text) ? following : undefined;
  if (option.type === 'concatenation' && option.childCount === 2) {
    const flag = option.firstChild?.text ?? '';
    if (python ? flags.test(flag) : flag === '--eval=') argument = option.lastChild ?? undefined;
  }
  if (!argument || argument.hasError) return undefined;
  if (argument.type !== 'raw_string' && (argument.type !== 'string' || argument.namedChildren.some(child => child.type !== 'string_content'))) return undefined;
  return { argument, language: python ? 'python' : 'javascript' };
}

/** Color the literal interpreted text, then restore the Bash escape backslashes to their display positions.
 * @param {string} source
 * @param {string} language
 * @param {HighlightCode} highlightCode
 * @returns {string}
 * @example colorDoubleQuoted('print(\\"hi\\")', 'python', highlightCode) // Colored Python, still showing both backslashes.
 */
function colorDoubleQuoted(source, language, highlightCode) {
  /** @type {number[]} */
  const escapes = [];
  const script = source.replace(/\\([$`"\\])/g, (_escaped, character, index) => {
    escapes.push(index - escapes.length);
    return character;
  });
  const colored = highlightCode(script, language).join('\n');
  if (!escapes.length) return colored;
  let position = 0;
  let escape = 0;
  return colored.replace(/\x1b\[[\d;]*m|[\s\S]/g, token => {
    if (token.startsWith('\x1b') || position++ !== escapes[escape]) return token;
    escape++;
    return '\\' + token;
  });
}

/** Visit commands once, skipping expansions, heredoc data and recovery subtrees.
 * @param {BashNode} root
 * @returns {Generator<BashNode>}
 * @example [...inlineCommands(root)] // Only `echo` in `echo "$(node -e '1')"`.
 */
function* inlineCommands(root) {
  const cursor = root.walk();
  try {
    // Bash lists nest to the left. Advance the cursor instead of walking to the root for each command.
    for (;;) {
      const type = cursor.nodeType;
      if (type === 'command') yield cursor.currentNode;
      if (!INLINE_EXCLUDED_SUBTREES.has(type) && cursor.gotoFirstChild()) continue;
      while (!cursor.gotoNextSibling()) {
        if (!cursor.gotoParent()) return;
      }
    }
  } finally {
    cursor.delete();
  }
}

/** Locate a literal body in a command without changing its shell quotes.
 * @param {BashNode} command
 * @param {string} source
 * @param {HighlightCode} highlightCode
 * @returns {EmbeddedCode | undefined}
 * @example inlineCode(command, "node -e '1+2'", highlightCode) // A colored `1+2`, without the outer quotes.
 */
function inlineCode(command, source, highlightCode) {
  const script = evalArgument(command, source);
  if (!script) return undefined;
  const { argument, language } = script;
  const start = argument.startIndex + 1;
  const end = argument.endIndex - 1;
  if (start >= end || end >= source.length) return undefined;
  // The Bash grammar can split a continued word into two arguments. Do not color just its first segment.
  if (/^(?:\\\n)+[^\s;&|()<>]/.test(source.slice(argument.endIndex))) return undefined;
  const body = source.slice(start, end);
  const doubleQuoted = argument.type === 'string';
  if (doubleQuoted && body.includes('\\\n')) return undefined;
  return { start, end, draw: () => doubleQuoted ? colorDoubleQuoted(body, language, highlightCode) : highlightCode(body, language).join('\n') };
}

/** Read an explicitly quoted language label.
 * @param {string} delimiter
 * @returns {string | undefined}
 * @example heredocLabel("'PY'") === 'PY'
 */
function heredocLabel(delimiter) {
  return /^(['"])([A-Z]+)\1$/.exec(delimiter)?.[2];
}

/** Whether another heredoc starts on the same command line. The grammar then gives a heredoc the other one's body, or the commands after both.
 * @param {number} markerStart
 * @param {string} source
 * @returns {boolean}
 * @example sharesLine(6, "cat <<'EOF' && cat <<'END'") === true && sharesLine(6, "cat <<'EOF'\ncat <<'END'") === false
 */
function sharesLine(markerStart, source) {
  SHARES_LINE.lastIndex = markerStart;
  return SHARES_LINE.test(source);
}

/** Find the file a bare cat copies this heredoc to, without looking at other pipeline or list commands.
 * @param {BashNode} start
 * @param {BashNode | null | undefined} leading
 * @param {string} source
 * @returns {string | undefined}
 * @example catDestination(start, redirect, "cat > app.py <<'EOF'") === 'app.py'
 */
function catDestination(start, leading, source) {
  const redirects = [];
  for (let node = leading; node?.type === 'file_redirect'; node = node.previousSibling) redirects.push(node);
  redirects.reverse();
  // The recovery tree can split off `cat > file` before the heredoc error, even with no shell separator.
  const operatorStart = start.previousSibling?.startIndex ?? start.startIndex;
  if (leading?.type === 'redirected_statement' && /^[ \t]*$/.test(source.slice(leading.endIndex, operatorStart).replaceAll('\\\n', ''))) {
    redirects.push(...leading.childrenForFieldName('redirect').filter(node => node.type === 'file_redirect'));
  }
  let headerEnd = source.indexOf('\n', start.endIndex);
  while (headerEnd >= 0 && source[headerEnd - 1] === '\\') headerEnd = source.indexOf('\n', headerEnd + 1);
  const limit = headerEnd < 0 ? source.length : headerEnd;
  // A recovery node spanning the body can wrap the last header redirect.
  const next = start.nextSibling;
  let trailing = next?.type === 'ERROR' && next.endIndex > limit ? next.firstChild : next;
  for (; trailing?.type === 'file_redirect' && trailing.startIndex < limit; trailing = trailing.nextSibling) redirects.push(trailing);
  // Streaming trees can put Bash nodes from the partial body directly beside the header's nodes.
  if (trailing && trailing.startIndex < limit && !['comment', 'pipeline', '&&', '||', ';', '&'].includes(trailing.type)) return undefined;
  let output;
  for (const redirect of redirects) {
    const operator = redirect.children.find(child => !child.isNamed)?.type ?? '';
    const descriptor = redirect.childForFieldName('descriptor')?.text ?? (operator.startsWith('<') ? '0' : '1');
    const destinations = redirect.childrenForFieldName('destination');
    if (destinations.length !== 1 || (descriptor === '0' && redirect.startIndex > start.startIndex)) return undefined;
    if (descriptor === '1') output = /^(>|>>|>\||&>|&>>)$/.test(operator) ? destinations[0].text : undefined;
  }
  const path = output?.replace(/^(['"])(.*)\1$/s, '$2');
  return path && /\.[a-z0-9]+$/i.test(path) ? path : undefined;
}

/** Name a quoted heredoc's language from its delimiter, the command running it, or the file cat writes.
 * @param {BashNode} start
 * @param {string} source
 * @param {LanguageFromPath} languageFromPath
 * @returns {HeredocLanguage | undefined}
 * @example heredocLanguage(start, "python3 - <<'EOF'\nprint(1)\nEOF", languageFromPath)?.name === 'python'
 */
function heredocLanguage(start, source, languageFromPath) {
  const label = heredocLabel(start.text);
  if (!label) return undefined;
  const declared = HEREDOC_LANGUAGES.get(label);
  if (declared) return { name: declared };
  if (sharesLine(start.startIndex, source)) return undefined;
  const operator = start.previousSibling;
  const leading = operator?.previousSibling ?? operator?.parent?.previousSibling;
  let command = leading;
  while (command && TOWARD_COMMAND[command.type]) command = command[TOWARD_COMMAND[command.type]];
  const name = command?.childForFieldName('name');
  const program = command && name && RUNS_HEREDOC.exec(source.slice(name.startIndex, command.endIndex).replaceAll('\\\n', ' '))?.[1];
  const runs = program ? PROGRAM_LANGUAGES.get(program) : undefined;
  if (runs) return { name: runs };
  if (name?.text !== 'cat' || command?.childForFieldName('argument')) return undefined;
  const destination = catDestination(start, leading, source);
  const language = destination && languageFromPath(destination);
  return typeof language === 'string' ? { name: language, fromFile: true } : undefined;
}

/** Whether a line ends a heredoc: Bash requires the whole line to be the delimiter; `<<-` first strips leading tabs, never spaces.
 * @param {string} line
 * @param {string} delimiter
 * @param {boolean} stripsTabs
 * @returns {boolean}
 * @example isTerminator('\tPY', 'PY', true) === true && isTerminator('  PY', 'PY', true) === false && isTerminator('\tPY', 'PY', false) === false
 */
function isTerminator(line, delimiter, stripsTabs) {
  return (stripsTabs ? line.replace(/^\t+/, '') : line) === delimiter;
}

/** Whether a heredoc ends at its own terminator line within the source, not at a synthetic close past it.
 * @param {import('web-tree-sitter').Node} redirect
 * @param {string} source
 * @param {string} label
 * @returns {boolean}
 * @example closedInSource(redirect, "node <<'JS'\n1\nJS", 'JS') === true
 */
function closedInSource(redirect, source, label) {
  const end = redirect.namedChildren.find(node => node?.type === 'heredoc_end');
  if (!end || end.endIndex > source.length) return false;
  const lineEnd = source.indexOf('\n', end.startIndex);
  const line = source.slice(source.lastIndexOf('\n', end.startIndex - 1) + 1, lineEnd < 0 ? source.length : lineEnd);
  return isTerminator(line, label, redirect.children.some(child => child?.type === '<<-'));
}

/** Map a query capture to a style index; unknown authored captures fail at startup.
 * @param {string} name
 * @returns {number | undefined}
 * @example captureStyle('variable.parameter') === 0
 */
function captureStyle(name) {
  if (name.startsWith('_') || name === 'spell' || name === 'nospell') return undefined;
  const style = CAPTURE_STYLES[name] ?? CAPTURE_STYLES[name.split('.')[0]];
  if (style === undefined) throw new Error(`Unknown Bash highlight capture: ${name}`);
  return style;
}

/** Paint runs of equal style without changing visible text or carrying styles across lines.
 * @param {string} source
 * @param {Uint8Array} owners
 * @param {Theme} theme
 * @returns {string}
 * @example paint('echo', new Uint8Array(4), theme) === 'echo'
 */
function paint(source, owners, theme) {
  let output = '';
  for (let start = 0; start < source.length;) {
    let end = start + 1;
    while (end < source.length && owners[end] === owners[start] && source[end] !== '\n' && source[start] !== '\n') end++;
    const text = source.slice(start, end);
    const style = STYLES[owners[start]];
    const colored = style && text !== '\n' ? theme.fg(style.color, text) : text;
    output += style?.bold ? theme.bold(colored) : style?.italic ? theme.italic(colored) : colored;
    start = end;
  }
  return output;
}

/** Initialize a synchronous, theme-aware Bash highlighter. Callers supply already-sanitized display text
 * and the host's code highlighter for embedded languages, so no second Pi runtime is imported.
 * @param {HighlightCode} highlightCode
 * @param {LanguageFromPath} [languageFromPath]
 * @returns {Promise<BashHighlighter>}
 * @example const highlighter = await createBashHighlighter(highlightCode); highlighter.highlight('git status', theme);
 */
export async function createBashHighlighter(highlightCode, languageFromPath = () => undefined) {
  const language = await loadGrammar();
  const query = new Query(language, readFileSync(new URL('./assets/bash.scm', import.meta.url), 'utf8'));
  const captureStyles = new Map(query.captureNames.map(name => [name, captureStyle(name)]));
  const parser = new Parser().setLanguage(language);
  let disposed = false;
  return {
    highlight(source, theme, formatJavascript) {
      if (disposed || source.length > MAX_SOURCE_LENGTH) return source;
      let remaining = MAX_WORK_CHECKS;
      const options = { progressCallback: () => --remaining <= 0 };
      // Only the tree uses the parsed text; painting reads the original source at the same offsets.
      let text = source;
      let closed = false;
      // Each masked position is masked once: re-masking the same end would repeat forever on a streaming heredoc.
      const maskedAt = new Set();
      // Backstop: each pass masks a position not masked before, or closes the open heredoc once. Past this ceiling, return the source uncolored.
      const maxPasses = source.split('\n').length + 2;
      let passes = 0;
      // Without `<<` there is no heredoc to look for, and each search walks the whole tree.
      const mayHoldHeredoc = source.includes('<<');
      let tree = parser.parse(text, null, options);
      try {
        for (;;) {
          if (!tree || ++passes > maxPasses) return source;
          if (!mayHoldHeredoc) break;
          // tree-sitter-bash ends a heredoc at any line that starts with its delimiter, even indented (JSON under 'JS', '  PY');
          // a terminator must be the whole line, so mask the false one, same length, and parse again.
          const falseEnd = tree.rootNode.descendantsOfType('heredoc_end').find(node => {
            const at = node.endIndex - node.text.trimStart().length;
            if (at >= text.length || maskedAt.has(at)) return false;
            const lineEnd = text.indexOf('\n', node.endIndex);
            const line = text.slice(text.lastIndexOf('\n', node.startIndex - 1) + 1, lineEnd < 0 ? text.length : lineEnd);
            return !isTerminator(line, node.text, node.parent?.children.some(child => child?.type === '<<-') ?? false);
          });
          // A streaming heredoc has no terminator yet; close it synthetically so its body parses as it will when complete.
          const open = closed ? undefined : tree.rootNode.descendantsOfType('heredoc_start').find(node => node.parent?.type !== 'heredoc_redirect');
          const openLabel = open && heredocLanguage(open, source, languageFromPath) && heredocLabel(open.text);
          if (!falseEnd && !openLabel) break;
          const masked = falseEnd && falseEnd.endIndex - falseEnd.text.trimStart().length;
          text = masked === undefined ? `${text}\n${openLabel}\n` : `${text.slice(0, masked)}\x7f${text.slice(masked + 1)}`;
          closed ||= masked === undefined;
          if (masked !== undefined) maskedAt.add(masked);
          tree.delete();
          tree = parser.parse(text, null, options);
        }
        const captures = query.captures(tree.rootNode, options);
        if (remaining <= 0) return source;
        /** @type {Span[]} */
        const spans = [];
        for (const capture of captures) {
          const style = captureStyles.get(capture.name);
          if (style === undefined) continue;
          spans.push({ start: capture.node.startIndex, end: capture.node.endIndex, pattern: capture.patternIndex, style });
        }
        spans.sort((left, right) => (right.end - right.start) - (left.end - left.start) || left.pattern - right.pattern);
        const owners = new Uint8Array(source.length);
        for (const span of spans) owners.fill(span.style, span.start, span.end);
        /** @type {EmbeddedCode[]} */
        const embedded = [];
        const commands = EVAL_FLAG_IN_SOURCE.test(source) && /(?:node|python[\d.]*)\s/.test(source) ? inlineCommands(tree.rootNode) : [];
        for (const command of commands) {
          const code = inlineCode(command, source, highlightCode);
          if (code) embedded.push(code);
        }
        for (const redirect of mayHoldHeredoc ? tree.rootNode.descendantsOfType('heredoc_redirect') : []) {
          const start = redirect.namedChildren.find(node => node?.type === 'heredoc_start');
          const body = redirect.namedChildren.find(node => node?.type === 'heredoc_body');
          const language = start && heredocLanguage(start, source, languageFromPath);
          if (!body || !language) continue;
          // tree-sitter-bash starts the body after its leading whitespace and blank lines; the host highlights the body as written.
          const headerEnd = source.indexOf('\n', source.slice(0, body.startIndex).trimEnd().length);
          const bodyStart = headerEnd + 1;
          if (headerEnd < 0 || bodyStart >= source.length) continue;
          const end = Math.min(body.endIndex, source.length);
          embedded.push({ start: bodyStart, end, draw: () => {
            const bodySource = source.slice(bodyStart, end);
            // The body runs up to its terminator, so a <<- terminator's leading tabs end it; they stay out of the formatter.
            const code = bodySource.slice(0, bodySource.lastIndexOf('\n') + 1);
            const display = formatJavascript && !language.fromFile && language.name === 'javascript' && closedInSource(redirect, source, start.text.slice(1, -1)) ? formatJavascript(code) + bodySource.slice(code.length) : bodySource;
            return highlightCode(display, language.name, language.fromFile).join('\n');
          } });
        }
        let output = '';
        let position = 0;
        for (const { start, end, draw } of embedded.sort((left, right) => left.start - right.start)) {
          if (start < position) continue;
          output += paint(source.slice(position, start), owners.subarray(position, start), theme) + draw();
          position = end;
        }
        return output + paint(source.slice(position), owners.subarray(position), theme);
      } finally {
        tree?.delete();
        parser.reset();
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      query.delete();
      parser.delete();
    },
  };
}
