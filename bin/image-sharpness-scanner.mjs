#!/usr/bin/env node
// image-sharpness-scanner: rank the images in a folder by how soft / upscaled / blurry they are.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { analyzeImage, levelOf, DEFAULTS } from '../lib/sharpness.mjs';
import { collectImages, IMAGE_EXT } from '../lib/files.mjs';

const HELP = `Usage: image-sharpness-scanner <dir | file | "glob"> [...more] [options]

Finds images that carry less detail than their pixel size suggests (upscaled, blurred, soft).
Reports a softness factor per image: about how many pixels each pixel of real detail is spread over
(1.0 = full detail, 2.0 = looks like it was blown up 2x).

Options
  --soft <n>          factor at which an image counts as soft          (default 1.15)
  --blurry <n>        factor at which it counts as blurry              (default 1.6)
  --very-blurry <n>   factor at which it counts as very blurry         (default 2.5)
  --fail-on <level>   exit 1 if any image reaches soft | blurry | very-blurry (default: never fail)
  --json <file>       write every result (with the measurements behind it) to a JSON file
  --all               list sharp images too, not just the soft ones
  --top <n>           only list the worst n
  --min-size <px>     skip images smaller than this on either side    (default ${DEFAULTS.minSize})
  --edge-ref <px>     edge width of a crisp image, the edge calibration (default ${DEFAULTS.edgeRef})
  --ext <list>        file extensions to scan  (default ${IMAGE_EXT.join(',')})
  -q, --quiet         no progress output
  -h, --help

Quote glob patterns so your shell does not expand them: "dist/**/*.{png,webp}"`;

let args;
try {
	args = parseArgs({
		allowPositionals: true,
		options: {
			soft: { type: 'string', default: '1.15' },
			blurry: { type: 'string', default: '1.6' },
			'very-blurry': { type: 'string', default: '2.5' },
			'fail-on': { type: 'string' },
			json: { type: 'string' },
			all: { type: 'boolean', default: false },
			top: { type: 'string' },
			'min-size': { type: 'string' },
			'edge-ref': { type: 'string' },
			ext: { type: 'string' },
			quiet: { type: 'boolean', short: 'q', default: false },
			help: { type: 'boolean', short: 'h', default: false },
		},
	});
} catch (e) {
	console.error(e.message + '\n\n' + HELP);
	process.exit(2);
}
const { values: v, positionals } = args;
if (v.help || !positionals.length) {
	console.log(HELP);
	process.exit(v.help ? 0 : 2);
}

const num = (name, s) => {
	const n = Number(s);
	if (!Number.isFinite(n) || n <= 0) {
		console.error(`--${name} must be a positive number, got "${s}"`);
		process.exit(2);
	}
	return n;
};
const thresholds = { soft: num('soft', v.soft), blurry: num('blurry', v.blurry), veryBlurry: num('very-blurry', v['very-blurry']) };
const LEVELS = ['sharp', 'soft', 'blurry', 'very-blurry'];
if (v['fail-on'] && !LEVELS.slice(1).includes(v['fail-on'])) {
	console.error(`--fail-on must be one of soft, blurry, very-blurry`);
	process.exit(2);
}
const opts = {};
if (v['min-size']) opts.minSize = num('min-size', v['min-size']);
if (v['edge-ref']) opts.edgeRef = num('edge-ref', v['edge-ref']);
const exts = v.ext ? v.ext.split(',').map((s) => s.trim().replace(/^\./, '').toLowerCase()) : IMAGE_EXT;

let files;
try {
	files = collectImages(positionals, exts);
} catch (e) {
	console.error(e.message);
	process.exit(2);
}
if (!files.length) {
	console.error('no images found');
	process.exit(2);
}

const rel = (f) => (path.relative(process.cwd(), f) || f).split(path.sep).join('/');
const results = [];
const t0 = Date.now();
for (let i = 0; i < files.length; i++) {
	const file = files[i];
	if (!v.quiet && process.stderr.isTTY) process.stderr.write(`\r  scanning ${i + 1}/${files.length} `);
	try {
		const r = await analyzeImage(file, opts);
		results.push({ file: rel(file), level: levelOf(r.factor, thresholds), ...r });
	} catch (e) {
		results.push({ file: rel(file), status: 'error', error: e.message, level: '-' });
	}
}
if (!v.quiet && process.stderr.isTTY) process.stderr.write('\r' + ' '.repeat(30) + '\r');

results.sort((a, b) => (b.factor ?? -1) - (a.factor ?? -1) || a.file.localeCompare(b.file));
const rated = results.filter((r) => r.factor !== null && r.factor !== undefined);
let shown = v.all ? rated : rated.filter((r) => r.level !== 'sharp');
if (v.top) shown = shown.slice(0, num('top', v.top));

const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);
if (shown.length) {
	const fw = Math.min(70, Math.max(4, ...shown.map((r) => r.file.length)));
	console.log(`${lpad('factor', 6)}  ${pad('level', 11)}  ${pad('size', 11)}  ${pad('detail of', 11)}  ${lpad('edge px', 7)}  file`);
	for (const r of shown) {
		const file = r.file.length > fw ? '…' + r.file.slice(-(fw - 1)) : r.file;
		console.log(`${lpad(r.factor.toFixed(2), 6)}  ${pad(r.level, 11)}  ${pad(`${r.width}x${r.height}`, 11)}  ${pad(`${r.effectiveWidth}x${r.effectiveHeight}`, 11)}  ${lpad(r.edgePx ?? '-', 7)}  ${file}`);
	}
	console.log('');
}
const count = (lvl) => rated.filter((r) => r.level === lvl).length;
const other = results.filter((r) => !rated.includes(r));
const notes = [];
if (other.some((r) => r.status === 'flat')) notes.push(`${other.filter((r) => r.status === 'flat').length} flat (nothing to measure)`);
if (other.some((r) => r.status === 'too-small')) notes.push(`${other.filter((r) => r.status === 'too-small').length} too small`);
if (other.some((r) => r.status === 'error')) notes.push(`${other.filter((r) => r.status === 'error').length} unreadable`);
console.log(
	`${results.length} images in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${count('sharp')} sharp, ${count('soft')} soft, ${count('blurry')} blurry, ${count('very-blurry')} very blurry` +
		(notes.length ? `; ${notes.join(', ')}` : ''),
);
for (const r of other.filter((r) => r.status === 'error')) console.log(`  unreadable: ${r.file} (${r.error})`);

if (v.json) {
	fs.mkdirSync(path.dirname(path.resolve(v.json)), { recursive: true });
	fs.writeFileSync(v.json, JSON.stringify({ generatedAt: new Date().toISOString(), thresholds, results }, null, 2));
	console.log(`wrote ${v.json}`);
}

if (v['fail-on']) {
	const at = LEVELS.indexOf(v['fail-on']);
	const failing = rated.filter((r) => LEVELS.indexOf(r.level) >= at);
	if (failing.length) {
		console.log(`FAIL: ${failing.length} image(s) at or above "${v['fail-on']}"`);
		process.exit(1);
	}
}
