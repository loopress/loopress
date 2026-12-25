import { Page } from '@wordpress/admin-ui';
import { __, sprintf } from '@wordpress/i18n';
import LogoBlack from '@loopress/assets/loopress-logo-black.svg';
import { EnvironmentBadge } from './EnvironmentBadge';
import { PhpUpgradeBanner } from './PhpUpgradeBanner';
import { Pill } from './ui';

// The Page header is sticky at top: 0, which in wp-admin slides it under the fixed admin bar.
// Its class is a hashed CSS-module name, so it is reached structurally: the header is the first
// child of the Page root, which carries .lp-page (HEADER_SELECTOR, checked by AppShell.test.tsx
// so a dependency bump that changes the markup fails CI). Below 600px the admin bar scrolls away
// with the page, so the header goes back to the very top.
//
// This is also the one shared sheet for the responsive rules of both editions (Full and Light):
// no page-level horizontal scroll down to 360px. Wide tables scroll inside .lp-table-scroll,
// header and action bars wrap, and the tab strip scrolls under 600px.
// Table cells only break a word that is wider than the whole table (code and pre may break
// anywhere): a narrow column must not split "Posts" into "Post s", the table scrolls instead.
// The navigation's right edge (left in a right-to-left language) shows a shadow while links are hidden past it: the shadow is fixed
// to the strip (scroll), and a cover in the strip's color sits at the end of its content (local),
// so it hides the shadow once the last link is in view.
export const HEADER_SELECTOR = '.lp-page > :first-child';
const H = HEADER_SELECTOR;
const ADMIN_CSS = `
#loopress-admin-root ${H}{inset-block-start:var(--wp-admin--admin-bar--height,32px)}
@media (max-width:600px){#loopress-admin-root ${H}{inset-block-start:0}}
#loopress-admin-root{max-width:100%;overflow-x:clip}
#loopress-admin-root ${H}{max-width:100%}
#loopress-admin-root :is([class$="__header-content"],[class*="__header-content "],[class$="__header-lockup"],[class*="__header-lockup "]){flex-wrap:wrap;row-gap:8px}
#loopress-admin-root ${H} *{min-width:0}
#loopress-admin-root nav[aria-label] a{padding:6px 8px}
#loopress-admin-root nav[aria-label] a[aria-current]{font-weight:400;-webkit-text-stroke:.5px currentColor}
#loopress-admin-root .lp-table-scroll{max-width:100%;overflow-x:auto}
#loopress-admin-root .lp-section-head{flex-direction:column;align-items:stretch}
#loopress-admin-root .lp-section-row{display:flex;flex-wrap:wrap;gap:8px;justify-content:space-between;align-items:flex-start}
#loopress-admin-root .lp-section-row>*{min-width:0}
#loopress-admin-root .lp-section-row>:last-child{margin-inline-start:auto}
#loopress-admin-root .lp-section-row .components-toggle-control .components-h-stack{flex-direction:row-reverse}
#loopress-admin-root .components-card__body{overflow-wrap:break-word}
#loopress-admin-root .components-card__body :is(pre,code){overflow-wrap:anywhere}
#loopress-admin-root .lp-table-scroll :is(td,td *){overflow-wrap:break-word}
#loopress-admin-root .components-card__body pre{max-width:100%;overflow-x:auto}
@media (max-width:600px){
#loopress-admin-root ${H} nav ul{overflow-x:auto;max-width:100%;flex-wrap:nowrap;background:linear-gradient(to right,transparent,var(--wpds-color-background-surface-neutral,#fcfcfc) calc(100% - 16px)) right/32px 100% no-repeat local,linear-gradient(to left,rgba(0,0,0,.12),transparent) right/16px 100% no-repeat scroll}
[dir=rtl] #loopress-admin-root ${H} nav ul{background:linear-gradient(to left,transparent,var(--wpds-color-background-surface-neutral,#fcfcfc) calc(100% - 16px)) left/32px 100% no-repeat local,linear-gradient(to right,rgba(0,0,0,.12),transparent) left/16px 100% no-repeat scroll}
#loopress-admin-root ${H} nav li{flex:0 0 auto}
}
`;

const pluginVersion = window.loopressData?.sourceCheckout
    ? __('dev', 'loopress')
    /* translators: %s: the plugin version number, e.g. 2026.23.0. */
    : sprintf(__('v%s', 'loopress'), window.loopressData?.pluginVersion ?? '');
const environment = window.loopressData?.environment;

export function AppShell({ edition, actions, tabs, activeTab, children }: Readonly<{
    edition: 'Full' | 'Light';
    actions?: React.ReactNode;
    tabs: ReadonlyArray<{ name: string; title: string }>;
    activeTab: string;
    children: React.ReactNode;
}>) {
    return (
        <Page
            title="Loopress"
            visual={<img src={LogoBlack} alt="" height={30} />}
            badges={
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Pill>{edition} {pluginVersion}</Pill>
                    {environment && <EnvironmentBadge environment={environment} />}
                </span>
            }
            actions={actions}
            className="lp-page"
            navigation={{
                items: tabs.map((tab) => ({ label: tab.title, href: `#${tab.name}` })),
                currentHref: `#${activeTab}`,
                ariaLabel: __('Loopress sections', 'loopress'),
            }}
            showSidebarToggle={false}
            hasPadding
        >
            <style>{ADMIN_CSS}</style>
            <div style={{ minHeight: 'calc(100vh - 200px)' }}>
                <PhpUpgradeBanner />
                {children}
            </div>
        </Page>
    );
}
