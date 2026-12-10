import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../api';
import { Pill, ResourceSection, Row, SourceDrawer, Table } from '../ui';
import { asList, CELL, MONO, MUTED, timeAgo } from '../helpers';
import type { HookBinding, HookFile } from '../types';

function bindingLabel(binding: HookBinding): string {
    if (binding.type === 'cron') {
        return binding.hook ? `cron: ${binding.recurrence} → ${binding.hook}` : `cron: ${binding.recurrence}`;
    }
    return `${binding.type}: ${binding.hook ?? '?'}`;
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
            title="Hooks"
            query={query}
            onRetry={() => void query.refetch()}
            isEmpty={files.length === 0}
            errorText="Failed to load hooks."
            empty={<>No hook files pushed yet. Push some with <code>lps hook push</code>.</>}
        >
            <Table columns={['File', 'Bound to']}>
                {files.map((file) => (
                    <Row key={file.filename}>
                        <td style={CELL}>
                            <strong>{file.filename}.php</strong>
                            {file.error && <Pill tone="error">Failed to load</Pill>}
                            {file.error && <div style={{ marginTop: 4, fontSize: 12, color: '#991b1b' }}>{file.error}</div>}
                            <div><SourceDrawer title={`${file.filename}.php`} content={file.content} /></div>
                        </td>
                        <td style={MONO}>
                            {asList(file.hooks).length > 0
                                ? asList(file.hooks).map((binding, i) => (
                                      <div key={i}>
                                          {bindingLabel(binding)}
                                          {binding.nextRun && (
                                              <span title={binding.nextRun} style={{ color: MUTED, fontFamily: 'inherit', marginLeft: 8 }}>
                                                  next run {timeAgo(binding.nextRun, Date.now(), true)}
                                              </span>
                                          )}
                                      </div>
                                  ))
                                : <span style={{ color: MUTED, fontFamily: 'inherit' }}>none detected</span>}
                        </td>
                    </Row>
                ))}
            </Table>
        </ResourceSection>
    );
}
