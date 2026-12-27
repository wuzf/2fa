import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { AGENT_EXTENSION_ID, AGENT_EXTENSION_MANIFEST_KEY } from '../../src/shared/agent-extension.js';
import { buildAgentExtensions, createAgentManifest } from '../../scripts/build-agent-extension.js';
import { packageExtensions } from '../../scripts/package-extensions.js';

function deriveExtensionIdFromKey(keyBase64) {
	const der = Buffer.from(keyBase64, 'base64');
	const hash = createHash('sha256').update(der).digest();
	let id = '';
	for (let i = 0; i < 16; i++) {
		const b = hash[i];
		id += String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 0x0f));
	}
	return id;
}

function unzipEntries(buffer) {
	const entries = new Map();
	let offset = 0;
	while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
		const method = buffer.readUInt16LE(offset + 8);
		const compressedSize = buffer.readUInt32LE(offset + 18);
		const nameLength = buffer.readUInt16LE(offset + 26);
		const extraLength = buffer.readUInt16LE(offset + 28);
		const nameStart = offset + 30;
		const name = buffer.subarray(nameStart, nameStart + nameLength).toString('utf8');
		const dataStart = nameStart + nameLength + extraLength;
		const raw = buffer.subarray(dataStart, dataStart + compressedSize);
		const content = method === 8 ? inflateRawSync(raw) : raw;
		entries.set(name, content);
		offset = dataStart + compressedSize;
	}
	return entries;
}

describe('Dual extension builds & store release ZIP zero-leakage gate', () => {
	it('derives the exact deterministic AGENT_EXTENSION_ID from the public RSA manifest key', () => {
		expect(deriveExtensionIdFromKey(AGENT_EXTENSION_MANIFEST_KEY)).toBe(AGENT_EXTENSION_ID);
		expect(AGENT_EXTENSION_ID).toMatch(/^[a-p]{32}$/);
	});

	it('builds local Agent Chrome/Edge packages with deterministic key, host_permissions, and zero forbidden surfaces', async () => {
		const outputs = await buildAgentExtensions();
		expect(outputs).toHaveLength(2);
		for (const browser of ['chrome', 'edge']) {
			const manifest = createAgentManifest(browser);
			expect(manifest.key).toBe(AGENT_EXTENSION_MANIFEST_KEY);
			expect(manifest.host_permissions).toEqual(['https://*/*', 'http://*/*']);
			expect(manifest.web_accessible_resources).toBeUndefined();
			expect(manifest.externally_connectable).toBeUndefined();

			const outdir = join('dist', 'extension-agent', browser);
			expect(existsSync(join(outdir, 'autoconfig-scrub.js'))).toBe(true);
			expect(existsSync(join(outdir, 'agent-bootstrap.json'))).toBe(false);
			const optionsHtml = readFileSync(join(outdir, 'options.html'), 'utf8');
			expect(optionsHtml).toContain('<script src="autoconfig-scrub.js"></script>');
			const optionsJs = readFileSync(join(outdir, 'options.js'), 'utf8');
			expect(optionsJs).toContain('autoconfig-panel');
		}
	}, 60_000);

	it('packages all 3 store release ZIPs with ZERO agent-only manifest fields, files, or code leakage', async () => {
		const packages = await packageExtensions();
		expect(packages).toHaveLength(3);
		for (const { browser, path } of packages) {
			const entries = unzipEntries(readFileSync(path));
			expect(entries.has('manifest.json'), browser).toBe(true);
			expect(entries.has('autoconfig-scrub.js'), browser).toBe(false);
			expect(entries.has('agent-bootstrap.json'), browser).toBe(false);

			const manifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
			expect(manifest.host_permissions, browser).toBeUndefined();
			expect(manifest.key, browser).toBeUndefined();
			expect(manifest.web_accessible_resources, browser).toBeUndefined();
			expect(manifest.externally_connectable, browser).toBeUndefined();

			for (const [name, content] of entries) {
				if (!/\.(js|html)$/.test(name)) {
					continue;
				}
				const text = content.toString('utf8');
				expect(text, `${browser}:${name}`).not.toContain('__AGENT_BUILD__');
				expect(text, `${browser}:${name}`).not.toContain('autoconfig');
				expect(text, `${browser}:${name}`).not.toContain('pairings/exchange');
				expect(text, `${browser}:${name}`).not.toContain('START_CONTROLLED_FLOW');
				expect(text, `${browser}:${name}`).not.toContain('CONTROLLED_FILL_ACCOUNT');
			}
		}
	}, 120_000);
});
