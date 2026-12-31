import { normalizeInstanceOrigin } from './origin.js';
import { localizedError } from './localized-error.js';

const DB_NAME = '2fa-agent-token-vault';
const DB_VERSION = 1;
const STORE_NAME = 'tokens';
export const AGENT_TOKEN_PREFIX = '2fa_at_';

function openVaultDatabase(database = globalThis.indexedDB) {
	if (!database) {
		throw localizedError('error_STORAGE_UNAVAILABLE', 'UNKNOWN_ERROR', { area: 'indexedDB' });
	}
	return new Promise((resolve, reject) => {
		const request = database.open(DB_NAME, DB_VERSION);
		request.onupgradeneeded = () => {
			const db = request.result;
			if (!db.objectStoreNames.contains(STORE_NAME)) {
				db.createObjectStore(STORE_NAME, { keyPath: 'instanceOrigin' });
			}
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error || new Error('Failed to open agent token vault'));
	});
}

function runVaultTransaction(mode, operation, database) {
	return openVaultDatabase(database).then(
		(db) =>
			new Promise((resolve, reject) => {
				let result;
				let settled = false;
				const tx = db.transaction([STORE_NAME], mode);
				const store = tx.objectStore(STORE_NAME);
				tx.oncomplete = () => {
					db.close();
					if (!settled) {
						settled = true;
						resolve(result);
					}
				};
				tx.onabort = tx.onerror = () => {
					db.close();
					if (!settled) {
						settled = true;
						reject(tx.error || new Error('Agent token vault transaction failed'));
					}
				};
				Promise.resolve(operation(store))
					.then((value) => {
						result = value;
					})
					.catch((error) => {
						if (!settled) {
							settled = true;
							reject(error);
						}
						try {
							tx.abort();
						} catch {
							// Transaction may already be aborting.
						}
					});
			}),
	);
}

function requestToPromise(request) {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
	});
}

export function validateAgentTokenFormat(token) {
	if (typeof token !== 'string') {
		return null;
	}
	const trimmed = token.trim();
	if (!trimmed.startsWith(AGENT_TOKEN_PREFIX) || trimmed.length < 16 || trimmed.length > 256 || /\s/.test(trimmed)) {
		return null;
	}
	return trimmed;
}

export async function saveAgentToken(instanceOrigin, token, database) {
	const origin = normalizeInstanceOrigin(instanceOrigin);
	const normalizedToken = validateAgentTokenFormat(token);
	if (!normalizedToken) {
		throw localizedError('error_TOKEN_INVALID', 'TOKEN_INVALID');
	}
	await runVaultTransaction(
		'readwrite',
		(store) => requestToPromise(store.put({ instanceOrigin: origin, token: normalizedToken, updatedAt: Date.now() })),
		database,
	);
	return { instanceOrigin: origin, configured: true };
}

export async function getAgentToken(instanceOrigin, database) {
	const origin = normalizeInstanceOrigin(instanceOrigin);
	const record = await runVaultTransaction('readonly', (store) => requestToPromise(store.get(origin)), database);
	if (!record || typeof record.token !== 'string') {
		return null;
	}
	return validateAgentTokenFormat(record.token);
}

export async function hasAgentToken(instanceOrigin, database) {
	return (await getAgentToken(instanceOrigin, database)) !== null;
}

export async function deleteAgentToken(instanceOrigin, database) {
	const origin = normalizeInstanceOrigin(instanceOrigin);
	await runVaultTransaction('readwrite', (store) => requestToPromise(store.delete(origin)), database);
	return { instanceOrigin: origin, configured: false };
}

export async function clearAllAgentTokens(database) {
	await runVaultTransaction('readwrite', (store) => requestToPromise(store.clear()), database);
}

export async function pruneOtherAgentTokens(keepOrigin, database) {
	const normalizedKeep = normalizeInstanceOrigin(keepOrigin);
	await runVaultTransaction(
		'readwrite',
		async (store) => {
			const keys = await requestToPromise(store.getAllKeys());
			for (const key of keys) {
				if (key !== normalizedKeep) {
					await requestToPromise(store.delete(key));
				}
			}
		},
		database,
	);
}
