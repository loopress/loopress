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

    useEffect(() => {
        const onHashChange = () => {
            const fromHash = currentHash();
            if (tabNames.includes(fromHash)) {
                setActiveTab(fromHash);
            }
        };
        window.addEventListener('hashchange', onHashChange);
        return () => window.removeEventListener('hashchange', onHashChange);
    }, [tabNames.join('|')]);

    return { activeTab };
}
