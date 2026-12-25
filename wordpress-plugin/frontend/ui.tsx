import { useId, useState } from 'react';
import { Button, Card, CardBody, CardHeader, Dropdown, Modal, Notice, Spinner } from '@wordpress/components';
import { __ } from '@wordpress/i18n';
import { highlightPhp, MUTED, type PhpToken } from './helpers';

// Shared building blocks for every panel, kept outside frontend/dependencies/ so the Light
// bundle can import them without pulling in any Composer UI. Plain values and functions live
// in helpers.ts (fast refresh wants component-only modules).

const PULSE = '@keyframes lp-pulse{0%,100%{opacity:1}50%{opacity:.4}}';

const PILL_TONES = {
    neutral: { color: '#1e1e1e', background: '#f0f0f1' },
    warning: { color: '#92400e', background: '#fef3c7' },
    error: { color: '#991b1b', background: '#fee2e2' },
    danger: { color: '#fff', background: '#b91c1c' },
};

export function Pill({ tone = 'neutral', title, children }: Readonly<{
    tone?: keyof typeof PILL_TONES;
    title?: string;
    children: React.ReactNode;
}>) {
    return (
        <span
            title={title}
            style={{
                ...PILL_TONES[tone],
                marginInlineStart: 8, fontSize: 11, fontWeight: 600, fontFamily: 'inherit',
                borderRadius: 12, padding: '2px 8px', whiteSpace: 'nowrap',
            }}
        >
            {children}
        </span>
    );
}

export function Skeleton({ rows = 3 }: Readonly<{ rows?: number }>) {
    return (
        <>
            <style>{PULSE}</style>
            {Array.from({ length: rows }, (_, i) => (
                <div
                    key={i}
                    data-testid="skeleton"
                    style={{
                        height: 12, width: 'min(220px, 100%)', background: '#e0e0e0', borderRadius: 4, margin: '8px 0',
                        animation: `lp-pulse 1.5s ease-in-out ${i * 0.15}s infinite`,
                    }}
                />
            ))}
        </>
    );
}

// The white card every block of every tab sits in, so all tabs share one look.
export function Section({ title, description, busy = false, actions, children }: Readonly<{
    title: string;
    description?: React.ReactNode;
    busy?: boolean;
    // Small controls on the right of the header, e.g. a settings gear.
    actions?: React.ReactNode;
    children: React.ReactNode;
}>) {
    return (
        <Card style={{ marginBottom: 24 }}>
            <CardHeader className="lp-section-head">
                <div className="lp-section-row">
                    <h2 style={{ fontSize: 14, margin: 0 }}>{title}</h2>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        {busy && <Spinner />}
                        {actions}
                    </div>
                </div>
                {description && <p style={{ color: MUTED, fontSize: 13, margin: '4px 0 0' }}>{description}</p>}
            </CardHeader>
            <CardBody>{children}</CardBody>
        </Card>
    );
}

// A section's own setting, in a popover: the same component the Settings tab shows.
export function SettingsGear({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
    return (
        <Dropdown
            popoverProps={{ placement: 'bottom-end' }}
            renderToggle={({ isOpen, onToggle }) => (
                <Button icon="admin-generic" label={label} size="small" onClick={onToggle} aria-expanded={isOpen} />
            )}
            renderContent={() => <div style={{ padding: 16, width: 'min(360px, calc(100vw - 80px))', maxWidth: '100%' }}>{children}</div>}
        />
    );
}

// A failed load, with a way to try again when the caller gives one.
export function ErrorNotice({ message, onRetry }: Readonly<{ message: string; onRetry?: () => void }>) {
    return (
        <Notice status="error" isDismissible={false}>
            {message}
            {onRetry && (
                <>
                    {' '}
                    <Button variant="link" onClick={onRetry}>{__('Try again', 'loopress')}</Button>
                </>
            )}
        </Notice>
    );
}

// Header, loading, error and empty states shared by every list panel: only the table differs.
export function ResourceSection({ title, description, actions, alert, query, isEmpty, empty, errorText, onRetry, children }: Readonly<{
    title: string;
    description?: React.ReactNode;
    actions?: React.ReactNode;
    // Shown inside the card even when the list is empty, e.g. a server issue about this resource.
    alert?: React.ReactNode;
    query: { isPending: boolean; isFetching: boolean; isError: boolean };
    isEmpty: boolean;
    empty: React.ReactNode;
    errorText: string;
    // Fetches the list again from the error notice, instead of reloading the whole page.
    onRetry?: () => void;
    children: React.ReactNode;
}>) {
    const { isPending, isFetching, isError } = query;

    return (
        <Section title={title} description={description} busy={isFetching && !isPending} actions={actions}>
            {alert}
            {isError && <ErrorNotice message={errorText} onRetry={onRetry} />}
            {isPending && <Skeleton />}
            {!isPending && !isError && isEmpty && <p style={{ color: MUTED, fontSize: 13, margin: 0 }}>{empty}</p>}
            {!isEmpty && children}
        </Section>
    );
}

export function Table({ columns, children }: Readonly<{ columns: string[]; children: React.ReactNode }>) {
    return (
        <div className="lp-table-scroll">
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
                <tr style={{ borderBottom: '1px solid #dcdcde', color: MUTED }}>
                    {columns.map((column) => (
                        // On the cell: a `start` inherited from the row leaves the browser's own centered headers.
                        <th key={column} style={{ textAlign: 'start', padding: '6px 8px', whiteSpace: 'nowrap', fontSize: 12, fontWeight: 600 }}>{column}</th>
                    ))}
                </tr>
            </thead>
            <tbody>{children}</tbody>
        </table>
        </div>
    );
}

export function Row({ children }: Readonly<{ children: React.ReactNode }>) {
    return <tr style={{ borderBottom: '1px solid #f0f0f1' }}>{children}</tr>;
}

const DESCRIBED_MAX = 80;
const ANNOUNCE = { idle: '', copied: __('Copied', 'loopress'), failed: __('Copy failed', 'loopress') };
const VISUALLY_HIDDEN: React.CSSProperties = {
    position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, overflow: 'hidden',
    clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0,
};

export function CopyButton({ text, label = __('Copy', 'loopress') }: Readonly<{ text: string; label?: string }>) {
    const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
    const targetId = useId();
    // The target is read after the name only when it is short: a whole file is not.
    const described = text.length <= DESCRIBED_MAX;
    const show = (next: 'copied' | 'failed') => {
        setStatus(next);
        setTimeout(() => setStatus('idle'), 2000);
    };

    return (
        <>
        {described && <span id={targetId} style={VISUALLY_HIDDEN}>{text}</span>}
        <Button
            variant="tertiary"
            size="small"
            aria-describedby={described ? targetId : undefined}
            style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif', fontWeight: 400 }}
            onClick={() => {
                // navigator.clipboard only exists in a secure context: a wp-admin served over
                // plain HTTP has none, say so instead of doing nothing.
                if (!navigator.clipboard) {
                    show('failed');
                    return;
                }
                navigator.clipboard.writeText(text).then(() => show('copied'), () => show('failed'));
            }}
        >
            {label}
        </Button>
        <span role="status" aria-live="polite" style={{ marginInlineStart: 6, fontSize: 12 }}>{ANNOUNCE[status]}</span>
        </>
    );
}


// WordPress's own Modal (focus trap, Escape, close button) pinned to the right edge instead of
// centered: the file stays readable next to the list it was opened from.
const DRAWER = `
.components-modal__frame.lp-drawer{position:relative;margin:0 0 0 auto;width:min(760px,100vw);max-width:100vw;height:100%;max-height:100%;border-radius:0;animation:lp-slide .2s ease-out}
.lp-drawer .components-modal__content{display:flex;flex-direction:column}
.lp-drawer .components-modal__content>div:has(>pre){flex:1;display:flex;flex-direction:column}
@keyframes lp-slide{from{transform:translateX(100%)}to{transform:none}}
@media (prefers-reduced-motion:reduce){.components-modal__frame.lp-drawer{animation:none}}
`;

// VS Code's Dark+ colors, on the same #1e1e1e background.
const TOKEN_COLORS: Record<NonNullable<PhpToken['kind']>, string> = {
    comment: '#6a9955',
    attribute: '#dcdcaa',
    string: '#ce9178',
    variable: '#9cdcfe',
    tag: '#569cd6',
    keyword: '#569cd6',
    number: '#b5cea8',
};

export function SourceDrawer({ title, content }: Readonly<{ title: string; content: string }>) {
    const [open, setOpen] = useState(false);

    return (
        <>
            <Button variant="link" onClick={() => setOpen(true)} style={{ fontSize: 12, marginTop: 4 }}>
                {__('View source', 'loopress')}
            </Button>
            {open && (
                <Modal title={title} className="lp-drawer" onRequestClose={() => setOpen(false)}>
                    <style>{DRAWER}</style>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
                        <CopyButton label={__('Copy source', 'loopress')} text={content} />
                    </div>
                    <pre dir="ltr" style={{
                        flex: 1, background: '#1e1e1e', color: '#d4d4d4', padding: '10px 14px', borderRadius: 4,
                        overflow: 'auto', fontSize: 12, margin: 0,
                    }}>
                        {highlightPhp(content).map((token, i) => (
                            // eslint-disable-next-line @eslint-react/no-array-index-key -- a static token list, never reordered
                            <span key={i} style={token.kind ? { color: TOKEN_COLORS[token.kind] } : undefined}>{token.text}</span>
                        ))}
                    </pre>
                </Modal>
            )}
        </>
    );
}
