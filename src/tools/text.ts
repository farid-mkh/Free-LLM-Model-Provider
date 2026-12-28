// Pure helpers for the assistant commands.
const sensitive = /(^|\/)(\.env[^/]*|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*\.(pem|key|p12|pfx|keystore)|(credentials|secrets?)(\.[^/]*)?)$/i;
const lockFile = /(^|\/)(yarn\.lock|package-lock\.json|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|go\.sum|composer\.lock|Gemfile\.lock)$/;

export interface DiffInput { text: string; skipped: string[] }

/** Splits a git diff into files and drops lock files and files that commonly hold secrets. */
export function filterDiff(diff: string): { sections: { path: string; text: string }[]; skipped: string[] } {
  const sections: { path: string; text: string }[] = [], skipped: string[] = [];
  // Conflicted files start with "diff --cc" or "diff --combined" and name a single path.
  for (const text of diff.split(/^(?=diff --(?:git|cc|combined) )/m)) {
    const match = text.match(/^diff --(git|cc|combined) ([^\n]*)/);
    if (!match) continue;
    const header = match[2]!.replace(/"/g, '');
    const paths = match[1] === 'git' ? header.split(/ (?=b\/)/).map(path => path.replace(/^[ab]\//, '')) : [header];
    const path = paths[paths.length - 1]!;
    if (paths.some(item => sensitive.test(item) || lockFile.test(item))) skipped.push(path);
    else sections.push({ path, text });
  }
  return { sections, skipped };
}

/** Cuts text until it fits. Returns an empty string if nothing useful fits. */
export function trimToFit(text: string, fits: (value: string) => boolean): string {
  let value = text;
  while (value && !fits(value)) value = value.slice(0, Math.floor(value.length * 0.9));
  return value;
}

/** Keeps whole files while they fit, then lists what was left out. */
export function fitDiff(diff: string, fits: (value: string) => boolean): DiffInput {
  const { sections, skipped } = filterDiff(diff);
  let text = '';
  const omitted: string[] = [];
  for (const section of sections) {
    if (fits(text + section.text)) text += section.text;
    else omitted.push(section.path);
  }
  // One file larger than the whole budget is sent partially.
  if (!text && sections.length) {
    text = trimToFit(sections[0]!.text, fits);
    if (text) omitted[0] = `${omitted[0]} (partly sent)`;
  }
  return { text, skipped: [...skipped, ...omitted] };
}

/** Returns the code of a reply that has exactly one complete fenced block. A cut-off reply returns undefined. */
export function fencedCode(reply: string): string | undefined {
  const lines = reply.replace(/\r\n/g, '\n').split('\n');
  const fences = lines.flatMap((line, index) => /^\s*```/.test(line) ? [index] : []);
  if (fences.length !== 2 || !/^\s*```\s*$/.test(lines[fences[1]!]!)) return undefined;
  return lines.slice(fences[0]! + 1, fences[1]).join('\n');
}

export function commitMessage(reply: string): string {
  const text = (fencedCode(reply) ?? reply).trim();
  // Remove quotes only when they wrap the whole message, so names in backticks survive.
  const quote = text[0]!;
  const wrapped = text.length > 1 && `"'\``.includes(quote) && text.endsWith(quote) && !text.slice(1, -1).includes(quote);
  return wrapped ? text.slice(1, -1).trim() : text;
}
