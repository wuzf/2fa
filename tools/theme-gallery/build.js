import process from 'node:process';
import { isMainModule } from '../../scripts/is-main-module.js';
import { build } from 'esbuild';
import { LOCALES } from '../../src/ui/locales/index.js';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateThemeCatalog } from '../../src/themes/catalog.js';
import { normalizeAppThemeImport, normalizeAppAppearance } from '../../src/themes/appPackage.js';
import { Buffer } from 'node:buffer';
import { jsReferences, resolveAppReference } from '../../src/themes/appResources.js';
import { hashBytes } from '../../src/themes/schema.js';

const here = fileURLToPath(new URL('.', import.meta.url));
// Only resolve files from the validated package. Never run a theme in Node or import files from its source repository.
// Keep literal new URL(path, import.meta.url) references working inside an opaque srcdoc.
function inlineAssetUrls(file, urls) {
	const source = new TextDecoder().decode(file.bytes);
	const refs = jsReferences(source, file.path)
		.filter((r) => !r.module)
		.sort((a, b) => a.start - b.start);
	let cursor = 0,
		out = '';
	for (const ref of refs) {
		const target = urls.get(resolveAppReference(ref.value, file.path));
		if (!target) {
			throw new Error('Missing asset ' + ref.value);
		}
		out += source.slice(cursor, ref.start) + 'new URL(' + JSON.stringify(target) + ')';
		cursor = ref.end;
	}
	return out + source.slice(cursor);
}

async function bundle(pkg, urls) {
	const files = new Map(pkg.files.map((f) => [f.path, f]));
	const result = await build({
		stdin: {
			contents: [
				...pkg.manifest.styles.map((p) => 'import ' + JSON.stringify(p)),
				'export { mount } from ' + JSON.stringify(pkg.manifest.entry),
			].join(';'),
		},
		bundle: true,
		write: false,
		outdir: 'out',
		format: 'iife',
		globalName: 'demo',
		minify: true,
		plugins: [
			{
				name: 'package-files',
				setup(api) {
					api.onResolve({ filter: /^#/ }, (args) => (args.kind === 'url-token' ? { path: args.path, external: true } : undefined));
					api.onResolve({ filter: /.*/ }, (args) => ({
						namespace: 'pack',
						path: args.importer === '<stdin>' ? args.path : resolveAppReference(args.path, args.importer),
					}));
					api.onLoad({ filter: /.*/, namespace: 'pack' }, ({ path }) => {
						const f = files.get(path);
						if (!f) {
							throw new Error('Missing theme asset ' + path);
						}
						const loader = { 'text/javascript': 'js', 'text/css': 'css', 'application/json': 'json' }[f.mime] || 'dataurl';
						return { contents: loader === 'js' ? inlineAssetUrls(f, urls) : f.bytes, loader };
					});
				},
			},
		],
	});
	return Object.fromEntries(result.outputFiles.map((f) => [f.path.split('.').pop(), f.text]));
}
export async function renderGallery(input, read, emitAsset) {
	const entries = validateThemeCatalog(input);
	const themes = [];
	for (const entry of entries) {
		if (entry.kind !== 'app') {
			continue;
		}
		const bytes = await read(entry.path);
		if (bytes.length !== entry.size || (await hashBytes(bytes)) !== entry.sha256) {
			throw new Error('Catalog hash mismatch ' + entry.id);
		}
		const pkg = await normalizeAppThemeImport({ bytes });
		if (pkg.packageId !== entry.packageId || pkg.manifest.id !== entry.id || pkg.manifest.version !== entry.version) {
			throw new Error('Catalog metadata mismatch ' + entry.id);
		}
		const {
			appearance: { settings },
		} = await normalizeAppAppearance(pkg);
		const { id, version, name: fullName } = pkg.manifest;
		const urls = new Map(pkg.files.map((f) => [f.path, 'data:' + f.mime + ';base64,' + Buffer.from(f.bytes).toString('base64')]));
		const appearance = {
			kind: 'app',
			packageId: pkg.packageId,
			package: { id, name: fullName, version },
			revision: null,
			settings,
			baseUrl: 'https://theme.invalid/' + pkg.packageId + '/',
			files: pkg.files.map(({ path, mime, size, hash }) => ({ path, mime, size, hash, url: urls.get(path) })),
		};
		const notices = pkg.files.filter((f) => f.mime === 'text/plain').map((f) => f.path + '\n' + new TextDecoder().decode(f.bytes));
		const license = new TextDecoder().decode(await read('themes/' + entry.id + '/LICENSE'));
		const name = pkg.manifest.name
			.split(/[（·]/)[0]
			.replace(/ 风格$/, '')
			.trim();
		const item = {
			id: entry.id,
			name,
			source: entry.source,
			version: entry.version,
			appearance,
			license: [license, ...notices].join('\n\n'),
			css: '',
			...(await bundle(pkg, urls)),
		};
		if (emitAsset) {
			const json = JSON.stringify(item);
			const filename = (await hashBytes(new TextEncoder().encode(json))) + '.json';
			await emitAsset(filename, json);
			themes.push({ id, name, source: item.source, version, filename });
		} else {
			themes.push(item);
		}
	}
	if (!themes.length) {
		throw new Error('No app themes in this catalog');
	}
	const [shell, preview, license] = await Promise.all([
		readFile(join(here, 'index.html'), 'utf8'),
		build({ entryPoints: [join(here, 'preview.js')], bundle: true, format: 'iife', minify: true, write: false }),
		readFile(join(here, '../../LICENSE'), 'utf8'),
	]);
	const data = JSON.stringify({
		themes,
		labels: { en: LOCALES.en, 'zh-CN': LOCALES['zh-CN'] },
		preview: preview.outputFiles[0].text,
		license,
	}).replaceAll('<', '\\u003c');
	return shell.replace('<!--GALLERY_DATA-->', () => data);
}

if (isMainModule(import.meta.url)) {
	const catalog = resolve(process.argv[2] || join(here, '../../../2fa-theme-mytheme'));
	const site = process.argv.includes('--site');
	const output = resolve(here, site ? '../../dist/theme-site' : '../../dist/theme-gallery');
	await mkdir(output, { recursive: true });
	const html = await renderGallery(
		JSON.parse(await readFile(join(catalog, 'catalog.json'), 'utf8')),
		(path) => readFile(join(catalog, path)),
		site ? (file, content) => writeFile(join(output, file), content) : undefined,
	);

	await writeFile(join(output, 'index.html'), html);
	console.log('Built ' + join(output, 'index.html'));
}
