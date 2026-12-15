import { Button } from '@wordpress/components';
import { createInterpolateElement } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { AppShell } from './AppShell';
import { ConfigPanel } from './config/ConfigPanel';
import { MUTED } from './helpers';
import { ConflictsBanner } from './overview/ConflictsBanner';
import { Overview } from './overview/Overview';
import { TabErrorBoundary } from './ErrorBoundary';
import { useHashTab } from './useHashTab';

const TABS = [
    { name: 'overview', title: __('Overview', 'loopress') },
    { name: 'config', title: __('Config', 'loopress') },
];
const TAB_NAMES = TABS.map((tab) => tab.name);

export default function LightApp() {
    const { activeTab } = useHashTab(TAB_NAMES, 'overview');

    return (
        <AppShell edition="Light" tabs={TABS} activeTab={activeTab}>
            <p style={{ maxWidth: 600, fontSize: 13, marginTop: 0 }}>
                {createInterpolateElement(
                    __("Loopress Light syncs this site's ACF field groups, menus, WPForms forms, and the post types, taxonomies, post meta keys and roles declared in your project, all listed in the Config tab, and the <a>options</a> your project tracks, with the Loopress CLI, so all of it can live in Git: history, diffs, code review, rollbacks, and moves between environments.", 'loopress'),
                    { a: <a href="https://docs.loopress.dev/options/" target="_blank" rel="noreferrer" /> },
                )}
            </p>

            <div style={{ marginTop: 16 }}>
                <TabErrorBoundary key={activeTab}>
                    {activeTab === 'config' ? <ConfigPanel /> : <><ConflictsBanner /><Overview /></>}
                </TabErrorBoundary>
            </div>

            <p style={{ color: MUTED, fontSize: 13, marginTop: 32 }}>
<<<<<<< Updated upstream
                {__('Loopress Full adds hooks, REST routes, dynamic blocks, single-page apps, static pages, block templates and patterns, snippets and Composer packages, free, from loopress.dev instead of wordpress.org.', 'loopress')}{' '}
=======
                Loopress Full adds hooks, REST routes, single-page apps, static pages, block
                templates and patterns, snippets and Composer dependencies, free, from loopress.dev
                instead of wordpress.org.{' '}
>>>>>>> Stashed changes
                <Button variant="link" href="https://docs.loopress.dev/wordpress-plugin/" target="_blank" rel="noreferrer">
                    {__('Get Loopress Full', 'loopress')}
                </Button>
            </p>
        </AppShell>
    );
}
