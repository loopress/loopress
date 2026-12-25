import { useEffect, useState } from 'react';

function currentHash(): string {
    return window.location.hash.replace(/^#/, '');
}

/**
 * Hash in, hash out: the active tab is the URL hash when it names a known tab, else the
 * fallback. The page header's navigation links are plain `#tab` anchors, so selecting a tab
 * (and browser back/forward) changes the hash and this hook follows it, with no remount.
 */
export function useHashTab(tabNames: string[], fallback: string) {
    const [activeTab, setActiveTab] = useState(() => {
        const fromHash = currentHash();
        return tabNames.includes(fromHash) ? fromHash : fallback;
    });

    // A stable string key: callers pass an array literal or constant, a new reference each render must not resubscribe.
    const tabKey = tabNames.join('|');

    useEffect(() => {
        const names = tabKey.split('|');
        const onHashChange = () => {
            const fromHash = currentHash();
            // No hash: Back to the page as the menu opens it, which shows the fallback tab.
            if (fromHash === '' || names.includes(fromHash)) {
                setActiveTab(fromHash || fallback);
            }
        };
        window.addEventListener('hashchange', onHashChange);
        return () => window.removeEventListener('hashchange', onHashChange);
    }, [tabKey, fallback]);

    return { activeTab };
}
