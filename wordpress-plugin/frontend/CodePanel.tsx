import { __ } from '@wordpress/i18n';
import { ApiRoutes } from './api-routes/ApiRoutes';
import { HooksPanel } from './hooks/HooksPanel';
import { AppsPanel } from './apps/AppsPanel';
import { BlockTemplatesSection, BlocksSection, PagesSection, PatternsSection, SnippetsSection } from './pushed/PushedSections';
import { MUTED } from './helpers';

<<<<<<< Updated upstream
// Everything pushed from the repo with `lps` that is not configuration, listed here read-only.
// One tab for all of them instead of near-identical tabs.
=======
// REST routes, hooks and apps share one lane: code pushed from the repo with `lps`, listed here
// read-only. One tab for the three instead of three near-identical tabs.
>>>>>>> Stashed changes
export function CodePanel() {
    return (
        <>
            <p style={{ color: MUTED, fontSize: 13, marginTop: 0 }}>
                {__('Code pushed from your repository with the Loopress CLI. Read-only here: change it in Git, then push.', 'loopress')}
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
