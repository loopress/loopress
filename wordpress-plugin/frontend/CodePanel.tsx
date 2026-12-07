import { ApiRoutes } from './api-routes/ApiRoutes';
import { HooksPanel } from './hooks/HooksPanel';
import { AppsPanel } from './apps/AppsPanel';
import { BlockTemplatesSection, BlocksSection, PagesSection, PatternsSection, SnippetsSection } from './pushed/PushedSections';
import { MUTED } from './helpers';

// Everything pushed from the repo with `lps` that is not configuration, listed here read-only.
// One tab for all of them instead of near-identical tabs.
export function CodePanel() {
    return (
        <>
            <p style={{ color: MUTED, fontSize: 13, marginTop: 0 }}>
                Code pushed from your repository with the Loopress CLI. Read-only here: change it in Git, then push.
            </p>
            <ApiRoutes />
            <HooksPanel />
            <AppsPanel />
            <PagesSection />
            <PatternsSection />
            <BlockTemplatesSection />
            <BlocksSection />
            <SnippetsSection />
        </>
    );
}
