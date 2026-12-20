---
"@loopress/wordpress-plugin": minor
---

Admin UI polish: the "Loopress only" switch sits at the right of the section title with the description below at full width, the tab menu keeps its size when a tab is selected and has some padding, and security advisories are grouped in one block by package.
 A badge in the admin bar and the sidebar menu counts what needs a look (a PHP version below the next minimum, a resource changed outside the CLI, pushed files that failed to load, skipped declarations, Composer and apps diagnostics, security advisories and abandoned packages, and the consent questions), coloured by the most serious kind, with the detail by kind in the admin bar dropdown. The security audit is cached for 15 minutes. Errors and drifts in the dropdown show the CLI command that fixes them from the repo (`lps hook push`, `lps route push`, `lps composer push`, `lps diff`), one click copies it.
