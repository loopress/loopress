// Plain values and functions shared by every panel, see ui.tsx for the components.

import { ApiError } from './api';

export const MUTED = '#646970';

export const CELL: React.CSSProperties = { padding: 8, verticalAlign: 'top' };
export const MONO: React.CSSProperties = { ...CELL, fontFamily: 'monospace' };

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
    ['day', 86_400],
    ['hour', 3_600],
    ['minute', 60],
];

// "3 hours ago" / "in 20 minutes", the full date stays available as a tooltip at call sites.
export function timeAgo(iso: string, now = Date.now(), scheduled = false): string {
    const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
    if (Number.isNaN(seconds)) return iso;

    const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
    for (const [unit, size] of UNITS) {
        if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
    }
    return scheduled && seconds > 0 ? 'in less than a minute' : 'just now';
}

// The reason the site gives ("ACF is not active", "reload the page") says more than a generic
// failure. Without one, what failed, and the status when the site answered.
export function errorText(error: Error | null | undefined, fallback: string): string {
    if (!(error instanceof ApiError) || error.message === '') return fallback;
    return error.message === `HTTP ${error.status}` ? `${fallback} (${error.message})` : error.message;
}

// The badge of the menu and the admin bar counts the questions left to answer
// (assets/notifications.js): tells it to count again after an answer changed.
export function refreshBadge(): void {
    window.dispatchEvent(new Event('loopress:notifications-changed'));
}

// A list from the network, or an empty one when the answer has another shape: one malformed
// endpoint must not crash the whole panel.
export function asList<T>(data: T[] | undefined): T[] {
    return Array.isArray(data) ? data : [];
}

export type PhpToken = { text: string; kind: 'comment' | 'attribute' | 'string' | 'variable' | 'keyword' | 'tag' | 'number' | null };

// Order matters: a comment or a string swallows whatever looks like code inside it.
const PHP_TOKENS = new RegExp([
    String.raw`(?<comment>\/\/.*|#(?!\[).*|\/\*[\s\S]*?\*\/)`,
    String.raw`(?<attribute>#\[[^\]]*\])`,
    String.raw`(?<string>'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")`,
    String.raw`(?<variable>\$[A-Za-z_]\w*)`,
    String.raw`(?<tag><\?php|\?>)`,
    String.raw`(?<keyword>\b(?:abstract|array|as|bool|break|callable|case|catch|class|const|continue|declare|default|do|echo|else|elseif|enum|extends|false|final|float|fn|for|foreach|function|global|if|implements|instanceof|int|interface|iterable|match|mixed|namespace|never|new|null|object|parent|private|protected|public|readonly|return|self|static|string|switch|throw|trait|true|try|use|void|while|yield)\b)`,
    String.raw`(?<number>\b\d+(?:\.\d+)?\b)`,
].join('|'), 'g');

// Just enough PHP highlighting for the source drawer: a full grammar would be a dependency
// for files that are read, never edited, here.
export function highlightPhp(code: string): PhpToken[] {
    const tokens: PhpToken[] = [];
    let last = 0;
    for (const match of code.matchAll(PHP_TOKENS)) {
        if (match.index > last) tokens.push({ text: code.slice(last, match.index), kind: null });
        const kind = Object.entries(match.groups ?? {}).find(([, value]) => value !== undefined)?.[0] as PhpToken['kind'];
        tokens.push({ text: match[0], kind });
        last = match.index + match[0].length;
    }
    if (last < code.length) tokens.push({ text: code.slice(last), kind: null });
    return tokens;
}

// Same reasons as the docs (wordpress-plugin/index.mdx, "Status").
export const NOT_TRACKED = "Loopress can't fingerprint options and theme styles. Other resources can't be compared with their last push "
    + 'after a site URL change (a clone or a restored database) or a WordPress, Loopress, ACF or WPForms update. The next push takes a new baseline.';

// Every pushed resource has a rollback next to its push: `lps acf push` -> `lps acf rollback`.
export function rollbackCommand(command: string): string {
    return command.replace(/ push$/, ' rollback');
}
