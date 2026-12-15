import { __ } from '@wordpress/i18n';

// wp_get_environment_type() values. Production is red on purpose: it is the one environment
// where a change made from wp-admin is a change made live.
const PRODUCTION = { background: '#cc1818', label: __('Production', 'loopress') };
const ENV_STYLES: Record<string, { background: string; label: string }> = {
    production: PRODUCTION,
    staging: { background: '#b45309', label: __('Staging', 'loopress') },
    development: { background: '#166534', label: __('Development', 'loopress') },
    local: { background: '#166534', label: __('Local', 'loopress') },
};

export function EnvironmentBadge({ environment }: Readonly<{ environment: string }>) {
    const { background, label } = ENV_STYLES[environment] ?? PRODUCTION;

    return (
        <span
            title={__('WordPress environment type (WP_ENVIRONMENT_TYPE)', 'loopress')}
            style={{
                background, color: '#fff', padding: '2px 10px', borderRadius: 12,
                fontWeight: 600, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5,
            }}
        >
            {label}
        </span>
    );
}
