import { describe, expect, it } from 'vitest';

import { getUICode } from '../../src/ui/scripts/ui.js';

function createClamp({ controlsRect = null, width = 390, height = 844 } = {}) {
	const document = {
		addEventListener: () => {},
		documentElement: { clientHeight: height, clientWidth: width },
		querySelector: (selector) => (selector === '.search-action-row' && controlsRect ? { getBoundingClientRect: () => controlsRect } : null),
	};
	const window = { addEventListener: () => {}, innerHeight: height, innerWidth: width };

	// eslint-disable-next-line no-new-func
	return new Function(
		'document',
		'window',
		`${getUICode()}
      return clampFABPosition;
    `,
	)(document, window);
}

describe('floating action button positioning', () => {
	it('keeps a position near the search controls instead of jumping to the bottom', () => {
		const clamp = createClamp({
			controlsRect: { bottom: 122, left: 30, right: 375, top: 16 },
		});

		expect(clamp(342, 39, 40, 40)).toEqual({ x: 342, y: 130 });
	});

	it('keeps a non-overlapping saved position unchanged', () => {
		const clamp = createClamp({
			controlsRect: { bottom: 122, left: 30, right: 375, top: 16 },
		});

		expect(clamp(342, 300, 40, 40)).toEqual({ x: 342, y: 300 });
	});

	it('allows dragging past the controls when there is room above them', () => {
		const clamp = createClamp({
			controlsRect: { bottom: 200, left: 30, right: 375, top: 150 },
		});

		expect(clamp(200, 130, 40, 40)).toEqual({ x: 200, y: 102 });
	});

	it('uses space beside the controls when it is the nearest available position', () => {
		const clamp = createClamp({
			width: 1200,
			controlsRect: { bottom: 100, left: 200, right: 1000, top: 20 },
		});

		expect(clamp(170, 40, 48, 48)).toEqual({ x: 144, y: 40 });
	});

	it('keeps the stored position stable when it is restored or constrained again', () => {
		const clamp = createClamp({
			controlsRect: { bottom: 122, left: 30, right: 375, top: 16 },
		});
		const position = clamp(342, 39, 40, 40);

		expect(clamp(position.x, position.y, 40, 40)).toEqual(position);
	});

	it('keeps the button within the viewport after a resize', () => {
		const clamp = createClamp({ width: 320, height: 600 });

		expect(clamp(1000, 900, 40, 40)).toEqual({ x: 272, y: 552 });
		expect(clamp(-20, -30, 40, 40)).toEqual({ x: 8, y: 8 });
	});

	it('clears the safe-mode banner when present above the search controls', () => {
		const rects = {
			'#appearanceSafeBanner': { bottom: 92, height: 92, left: 0, right: 390, top: 0, width: 390 },
			'.search-action-row': { bottom: 152, height: 44, left: 16, right: 374, top: 108, width: 358 },
		};
		const document = {
			addEventListener: () => {},
			documentElement: { clientHeight: 844, clientWidth: 390 },
			querySelector: (selector) => (rects[selector] ? { getBoundingClientRect: () => rects[selector] } : null),
		};
		const window = { addEventListener: () => {}, innerHeight: 844, innerWidth: 390 };
		// eslint-disable-next-line no-new-func
		const clamp = new Function('document', 'window', `${getUICode()}\nreturn clampFABPosition;`)(document, window);

		const pos = clamp(8, 8, 40, 40);
		expect(pos.y).toBeGreaterThanOrEqual(160);
	});

	it('auto-heals legacy corrupted (8, 8) position without v:2 and preserves intentional v:2 drags', () => {
		const store = new Map([['2fa-fab-position', JSON.stringify({ x: 8, y: 8 })]]);
		const localStorage = {
			getItem: (k) => (store.has(k) ? store.get(k) : null),
			setItem: (k, v) => store.set(k, String(v)),
			removeItem: (k) => store.delete(k),
		};
		const document = {
			addEventListener: () => {},
			documentElement: { clientHeight: 844, clientWidth: 390 },
			querySelector: () => null,
		};
		const window = { addEventListener: () => {}, innerHeight: 844, innerWidth: 390 };
		// eslint-disable-next-line no-new-func
		const api = new Function('document', 'window', 'localStorage', `${getUICode()}\nreturn { loadFABPosition, saveFABPosition };`)(
			document,
			window,
			localStorage,
		);

		expect(api.loadFABPosition()).toBeNull();
		expect(store.has('2fa-fab-position')).toBe(false);

		api.saveFABPosition(24, 300);
		expect(api.loadFABPosition()).toEqual({ x: 24, y: 300, v: 2 });
	});

	it('does not corrupt saved position to (8, 8) when resize fires while FAB is hidden or viewport collapses', () => {
		const store = new Map([['2fa-fab-position', JSON.stringify({ x: 320, y: 700, v: 2 })]]);
		const localStorage = {
			getItem: (k) => (store.has(k) ? store.get(k) : null),
			setItem: (k, v) => store.set(k, String(v)),
			removeItem: (k) => store.delete(k),
		};
		const listeners = {};
		const fabStyle = {};
		const fab = {
			isConnected: true,
			offsetWidth: 40,
			offsetHeight: 40,
			style: fabStyle,
			classList: { add() {}, remove() {} },
			closest: () => null,
			contains: () => false,
			getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
		};
		const btn = { addEventListener() {}, removeEventListener() {} };
		let fabDisplay = 'block';
		const window = {
			innerWidth: 390,
			innerHeight: 844,
			getComputedStyle: () => ({ display: fabDisplay }),
			addEventListener: (name, fn) => {
				listeners[name] = fn;
			},
			removeEventListener: () => {},
		};
		const document = {
			addEventListener: () => {},
			removeEventListener: () => {},
			getElementById: (id) => (id === 'mainActionBtn' ? btn : null),
			querySelector: (selector) => (selector === '.action-menu-float' ? fab : null),
			documentElement: { clientHeight: 844, clientWidth: 390, hasAttribute: () => false },
		};
		// eslint-disable-next-line no-new-func
		const init = new Function('document', 'window', 'localStorage', `${getUICode()}\nreturn initFABDrag;`)(document, window, localStorage);
		init();
		expect(fabStyle.left).toBe('320px');
		expect(fabStyle.top).toBe('700px');

		// Hidden FAB during app-theme startup / display:none
		fabDisplay = 'none';
		listeners.resize();
		expect(JSON.parse(store.get('2fa-fab-position'))).toEqual({ x: 320, y: 700, v: 2 });

		// Collapsed 0x0 viewport during backgrounding / PWA resume
		fabDisplay = 'block';
		window.innerWidth = 0;
		window.innerHeight = 0;
		document.documentElement.clientWidth = 0;
		document.documentElement.clientHeight = 0;
		listeners.resize();
		expect(JSON.parse(store.get('2fa-fab-position'))).toEqual({ x: 320, y: 700, v: 2 });
		expect(fabStyle.left).toBe('320px');
		expect(fabStyle.top).toBe('700px');
	});
});
