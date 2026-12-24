import { useQuery } from '@tanstack/react-query';
import { createInterpolateElement } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { apiFetch } from '../api';
import { Pill, ResourceSection, Row, SourceDrawer, Table } from '../ui';
import { asList, CELL, errorText, MONO, MUTED, timeAgo } from '../helpers';
import type { HookBinding, HookFile } from '../types';

function bindingLabel(binding: HookBinding): string {
    if (binding.type === 'cron') {
        return binding.hook
            /* translators: 1: how often the cron runs, 2: the action it fires. */
            ? sprintf(__('cron: %1$s → %2$s', 'loopress'), binding.recurrence ?? '', binding.hook)
            /* translators: %s: how often the cron runs. */
            : sprintf(__('cron: %s', 'loopress'), binding.recurrence ?? '');
    }
    /* translators: 1: the binding type (action, filter...), 2: the hook name. */
    return sprintf(__('%1$s: %2$s', 'loopress'), binding.type, binding.hook ?? '?');
}

export function HooksPanel() {
    const query = useQuery<HookFile[]>({
        queryKey: ['hook-files'],
        queryFn: () => apiFetch<HookFile[]>('/hook-files'),
        staleTime: 30_000,
    });
    const files = asList(query.data);

    return (
        <ResourceSection
            title={__('Hooks', 'loopress')}
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={files.length === 0}
            errorText={errorText(query.error, __('Failed to load hooks.', 'loopress'))}
            empty={createInterpolateElement(__('No hook files pushed yet. Push some with <code>lps hook push</code>.', 'loopress'), { code: <code /> })}
        >
            <Table columns={[__('File', 'loopress'), __('Bound to', 'loopress')]}>
                {files.map((file) => (
                    <Row key={file.filename}>
                        <td style={CELL}>
                            <strong>{file.filename}.php</strong>
                            {file.error && <Pill tone="error">{__('Failed to load', 'loopress')}</Pill>}
                            {file.error && <div style={{ marginTop: 4, fontSize: 12, color: '#991b1b' }}>{file.error}</div>}
                            <div><SourceDrawer title={`${file.filename}.php`} content={file.content} /></div>
                        </td>
                        <td style={MONO}>
                            {asList(file.hooks).length > 0
                                ? asList(file.hooks).map((binding, index) => (
                                      // eslint-disable-next-line @eslint-react/no-array-index-key -- a file can bind the same hook twice, the label alone is not unique
                                      <div key={`${bindingLabel(binding)}:${index}`}>
                                          {bindingLabel(binding)}
                                          {binding.nextRun && (
                                              <span title={binding.nextRun} style={{ color: MUTED, fontFamily: 'inherit', marginInlineStart: 8 }}>
                                                  {/* translators: %s: when the cron runs next, e.g. "in 2 hours". */ sprintf(__('next run %s', 'loopress'), timeAgo(binding.nextRun, Date.now(), true))}
                                              </span>
                                          )}
                                      </div>
                                  ))
                                : <span style={{ color: MUTED, fontFamily: 'inherit' }}>{__('none detected', 'loopress')}</span>}
                        </td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}
