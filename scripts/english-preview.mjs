// Load the same language selection as the English landing link in an isolated
// Node process. Only for synthetic copy audits. No page, storage or probes.
globalThis.window = { location: { search: '?lang=en' } };
