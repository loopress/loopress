import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Notice } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import { refreshBadge } from '../helpers';

// What each data-sharing feature sends, written once so the question and the Settings toggle list
// the same thing (rule 8: what is sent is listed where the admin decides). Keep each line in step
// with the code that builds the payload, named next to it.

// src/Sentry/SentryModule.php, scrub().
export const CRASH_REPORT_CONTENTS = __(
    "Errors from Loopress's own code are sent to Loopress so we can fix bugs faster. Each report contains only: the error message and its stack trace (function names, line numbers and file paths relative to the WordPress folder, never source lines or argument values), the Loopress version, whether WP_DEBUG is on, and the request method and path (without the host, query string or fragment). Never request bodies, headers, cookies, user or visitor data, the server name, or errors from your theme or other plugins.",
    'loopress',
);

// src/Update/UsageStats.php.
export const USAGE_STATS_CONTENTS = __(
    'At most twice a day, Loopress sends: a random site identifier, the Loopress, WordPress and PHP versions, the site language, its timezone and its environment type (production, staging...). Never your site URL, email, content or plugin list.',
    'loopress',
);

// src/SiteReport/ReportPayload.php, ReportHours.php and Logs/TrafficSums.php.
export const SITE_REPORT_CONTENTS = __(
    'Twice a day, this site sends the Loopress console: its URL, the WordPress, PHP and Loopress versions, a pending WordPress update, the active theme and every plugin with their versions, active state and pending updates, the Site Health counts (good, recommended, critical), and for each resource the CLI pushed, the date of its last push and whether it changed since. With profiling on, it also sends every hour its errors and performance data, with the dates of the latest pushes: the error type, file, line, code that was running, how many times and when first and last seen; per registered REST route or ajax action, and for pages and cron as a whole, the request method, how many requests, their durations, SQL query counts, slow and failed ones; the time and queries of your routes, hooks and blocks on those slow and failed requests; and the slow threshold. Never a URL or path someone requested, SQL, an outgoing host, an error message, a log line, your content or user data.',
    'loopress',
);

// The two answers of every consent question, same weight on purpose: the question exists to ask, not to nudge.
export function ConsentButtons({ disabled, onAnswer }: Readonly<{ disabled: boolean; onAnswer: (yes: boolean) => void }>) {
    return (
        <div style={{ display: 'flex', gap: 8 }}>
            <Button variant="secondary" disabled={disabled} onClick={() => onAnswer(true)}>
                {__('Turn on', 'loopress')}
            </Button>
            <Button variant="secondary" disabled={disabled} onClick={() => onAnswer(false)}>
                {__('No thanks', 'loopress')}
            </Button>
        </div>
    );
}

// The question shown at the top of the page until the admin picks an answer (first run, or right
// after a reset), whichever tab is open. One component for every consent, so they look alike.
export function ConsentAlert({ endpoint, question, contents }: Readonly<{ endpoint: string; question: string; contents: string }>) {
    const queryClient = useQueryClient();
    const queryKey = [`${endpoint}-consent`];

    const { data } = useQuery<{ enabled: boolean | null }>({
        queryKey,
        queryFn: () => apiFetch(`/${endpoint}/consent`),
    });

    const { mutate: setEnabled, isPending, error } = useMutation({
        mutationFn: (enabled: boolean) => apiFetch<{ enabled: boolean | null }>(`/${endpoint}/consent`, {
            method: 'PUT',
            body: JSON.stringify({ enabled }),
        }),
        onSuccess: (consent) => queryClient.setQueryData(queryKey, consent),
        onError: () => queryClient.invalidateQueries({ queryKey }),
        onSettled: refreshBadge,
    });

    if (data?.enabled !== null) return null;

    return (
        <div style={{ marginBottom: 20 }}>
            <Notice status="info" isDismissible={false}>
                <p style={{ marginTop: 0 }}>
                    <strong>{question}</strong> {contents}
                </p>
                {error && <p role="alert" style={{ color: '#cc1818' }}>{/* translators: %s: the error message. */ sprintf(__('Could not confirm that your answer was saved: %s', 'loopress'), error.message)}</p>}
                <ConsentButtons disabled={isPending} onAnswer={setEnabled} />
            </Notice>
        </div>
    );
}
