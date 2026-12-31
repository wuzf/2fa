/**
 * Self-contained site-to-account matching engine shared by Worker, Web UI, and Extension.
 * Credential destinations are deliberately separate from logo/search grouping.
 * Every hostname is explicit: a service's tenant subdomains are not login hosts.
 *
 * Designed as a zero-closure factory so it can also be serialized into browser scripts
 * via serializeBrowserFunction().
 */
export function createSiteMatcher() {
	const SITES = [
		{ names: ['GitHub'], hosts: ['github.com', 'www.github.com'] },
		{ names: ['GitLab'], hosts: ['gitlab.com', 'www.gitlab.com'] },
		{ names: ['Bitbucket'], hosts: ['bitbucket.org', 'www.bitbucket.org'] },
		{ names: ['NodeSeek', 'Node Seek'], hosts: ['nodeseek.com', 'www.nodeseek.com'] },
		{ names: ['EU.org', 'EU org', 'EU-org', 'EUORG'], hosts: ['eu.org', 'www.eu.org', 'nic.eu.org'] },
		{ names: ['Linux DO', 'Linux.do'], hosts: ['linux.do', 'www.linux.do'] },
		{ names: ['Cloudflare'], hosts: ['cloudflare.com', 'www.cloudflare.com', 'dash.cloudflare.com'] },
		{ names: ['Vultr', 'vultr.com'], hosts: ['console.vultr.com'] },
		{ names: ['Microsoft', 'Outlook', 'Hotmail', 'Live'], hosts: ['login.live.com', 'account.live.com', 'account.microsoft.com'] },
		{ names: ['Discord'], hosts: ['discord.com', 'www.discord.com'] },
		{ names: ['Facebook'], hosts: ['facebook.com', 'www.facebook.com', 'm.facebook.com'] },
		{ names: ['Instagram'], hosts: ['instagram.com', 'www.instagram.com'] },
		{ names: ['npm', 'npmjs'], hosts: ['npmjs.com', 'www.npmjs.com'] },
		{ names: ['PyPI'], hosts: ['pypi.org', 'www.pypi.org'] },
		{ names: ['V2EX'], hosts: ['v2ex.com', 'www.v2ex.com'] },
		{ names: ['Dropbox'], hosts: ['dropbox.com', 'www.dropbox.com'] },
		{ names: ['Reddit'], hosts: ['reddit.com', 'www.reddit.com'] },
		{ names: ['Twitch'], hosts: ['twitch.tv', 'www.twitch.tv'] },
		{ names: ['Epic Games'], hosts: ['www.epicgames.com'] },
		{ names: ['PayPal'], hosts: ['www.paypal.com'] },
		{ names: ['Coinbase'], hosts: ['coinbase.com', 'www.coinbase.com', 'login.coinbase.com'] },
		{ names: ['Binance', 'Binance.com'], hosts: ['binance.com', 'www.binance.com', 'accounts.binance.com'] },
		{ names: ['Kraken'], hosts: ['kraken.com', 'www.kraken.com'] },
		{ names: ['Amazon'], hosts: ['amazon.com', 'www.amazon.com'] },
		{ names: ['AWS', 'Amazon Web Services'], hosts: ['signin.aws.amazon.com'] },
		{ names: ['Yahoo'], hosts: ['login.yahoo.com'] },
		{ names: ['Proton', 'Proton Mail', 'ProtonMail'], hosts: ['account.proton.me'] },
		{ names: ['Mozilla', 'Firefox', 'Mozilla account', 'Firefox Accounts'], hosts: ['accounts.firefox.com'] },
		{ names: ['Bitwarden'], hosts: ['vault.bitwarden.com', 'vault.bitwarden.eu'] },
		{ names: ['Atlassian'], hosts: ['id.atlassian.com'] },
		{ names: ['Stripe'], hosts: ['dashboard.stripe.com'] },
		{ names: ['DigitalOcean', 'Digital Ocean'], hosts: ['cloud.digitalocean.com'] },
		{ names: ['Heroku'], hosts: ['id.heroku.com'] },
		{ names: ['Docker', 'Docker Hub'], hosts: ['login.docker.com'] },
		{ names: ['Vercel'], hosts: ['vercel.com'] },
		{ names: ['Hugging Face', 'HuggingFace'], hosts: ['huggingface.co'] },
		{ names: ['OpenAI'], hosts: ['auth.openai.com'] },
		{ names: ['Namecheap'], hosts: ['namecheap.com', 'www.namecheap.com'] },
		{ names: ['Hetzner'], hosts: ['accounts.hetzner.com'] },
	];

	function isPrivateIPv4Host(host) {
		if (typeof host !== 'string' || !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(host)) {
			return false;
		}
		const octets = host.split('.').map(Number);
		if (octets.some((octet) => octet > 255)) {
			return false;
		}
		return octets[0] === 10 || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) || (octets[0] === 192 && octets[1] === 168);
	}

	function normalizeName(name) {
		return String(name || '')
			.normalize('NFKC')
			.trim()
			.toLowerCase()
			.replace(/\s+/g, ' ');
	}

	const sitesByHost = new Map();
	const allKnownServiceNames = new Set();
	for (const site of SITES) {
		const names = new Set([...site.names, ...site.hosts].map(normalizeName));
		for (const n of names) {
			allKnownServiceNames.add(n);
		}
		for (const host of site.hosts) {
			sitesByHost.set(host, names);
		}
	}

	function isKnownSiteServiceName(name) {
		if (typeof name !== 'string' || !name.trim()) {
			return false;
		}
		return allKnownServiceNames.has(normalizeName(name));
	}

	function isIpLiteralHost(hostname) {
		if (typeof hostname !== 'string' || !hostname) {
			return false;
		}
		const trimmed = hostname.trim();
		if (trimmed.includes(':') || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
			return true;
		}
		return /^\d+(?:\.\d+){1,3}$/.test(trimmed) || /^0x[0-9a-f]+$/i.test(trimmed);
	}

	function namesForOrigin(targetOrigin) {
		try {
			const url = new URL(targetOrigin);
			if (url.protocol !== 'https:' || url.port || url.username || url.password) {
				return null;
			}
			return sitesByHost.get(url.hostname) || null;
		} catch {
			return null;
		}
	}

	function privateTarget(targetOrigin) {
		if (typeof targetOrigin !== 'string') {
			return null;
		}
		// Check the spelling before URL parsing can turn shortened, octal or hex hosts
		// into an apparently canonical IPv4 destination.
		const match = /^(https?):\/\/(\d{1,3}(?:\.\d{1,3}){3})(?::([1-9]\d{0,4}))?\/?$/i.exec(targetOrigin);
		if (!match || !isPrivateIPv4Host(match[2])) {
			return null;
		}
		try {
			return new URL(targetOrigin);
		} catch {
			return null;
		}
	}

	function privateAccountAddress(name) {
		if (typeof name !== 'string' || /\p{Cc}/u.test(name)) {
			return null;
		}
		const match = /^(?:(https?):\/\/)?(\d{1,3}(?:\.\d{1,3}){3})(?::([1-9]\d{0,4}))?(?: +(.+))?$/i.exec(name.trim());
		if (!match || !isPrivateIPv4Host(match[2]) || (match[3] && Number(match[3]) > 65535)) {
			return null;
		}
		// A descriptive label must not identify a second address or URL. Such names
		// remain manual instead of guessing which destination owns the credential.
		if (match[4] && /(?:\d{1,3}\.){3}\d{1,3}|https?:\/\//i.test(match[4])) {
			return null;
		}
		return { protocol: match[1]?.toLowerCase(), host: match[2], port: match[3] || '' };
	}

	function matchesPrivateAddress(address, target) {
		if (!address || address.host !== target.hostname || (address.protocol && `${address.protocol}:` !== target.protocol)) {
			return false;
		}
		if (!address.port) {
			return !target.port;
		}
		const targetPort = target.port || (target.protocol === 'https:' ? '443' : '80');
		return address.port === targetPort;
	}

	function matchesSiteAccountName(name, targetOrigin) {
		const target = privateTarget(targetOrigin);
		if (target) {
			return matchesPrivateAddress(privateAccountAddress(name), target);
		}
		return namesForOrigin(targetOrigin)?.has(normalizeName(name)) || false;
	}

	// Similar labels may hide a second account. They can prevent automatic choice,
	// but can never authorize a credential destination on their own.
	function mayMatchSiteAccountName(name, targetOrigin) {
		const target = privateTarget(targetOrigin);
		if (target) {
			const address = privateAccountAddress(name);
			if (address) {
				return matchesPrivateAddress(address, target);
			}
			// Malformed labels cannot recommend a destination, but a complete textual
			// mention may conceal a second account and must block inferred uniqueness.
			const host = target.hostname.replace(/\./g, '\\.');
			return new RegExp(`(?:^|[^0-9])${host}(?![0-9])`).test(String(name || ''));
		}
		const names = namesForOrigin(targetOrigin);
		if (!names) {
			return false;
		}
		const compact = (value) => normalizeName(value).replace(/[^\p{L}\p{N}]/gu, '');
		const candidate = compact(name);
		return [...names].some((known) => candidate.includes(compact(known)));
	}

	function matchingSiteAccounts(flow) {
		return flow.accounts.filter((account) => account.type === 'TOTP' && matchesSiteAccountName(account.name, flow.targetOrigin));
	}

	function parseOriginOrDomain(input) {
		if (typeof input !== 'string') {
			return null;
		}
		const trimmed = input.trim();
		if (!trimmed) {
			return null;
		}
		const hadExplicitScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
		const candidate = hadExplicitScheme ? trimmed : `https://${trimmed}`;
		try {
			const url = new URL(candidate);
			if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
				return null;
			}
			return {
				origin: url.origin,
				protocol: url.protocol,
				hadExplicitScheme,
				hostname: url.hostname.toLowerCase(),
				port: url.port,
			};
		} catch {
			return null;
		}
	}

	function getKnownNamesForHost(hostname) {
		if (typeof hostname !== 'string' || !hostname) {
			return null;
		}
		const normalized = hostname.trim().toLowerCase();
		const exact = sitesByHost.get(normalized);
		if (exact) {
			return [...exact];
		}
		if (normalized.startsWith('www.')) {
			const bare = sitesByHost.get(normalized.slice(4));
			if (bare) {
				return [...bare];
			}
		}
		return null;
	}

	return {
		isPrivateIPv4Host,
		isIpLiteralHost,
		isKnownSiteServiceName,
		matchesSiteAccountName,
		mayMatchSiteAccountName,
		matchingSiteAccounts,
		parseOriginOrDomain,
		getKnownNamesForHost,
	};
}

export const {
	isPrivateIPv4Host,
	isIpLiteralHost,
	isKnownSiteServiceName,
	matchesSiteAccountName,
	mayMatchSiteAccountName,
	matchingSiteAccounts,
	parseOriginOrDomain,
	getKnownNamesForHost,
} = /* @__PURE__ */ createSiteMatcher();
