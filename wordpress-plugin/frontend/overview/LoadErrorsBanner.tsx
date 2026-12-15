import { useQueries } from '@tanstack/react-query';
import { Notice } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import type { ApiFile } from '../types';

// Same endpoints and query keys as the Code tab, so both share one cache.
const SOURCES = [
<<<<<<< Updated upstream
    { key: 'api-files', kind: __('REST route', 'loopress') },
    { key: 'hook-files', kind: __('Hook', 'loopress') },
=======
    { key: 'api-files', kind: 'REST route' },
    { key: 'hook-files', kind: 'Hook' },
>>>>>>> Stashed changes
];

// A pushed file that failed to load at boot does nothing on the site until it is fixed.
export function LoadErrorsBanner() {
    const results = useQueries({
        queries: SOURCES.map(({ key }) => ({
            queryKey: [key],
            queryFn: () => apiFetch<ApiFile[]>(`/${key}`),
            staleTime: 30_000,
        })),
    });
    const failed = results.flatMap((result, i) =>
        (Array.isArray(result.data) ? result.data : []).filter((file) => file.error).map((file) => ({ ...file, kind: SOURCES[i].kind })),
    );

    if (failed.length === 0) return null;

    return (
        <div style={{ marginBottom: 20 }}>
            {failed.map((file) => (
                <Notice key={`${file.kind}-${file.filename}`} status="error" isDismissible={false}>
                    <strong>{/* translators: 1: the kind of file (REST route, Hook), 2: its file name without extension. */ sprintf(__('%1$s %2$s.php failed to load', 'loopress'), file.kind, file.filename)}</strong>
                    <p style={{ margin: '4px 0 0', fontSize: 13 }}>{file.error}</p>
                    <p style={{ margin: '4px 0 0', fontSize: 12, color: '#666' }}>
                        {__('Fix it in your repository and push again. Details in the Code tab.', 'loopress')}
                    </p>
                </Notice>
            ))}
        </div>
    );
}
