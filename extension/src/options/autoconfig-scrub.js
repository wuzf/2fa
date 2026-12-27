// Loaded first in <head> of Agent-build options.html (MV3 script-src 'self' compliant).
// Synchronously captures and scrubs #autoconfig=<payload> from URL and history before any other script runs.
(() => {
	const PREFIX = '#autoconfig=';
	try {
		const hash = String(window.location.hash || '');
		if (hash.startsWith(PREFIX) && hash.length > PREFIX.length) {
			window.__TWOFA_AUTOCONFIG_RAW__ = hash.slice(PREFIX.length);
			window.history.replaceState(null, '', window.location.pathname + window.location.search);
		}
	} catch {
		// Ignore storage/history restrictions.
	}
})();
