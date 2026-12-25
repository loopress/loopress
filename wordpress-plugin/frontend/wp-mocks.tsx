// Replaces @wordpress/components with thin wrappers so tests run with a single
// React copy. @wordpress/element ships its own react, which causes "Invalid hook
// call" errors when the component tree mixes it with the top-level react.
import { vi } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('@wordpress/components', () => ({
    Button: ({ children, onClick, disabled, variant, isDestructive, isBusy, size, type, style, icon, label, ...rest }: any) => (
        <button onClick={onClick} disabled={disabled} type={type ?? 'button'} style={style} aria-label={label} data-variant={variant} {...rest}>
            {children}
        </button>
    ),
    Card: ({ children, style }: any) => <div style={style}>{children}</div>,
    CardBody: ({ children }: any) => <div>{children}</div>,
    CardHeader: ({ children }: any) => <div>{children}</div>,
    Notice: ({ children, status, onRemove, isDismissible }: any) => (
        <div role="alert" data-status={status}>
            {children}
            {isDismissible && onRemove && (
                <button type="button" onClick={onRemove} aria-label="Dismiss">×</button>
            )}
        </div>
    ),
    Dropdown: ({ renderToggle, renderContent }: any) => {
        const [isOpen, setIsOpen] = React.useState(false);
        return (
            <>
                {renderToggle({ isOpen, onToggle: () => setIsOpen(!isOpen) })}
                {isOpen && renderContent({ onClose: () => setIsOpen(false) })}
            </>
        );
    },
    Modal: ({ title, children, onRequestClose }: any) => (
        <dialog open aria-label={title}>
            {children}
            <button type="button" onClick={onRequestClose}>Close</button>
        </dialog>
    ),
    Spinner: () => <span aria-label="loading" />,
    ToggleControl: ({ checked, onChange, label, disabled, help }: any) => (
        <label>
            <input
                type="checkbox"
                checked={checked}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.checked)}
                disabled={disabled}
            />
            {label}
            {help && <span>{help}</span>}
        </label>
    ),
    TextControl: ({ label, value, onChange, disabled, help }: any) => (
        <label>
            {label}
            <input
                type="text"
                value={value}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
                disabled={disabled}
            />
            {help && <span>{help}</span>}
        </label>
    ),
    CheckboxControl: ({ checked, onChange, label, disabled }: any) => (
        <label>
            <input
                type="checkbox"
                checked={checked}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.checked)}
                disabled={disabled}
            />
            {label}
        </label>
    ),
    SelectControl: ({ label, value, options, onChange, disabled, help }: any) => (
        <div>
            <label htmlFor="select-control">{label}</label>
            <select id="select-control" aria-label={label} value={value} disabled={disabled} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value)}>
                {options?.map((opt: any) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
            </select>
            {help && <p>{help}</p>}
        </div>
    ),
    ComboboxControl: ({ label, value, options, onChange, onFilterValueChange, placeholder }: any) => (
        <div>
            <label htmlFor="combo-input">{label}</label>
            <input
                id="combo-input"
                aria-label={label}
                placeholder={placeholder}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => onFilterValueChange?.(e.target.value)}
                value={value ?? ''}
            />
            {options?.map((opt: any) => (
                <button type="button" key={opt.value} onClick={() => onChange(opt.value)}>
                    {opt.label}
                </button>
            ))}
        </div>
    ),
    TabPanel: ({ tabs, children, initialTabName, onSelect }: any) => {
        const [activeName, setActiveName] = React.useState(initialTabName ?? tabs[0]?.name);
        const activeTab = tabs.find((tab: any) => tab.name === activeName) ?? tabs[0];
        const selectTab = (name: string) => {
            setActiveName(name);
            onSelect?.(name);
        };
        return (
            <div>
                <div role="tablist">
                    {tabs.map((tab: any) => (
                        <button
                            type="button"
                            key={tab.name}
                            role="tab"
                            aria-selected={tab.name === activeName}
                            onClick={() => selectTab(tab.name)}
                        >
                            {tab.title}
                        </button>
                    ))}
                </div>
                <div role="tabpanel">{activeTab && children(activeTab)}</div>
            </div>
        );
    },
}));

// Identity translations, as on a site in English: the real sprintf, since it only formats.
vi.mock('@wordpress/i18n', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@wordpress/i18n')>();
    return {
        ...actual,
        __: (text: string) => text,
        _x: (text: string) => text,
        _n: (single: string, plural: string, count: number) => (count === 1 ? single : plural),
    };
});

vi.mock('@wordpress/element', async (importOriginal) => ({
    ...React,
    // Builds its elements with the given ones' own React (cloneElement), so the real one fits.
    createInterpolateElement: (await importOriginal<typeof import('@wordpress/element')>()).createInterpolateElement,
    createElement: React.createElement,
    Fragment: React.Fragment,
    render: (element: React.ReactElement, container: Element) => {
        createRoot(container).render(element);
    },
}));

// Real @wordpress/admin-ui bundles its own separate copies of @wordpress/element and
// @wordpress/components (confirmed via `pnpm why react`, not deduped by pnpm), unlike every
// other @wordpress/* import in this file, which mocks the single top-level copy. Combined
// with this suite's vi.resetModules() + dynamic import per test (see App.test.tsx), that
// extra unmocked module graph produces flaky duplicate renders across otherwise-independent
// tests. Stubbed here so tests exercise Loopress's own code, not admin-ui's internals;
// AppShell.tsx itself is untouched and still renders the real Page component in production.
vi.mock('@wordpress/admin-ui', () => ({
    Page: ({ title, visual, badges, actions, children, className, navigation }: any) => (
        <div className={`wrap ${className ?? ''}`}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                {visual}
                <h1>{title}</h1>
                {badges}
                {actions}
                {navigation && (
                    <nav aria-label={navigation.ariaLabel}>
                        <ul>
                            {navigation.items.map((item: any) => (
                                <li key={item.href}>
                                    <a href={item.href} aria-current={item.href === navigation.currentHref ? 'page' : undefined}>{item.label}</a>
                                </li>
                            ))}
                        </ul>
                    </nav>
                )}
            </div>
            {children}
        </div>
    ),
}));
