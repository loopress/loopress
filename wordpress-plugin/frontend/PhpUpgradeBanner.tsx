import { Notice } from '@wordpress/components';
import { __, sprintf } from '@wordpress/i18n';

// "8.2.29" below "8.3": compares major and minor only, a patch release never changes the minimum.
export function isBelow(running: string, required: string): boolean {
    const [major = 0, minor = 0] = running.split('.').map(Number);
    const [requiredMajor = 0, requiredMinor = 0] = required.split('.').map(Number);

    return major < requiredMajor || (major === requiredMajor && minor < requiredMinor);
}

// Announces the next minimum PHP to a site still below it, before the release that requires it
// stops reaching the site. Only on this page, never a site-wide notice.
export function PhpUpgradeBanner() {
    const phpVersion = window.loopressData?.phpVersion;
    const nextPhp = window.loopressData?.nextPhp;
    if (!phpVersion || !nextPhp || !isBelow(phpVersion, nextPhp.version)) return null;

    return (
        <div style={{ marginBottom: 20 }}>
            <Notice status="warning" isDismissible={false}>
                <strong>
                    {/* translators: 1: a PHP version, e.g. 8.3. 2: a month and year, e.g. January 2027. */ sprintf(__('Loopress will need PHP %1$s from its first release of %2$s', 'loopress'), nextPhp.version, nextPhp.from)}
                </strong>
                <p style={{ margin: '4px 0 0', fontSize: 13 }}>
                    {/* translators: 1: the PHP version the server runs, e.g. 8.2.29. 2: a date, e.g. December 31, 2026. 3: a PHP version, e.g. 8.3. */ sprintf(__('This site runs PHP %1$s, which gets no security fixes after %2$s. Ask your host to move the site to PHP %3$s or newer. Until then, Loopress keeps working on the version installed, it only stops receiving updates.', 'loopress'), phpVersion, nextPhp.securityEnd, nextPhp.version)}
                    {' '}
                    <a href="https://endoflife.date/php" target="_blank" rel="noopener noreferrer">
                        {__('PHP end-of-life dates ↗', 'loopress')}
                    </a>
                </p>
            </Notice>
        </div>
    );
}
