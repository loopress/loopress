import { __ } from '@wordpress/i18n';
import { ConsentAlert, CRASH_REPORT_CONTENTS } from './consent';

export function SentryConsentAlert() {
    return <ConsentAlert endpoint="sentry" question={__('Send crash reports to Loopress?', 'loopress')} contents={CRASH_REPORT_CONTENTS} />;
}
