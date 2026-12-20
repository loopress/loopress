import { __ } from '@wordpress/i18n';
import { ConsentAlert, USAGE_STATS_CONTENTS } from './consent';

export function UsageStatsConsentAlert() {
    return <ConsentAlert endpoint="usage-stats" question={__('Send anonymous usage statistics to Loopress?', 'loopress')} contents={USAGE_STATS_CONTENTS} />;
}
