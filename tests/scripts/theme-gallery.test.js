import { describe, it, expect } from 'vitest';
import { renderGallery } from '../../tools/theme-gallery/build.js';
import { appThemeFixture, encodeAppText } from '../helpers/app-theme.js';
import { normalizeAppThemeImport } from '../../src/themes/appPackage.js';
import { hashBytes } from '../../src/themes/schema.js';

async function fixture(assets = false) {
	const { archive, manifest } = await appThemeFixture(
		{
			'entry.js': assets
				? "export function mount({root}){root.textContent=new URL('./licenses/notice.txt',import.meta.url).href}"
				: "import { text } from './label.js'; export function mount({root}){root.textContent=text}",
			'label.js': "export const text = 'Sample account';",
			'licenses/notice.txt': 'Some notice </script> and $&.',
			...(assets ? { 'style.css': '.icon{filter:url(#shadow)}' } : {}),
		},
		assets ? { styles: ['style.css'] } : {},
	);
	const pkg = await normalizeAppThemeImport({ bytes: archive });
	const entry = {
		id: manifest.id,
		kind: 'app',
		version: manifest.version,
		name: manifest.name,
		description: '',
		author: '',
		path: 'themes/storage-test/2fa-theme.zip',
		size: archive.length,
		sha256: await hashBytes(archive),
		packageId: pkg.packageId,
	};
	const files = new Map([
		[entry.path, archive],
		['themes/storage-test/LICENSE', encodeAppText('Fixture license')],
	]);
	return { entry, render: (emit) => renderGallery({ schemaVersion: 1, themes: [entry] }, (path) => files.get(path), emit) };
}

describe('standalone theme gallery', () => {
	it('bundles only catalog files and safely embeds the theme and credits in a sandboxed preview', async () => {
		const { render } = await fixture();
		const html = await render();
		expect(html).toContain('sandbox="allow-scripts"');
		expect(html).not.toContain('allow-same-origin');
		const raw = html.match(/<script type="application\/json" id="packages">([\s\S]+?)<\/script>/)[1];
		expect(raw).not.toContain('<');
		const { themes } = JSON.parse(raw);
		expect(themes).toHaveLength(1);
		expect(themes[0].js).toContain('Sample account');
		expect(themes[0].license).toContain('Some notice </script> and $&.');
		expect(themes[0].license).toContain('Fixture license');
		expect(themes[0].css).toBe('');
	});
	it('splits online assets and keeps the SDK file inventory, literal URL assets and CSS fragments', async () => {
		const { render } = await fixture(true);
		const assets = new Map();
		const html = await render((name, json) => assets.set(name, json));
		expect(assets.size).toBe(1);
		const [[filename, json]] = assets;
		expect(html).toContain(filename);
		expect(html).not.toContain('Some notice');
		const item = JSON.parse(json);
		expect(item.appearance).toMatchObject({
			kind: 'app',
			package: { id: 'storage-test', name: 'App storage test', version: '1.0.0' },
			revision: null,
		});
		const notice = item.appearance.files.find((f) => f.path === 'licenses/notice.txt');
		expect(notice.url).toMatch(/^data:text\/plain;base64,/);
		expect(item.js).toContain(notice.url);
		expect(item.css).toContain('#shadow');
	});
	it.each([
		['sha256', 'hash mismatch'],
		['packageId', 'metadata mismatch'],
	])('rejects an incorrect %s before producing HTML', async (key, error) => {
		const { render, entry } = await fixture();
		entry[key] = '0'.repeat(64);
		await expect(render()).rejects.toThrow(error);
	});
});
