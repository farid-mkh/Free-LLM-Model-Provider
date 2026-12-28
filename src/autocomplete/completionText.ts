// Pure helpers that decide what to ask for and clean what comes back.

/** A block is suggested when nothing but closing punctuation follows the cursor on its line. */
export function wantsBlock(lineRest: string): boolean {
  return /^[\s)\]}>;,'"`]*$/.test(lineRest);
}

export interface Surroundings { lineRest?: string; following?: string[]; preceding?: string[]; block?: boolean; truncated?: boolean; languageId?: string }

const maxLines = 30;
const openers: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
const count = (text: string, char: string) => text.split(char).length - 1;
// True when the text closes a bracket that it never opened.
const unopened = (text: string, closer: string) => count(text, closer) > count(text, openers[closer]!);

export function cleanCompletion(raw: string, linePrefix: string, around: Surroundings = {}): string {
  const { lineRest = '', following = [], preceding = [], block = true, truncated = false, languageId } = around;
  let value = raw.replace(/\r\n/g, '\n').slice(0, 4000);
  const cut = truncated || raw.length > 4000;
  const fenced = value.match(/^\s*```[^\n]*\n([\s\S]*?)(?:\n[ \t]*```[\s\S]*)?$/);
  if (fenced) value = fenced[1]!;
  // Some models echo the prompt's markers, followed by code that is already there.
  value = value.replace(/^\s*<code>\n/, '').split(/<\/code>|<CURSOR>/)[0]!;
  if (/^\s*(?:Here is|Here's|Sure[,!]|Explanation:)/i.test(value)) return '';
  if (linePrefix && value.startsWith(linePrefix)) value = value.slice(linePrefix.length);
  else if (linePrefix.trim().length > 2 && value.startsWith(linePrefix.trimStart())) value = value.slice(linePrefix.trimStart().length);
  // Drop a repeat of the comment or opening line just above the cursor.
  const above = [...preceding].reverse().find(line => line.trim())?.trim();
  const [first = '', ...others] = value.replace(/^\n+/, '').split('\n');
  if (above && /[{:]$|^(\/\/|#|\/\*)/.test(above) && first.trim() === above) value = others.join('\n').replace(/^[ \t]+/, linePrefix.trim() ? '$&' : '');
  // A reply cut off by the output limit ends in an unfinished line.
  if (cut) value = value.slice(0, Math.max(0, value.lastIndexOf('\n')));

  const lines = value.split('\n').slice(0, block ? maxLines : undefined);
  value = block ? lines.join('\n') : lines.find(line => line.trim()) ?? '';
  value = value.trimEnd();

  // Drop what the reply repeats from the rest of the current line.
  const rest = lineRest.trim();
  if (rest.length > 1 && !block && value.endsWith(rest)) value = value.slice(0, -rest.length).trimEnd();
  while (value) {
    const last = value[value.length - 1]!;
    if (!rest.includes(last) || !(openers[last] ? unopened(value, last) : last === ';')) break;
    value = value.slice(0, -1).trimEnd();
  }

  // Drop trailing lines that repeat the code below, matching indentation exactly.
  const next = following.filter(line => line.trim()).map(line => line.trimEnd());
  const own = value.split('\n');
  for (let size = Math.min(own.length, next.length); size > 0; size--) {
    const tail = own.slice(-size);
    if (!tail.every((line, index) => line.trimEnd() === next[index])) continue;
    // A closing line the reply needs for its own brackets is kept.
    const closersOnly = tail.every(line => /^[\s)\]}>;,]*$/.test(line));
    if (!closersOnly || Object.keys(openers).some(closer => unopened(value, closer))) value = own.slice(0, -size).join('\n').trimEnd();
    break;
  }
  if (!value.trim()) return '';

  // After an opening line, the block has to start on a new line.
  const opens = /\{\s*$/.test(linePrefix) || (languageId === 'python' && /:\s*$/.test(linePrefix));
  const indent = linePrefix.match(/^[ \t]*/)![0];
  const ownLine = lines.length > 1 || (rest.startsWith('}') && value.endsWith(';'));
  if (block && opens && !value.startsWith('\n') && ownLine) {
    const unit = languageId === 'python' ? '    ' : indent.includes('\t') ? '\t' : '  ';
    value = `\n${/^[ \t]/.test(value) ? '' : indent + unit}${value}`;
  }
  // Keep a closing brace that was on the cursor line on its own line.
  if (ownLine && /\{\s*$/.test(linePrefix) && rest.startsWith('}')) value += `\n${indent}`;
  return value;
}
