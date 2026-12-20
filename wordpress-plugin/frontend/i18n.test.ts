/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// Every file of the Light bundle with text of its own: what translate.wordpress.org can translate.
const LIGHT_FILES = [
    'LightApp.tsx',
    'AppShell.tsx',
    'PhpUpgradeBanner.tsx',
    'ui.tsx',
    'EnvironmentBadge.tsx',
    'mount.tsx',
    'overview/Overview.tsx',
    'overview/ConflictsBanner.tsx',
    'config/ConfigPanel.tsx',
];

// Props a user reads, given as a plain string instead of a __() call.
const TEXT_PROPS = new Set(['title', 'label', 'ariaLabel', 'aria-label', 'placeholder', 'alt', 'description', 'empty', 'errorText']);
// Names that stay the same in every language.
const UNTRANSLATED = new Set(['ACF', 'Loopress']);
// Text nodes that are a file extension, a path prefix or punctuation around a value, never a sentence.
const NOT_A_SENTENCE = new Set(['.php', 'loopress/']);

// The files only the Full bundle ships: the same check, with the text domain Full's zip rewrites too.
const FULL_FILES = [
    'App.tsx',
    'CodePanel.tsx',
    'api-routes/ApiNamespaceSettings.tsx',
    'api-routes/ApiRoutes.tsx',
    'apps/AppsDiagnosticsBanner.tsx',
    'apps/AppsPanel.tsx',
    'dependencies/AuditBanner.tsx',
    'dependencies/DependencyManagement.tsx',
    'dependencies/DiagnosticsBanner.tsx',
    'dependencies/InstalledPackages.tsx',
    'dependencies/PackageSearch.tsx',
    'hooks/HooksPanel.tsx',
    'overview/LoadErrorsBanner.tsx',
    'pushed/PushedSections.tsx',
    'settings/SentryConsentAlert.tsx',
    'settings/SentrySettings.tsx',
    'settings/SettingsPanel.tsx',
    'settings/SiteReportSettings.tsx',
    'settings/UsageStatsConsentAlert.tsx',
    'settings/UsageStatsSettings.tsx',
    'settings/consent.tsx',
    'update/UpdateCheck.tsx',
];

const dir = path.dirname(fileURLToPath(import.meta.url));

function untranslated(file: string): string[] {
    const source = ts.createSourceFile(file, fs.readFileSync(path.join(dir, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: string[] = [];
    const visit = (node: ts.Node) => {
        // Inside <code>: a command, a file name or a config key, the same in every language.
        const inCode = node.parent && ts.isJsxElement(node.parent) && node.parent.openingElement.tagName.getText(source) === 'code';
        const text = ts.isJsxText(node) ? node.text.trim() : '';
        if (text !== '' && !inCode && !NOT_A_SENTENCE.has(text) && /[a-z]/i.test(text)) {
            found.push(text);
        }
        if (ts.isJsxAttribute(node) && TEXT_PROPS.has(node.name.getText(source)) && node.initializer && ts.isStringLiteral(node.initializer)) {
            const text = node.initializer.text;
            if (text !== '' && !UNTRANSLATED.has(text)) found.push(`${node.name.getText(source)}="${text}"`);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

describe('Light and Full bundles i18n', () => {
    it.each([...LIGHT_FILES, ...FULL_FILES])('%s has no text outside __()', (file) => {
        expect(untranslated(file)).toEqual([]);
    });

    it('uses the placeholder text domain the build rewrites in every call', () => {
        for (const file of [...LIGHT_FILES, ...FULL_FILES]) {
            const code = fs.readFileSync(path.join(dir, file), 'utf8');
            for (const call of code.matchAll(/\b(?:__|_n|_x)\(\s*(['"])(?:\\.|(?!\1).)*\1[\s\S]*?\)/g)) {
                expect(call[0], `${file}: ${call[0]}`).toMatch(/,\s*'loopress',?\s*\)$/);
            }
        }
    });
});
