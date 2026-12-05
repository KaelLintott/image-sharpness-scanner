// Sharpness metric: estimates how much real detail an image carries compared to its pixel size.
// See README "How it works" for the reasoning behind every step.
import sharp from 'sharp';

export const DEFAULTS = {
	tile: 128, // FFT tile size (power of two); images smaller than a tile are skipped
	fitLo: 0.05, // band (as a fraction of Nyquist) used to learn the image's own spectral trend
	fitHi: 0.2,
	minSlope: -12, // clamp for that trend, in dB per decade
	maxSlope: 0,
	minDetailDb: 0, // below this level in the trend band the image is treated as flat (nothing to measure)
	maxTiles: 400, // cap on analysed tiles per image (evenly spread), keeps huge images fast
	minSize: 64, // images smaller than this on either side are skipped (icons)
	minContrast: 60, // grey levels an edge must climb to be measured
	minEdges: 50, // fewer measured edges than this and the edge estimate is not used
	edgeRef: 1.4, // 10-90% width in px of a crisp edge in a properly made image (calibrated, see README)
};

// in-place iterative radix-2 FFT
function fft(re, im, n) {
	for (let i = 1, j = 0; i < n; i++) {
		let bit = n >> 1;
		for (; j & bit; bit >>= 1) j ^= bit;
		j ^= bit;
		if (i < j) {
			let t = re[i]; re[i] = re[j]; re[j] = t;
			t = im[i]; im[i] = im[j]; im[j] = t;
		}
	}
	for (let len = 2; len <= n; len <<= 1) {
		const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
		for (let i = 0; i < n; i += len) {
			let cr = 1, ci = 0;
			for (let k = 0; k < half; k++) {
				const a = i + k, b = a + half;
				const vr = re[b] * cr - im[b] * ci, vi = re[b] * ci + im[b] * cr;
				re[b] = re[a] - vr; im[b] = im[a] - vi;
				re[a] += vr; im[a] += vi;
				const t = cr * wr - ci * wi;
				ci = cr * wi + ci * wr;
				cr = t;
			}
		}
	}
}

/** Decode any format sharp reads into an 8-bit luminance plane. Transparent areas sit on mid grey. */
export async function loadLuma(file) {
	const { data, info } = await sharp(file, { failOn: 'none', animated: false })
		.flatten({ background: '#808080' })
		.greyscale()
		.raw()
		.toBuffer({ resolveWithObject: true });
	const { width, height, channels } = info;
	if (channels === 1) return { luma: data, width, height };
	const luma = new Uint8Array(width * height);
	for (let i = 0; i < luma.length; i++) luma[i] = data[i * channels];
	return { luma, width, height };
}

/**
 * Radially averaged power spectrum over overlapping Hann-windowed tiles.
 * Returns bins.length = N/4 bins from 0 to Nyquist, each the mean power x r^2 in dB
 * (multiplying by r^2 makes a typical photograph roughly flat).
 */
export function radialSpectrum(luma, width, height, N = DEFAULTS.tile, maxTiles = DEFAULTS.maxTiles) {
	const BINS = N / 4;
	const P = new Float64Array(BINS), cnt = new Float64Array(BINS);
	const han = new Float64Array(N);
	for (let i = 0; i < N; i++) han[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
	const re = new Float64Array(N * N), im = new Float64Array(N * N);
	const rr = new Float64Array(N), ri = new Float64Array(N);
	// bin index of every FFT cell, computed once
	const binOf = new Int16Array(N * N).fill(-1);
	for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
		const fx = x < N / 2 ? x : x - N, fy = y < N / 2 ? y : y - N;
		const r = Math.hypot(fx, fy) / (N / 2);
		if (r > 0 && r < 1) binOf[y * N + x] = Math.floor(r * BINS);
	}
	const xs = [], ys = [];
	for (let t = 0; t + N <= width; t += N / 2) xs.push(t);
	for (let t = 0; t + N <= height; t += N / 2) ys.push(t);
	let tiles = [];
	for (const ty of ys) for (const tx of xs) tiles.push([tx, ty]);
	if (tiles.length > maxTiles) {
		const step = tiles.length / maxTiles;
		tiles = Array.from({ length: maxTiles }, (_, i) => tiles[Math.floor(i * step)]);
	}
	for (const [tx, ty] of tiles) {
		let mean = 0;
		for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) mean += luma[(ty + y) * width + tx + x];
		mean /= N * N;
		for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
			re[y * N + x] = (luma[(ty + y) * width + tx + x] - mean) * han[x] * han[y];
			im[y * N + x] = 0;
		}
		for (let y = 0; y < N; y++) {
			for (let x = 0; x < N; x++) { rr[x] = re[y * N + x]; ri[x] = im[y * N + x]; }
			fft(rr, ri, N);
			for (let x = 0; x < N; x++) { re[y * N + x] = rr[x]; im[y * N + x] = ri[x]; }
		}
		for (let x = 0; x < N; x++) {
			for (let y = 0; y < N; y++) { rr[y] = re[y * N + x]; ri[y] = im[y * N + x]; }
			fft(rr, ri, N);
			for (let y = 0; y < N; y++) { re[y * N + x] = rr[y]; im[y * N + x] = ri[y]; }
		}
		for (let i = 0; i < N * N; i++) {
			const b = binOf[i];
			if (b < 0) continue;
			P[b] += re[i] * re[i] + im[i] * im[i];
			cnt[b]++;
		}
	}
	// normalise so a level is independent of tile size: Hann window energy and N^2 FFT gain
	const norm = (N * N) * (N * N) * 0.1406; // sum(han^2)^2 ~ (0.375 N)^2^2
	const bins = [];
	for (let b = 0; b < BINS; b++) {
		const r = (b + 0.5) / BINS;
		bins.push({ r, db: 10 * Math.log10((P[b] / Math.max(1, cnt[b]) / norm) * r * r * 1e6 + 1e-12) });
	}
	return { bins, tiles: tiles.length };
}

/**
 * From the spectrum: learn the image's own trend in a low band, extrapolate it to Nyquist, and measure how
 * much of the expected fine detail is really there. effectiveBandwidth is a fraction of Nyquist (1 = full);
 * factor = 1 / effectiveBandwidth is how many pixels one pixel of real detail is spread over.
 */
export function estimate(spec, o = DEFAULTS) {
	const { bins } = spec;
	const fit = bins.filter((b) => b.r >= o.fitLo && b.r <= o.fitHi);
	const n = fit.length;
	let sx = 0, sy = 0, sxx = 0, sxy = 0;
	for (const b of fit) { const x = Math.log10(b.r); sx += x; sy += b.db; sxx += x * x; sxy += x * b.db; }
	const rawSlope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
	const slope = Math.max(o.minSlope, Math.min(o.maxSlope, rawSlope));
	const mx = sx / n, my = sy / n;
	const expected = (r) => my + slope * (Math.log10(r) - mx);
	// retained share of expected power, capped at 1, integrated over [0, Nyquist]
	let bw = 0;
	const step = 1 / bins.length;
	const curve = [];
	for (const b of bins) {
		const deficit = expected(b.r) - b.db;
		const kept = b.r <= o.fitHi ? 1 : Math.min(1, 10 ** (-deficit / 10));
		bw += kept * step;
		curve.push({ r: +b.r.toFixed(3), deficitDb: +deficit.toFixed(1) });
	}
	return { detailDb: +my.toFixed(1), slope: +rawSlope.toFixed(1), bandwidth: +bw.toFixed(3), factor: +(1 / bw).toFixed(2), curve };
}

/**
 * Edge width: for every contrasty edge along rows and columns, the distance (in pixels) the intensity takes to go
 * from 10% to 90% of the step. A crisp edge does it in about one pixel; an image blown up 2x needs about two.
 * Returns the median width and how many edges were measured.
 */
export function edgeWidth(luma, width, height, minContrast = DEFAULTS.minContrast) {
	const widths = [];
	const scan = (len, lines, v) => {
		for (let l = 0; l < lines; l++) {
			for (let i = 2; i < len - 2; i++) {
				const g = v(i + 1, l) - v(i - 1, l);
				const ga = Math.abs(g);
				if (ga < 6) continue;
				// only the steepest point of each edge
				if (ga < Math.abs(v(i, l) - v(i - 2, l)) || ga < Math.abs(v(i + 2, l) - v(i, l))) continue;
				const s = Math.sign(g);
				let a = i, b = i;
				while (a > 0 && (v(a, l) - v(a - 1, l)) * s > 0) a--;
				while (b < len - 1 && (v(b + 1, l) - v(b, l)) * s > 0) b++;
				const lo = v(a, l), span = v(b, l) - lo;
				if (Math.abs(span) < minContrast) continue;
				const cross = (t) => {
					for (let k = a; k < b; k++) {
						const p = v(k, l), q = v(k + 1, l);
						if ((p - t) * (q - t) <= 0 && p !== q) return k + (t - p) / (q - p);
					}
					return null;
				};
				const c1 = cross(lo + 0.1 * span), c2 = cross(lo + 0.9 * span);
				if (c1 !== null && c2 !== null) widths.push(Math.abs(c2 - c1));
			}
		}
	};
	scan(width, height, (i, l) => luma[l * width + i]); // along rows: vertical edges
	scan(height, width, (i, l) => luma[i * width + l]); // along columns: horizontal edges
	if (!widths.length) return { edges: 0, edgePx: null };
	widths.sort((p, q) => p - q);
	return { edges: widths.length, edgePx: +widths[widths.length >> 1].toFixed(2) };
}

export async function analyzeImage(file, opts = {}) {
	const o = { ...DEFAULTS, ...opts };
	const { luma, width, height } = await loadLuma(file);
	if (width < o.minSize || height < o.minSize) return { width, height, status: 'too-small' };
	let N = o.tile;
	while (N > 64 && (width < N || height < N)) N >>= 1;
	const out = { width, height, status: 'ok' };
	// spectral estimate (needs at least one 64 px tile)
	let spectral = null;
	if (width >= N && height >= N) {
		const spec = radialSpectrum(luma, width, height, N, o.maxTiles);
		const est = estimate(spec, o);
		Object.assign(out, { tile: N, tiles: spec.tiles, detailDb: est.detailDb, trendSlope: est.slope, bandwidth: est.bandwidth });
		if (est.detailDb < o.minDetailDb) out.status = 'flat';
		else spectral = est.factor;
	}
	// edge estimate
	const ew = edgeWidth(luma, width, height, o.minContrast);
	out.edges = ew.edges;
	out.edgePx = ew.edgePx;
	const edge = ew.edges >= o.minEdges ? Math.max(1, ew.edgePx / o.edgeRef) : null;
	out.spectralFactor = spectral;
	out.edgeFactor = edge === null ? null : +edge.toFixed(2);
	if (out.status === 'flat' || (spectral === null && edge === null)) {
		out.status = 'flat';
		out.factor = null;
		return out;
	}
	// both measures over-read in different situations, so the lower one is reported
	out.factor = +Math.min(spectral ?? Infinity, edge ?? Infinity).toFixed(2);
	out.effectiveWidth = Math.round(width / out.factor);
	out.effectiveHeight = Math.round(height / out.factor);
	return out;
}

export function levelOf(factor, t) {
	if (factor === null || factor === undefined) return '-';
	if (factor >= t.veryBlurry) return 'very-blurry';
	if (factor >= t.blurry) return 'blurry';
	if (factor >= t.soft) return 'soft';
	return 'sharp';
}
