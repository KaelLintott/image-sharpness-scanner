// Generates the test images in example/images/: one procedurally drawn scene, saved sharp, then
// deliberately softened in the ways real assets go soft (upscaled from a smaller source, blurred,
// heavily compressed). No real artwork is used; everything is drawn from code with a fixed seed.
//
//   node example/generate.mjs [outDir=example/images]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(process.argv[2] ?? path.join(here, 'images'));
fs.mkdirSync(outDir, { recursive: true });

const MASTER = 2048; // the scene is drawn big, then reduced: that is how a well-made asset ends up sharp
const SIZE = 512; // every output image is 512x512, so they can be compared like for like

// small seeded PRNG so the images are identical on every run
let seed = 20261204;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

function sceneSvg() {
	const s = MASTER;
	const parts = [`<rect width="${s}" height="${s}" fill="#d8dde3"/>`];
	// hard-edged blocks in a few greys
	for (let i = 0; i < 40; i++) {
		const w = 80 + rand() * 420, h = 80 + rand() * 420;
		const g = Math.round(30 + rand() * 200);
		parts.push(`<rect x="${(rand() * (s - w)).toFixed(1)}" y="${(rand() * (s - h)).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="rgb(${g},${g},${g})" opacity="0.85"/>`);
	}
	// fan of thin lines (fine detail at every angle)
	for (let i = 0; i < 90; i++) {
		const a = (i / 90) * Math.PI;
		parts.push(`<line x1="${s / 2}" y1="${s / 2}" x2="${(s / 2 + Math.cos(a) * s * 0.48).toFixed(1)}" y2="${(s / 2 - Math.sin(a) * s * 0.48).toFixed(1)}" stroke="#111" stroke-width="4"/>`);
	}
	// text at several sizes
	const words = ['SHARP EDGES', 'Fine print 0123456789', 'The quick brown fox jumps over the lazy dog'];
	words.forEach((w, i) => {
		parts.push(`<text x="60" y="${1300 + i * 170}" font-family="Arial, Helvetica, sans-serif" font-size="${140 - i * 40}" font-weight="700" fill="#0b0b0b">${w}</text>`);
	});
	// a fine checkerboard patch
	const cb = [];
	for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) if ((x + y) % 2) cb.push(`<rect x="${1500 + x * 16}" y="${60 + y * 16}" width="16" height="16"/>`);
	parts.push(`<g fill="#000">${cb.join('')}</g>`);
	return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}">${parts.join('')}</svg>`);
}

// a grain layer: random 8x8 blocks at master size become ~2 px texture at 512 px
function grain() {
	const s = MASTER, px = Buffer.alloc(s * s * 4);
	const cell = 8;
	for (let cy = 0; cy < s / cell; cy++) for (let cx = 0; cx < s / cell; cx++) {
		const v = Math.round(rand() * 255);
		for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
			const o = ((cy * cell + y) * s + cx * cell + x) * 4;
			px[o] = px[o + 1] = px[o + 2] = v;
			px[o + 3] = 46; // light overlay
		}
	}
	return sharp(px, { raw: { width: s, height: s, channels: 4 } }).png().toBuffer();
}

const master = await sharp(sceneSvg()).composite([{ input: await grain() }]).png().toBuffer();
const at = (n) => sharp(master).resize(n, n, { kernel: 'lanczos3' }).png().toBuffer();
const sharpPng = await at(SIZE);
const write = (name, buf) => fs.promises.writeFile(path.join(outDir, name), buf);

const jobs = [
	['sharp.png', sharpPng],
	['sharp-q70.jpg', await sharp(sharpPng).jpeg({ quality: 70 }).toBuffer()],
	['sharp.webp', await sharp(sharpPng).webp({ quality: 90 }).toBuffer()],
	// "the source was smaller than the file": reduce, then blow back up to 512
	['upscaled-1.33x.png', await sharp(await at(384)).resize(SIZE, SIZE, { kernel: 'lanczos3' }).png().toBuffer()],
	['upscaled-2x.png', await sharp(await at(256)).resize(SIZE, SIZE, { kernel: 'lanczos3' }).png().toBuffer()],
	['upscaled-3x.jpg', await sharp(await at(171)).resize(SIZE, SIZE, { kernel: 'cubic' }).jpeg({ quality: 90 }).toBuffer()],
	// soft focus
	['blur-sigma1.png', await sharp(sharpPng).blur(1).png().toBuffer()],
	['blur-sigma2.5.png', await sharp(sharpPng).blur(2.5).png().toBuffer()],
	// nothing to measure: a smooth gradient
	['flat-gradient.png', await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}"><defs><linearGradient id="g"><stop offset="0" stop-color="#335"/><stop offset="1" stop-color="#99a"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`)).png().toBuffer()],
];
// a flat "UI graphic": a few shapes and a label on a plain background, no texture at all
const badge = (n) => {
	return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}" viewBox="0 0 ${SIZE} ${SIZE}"><rect width="${SIZE}" height="${SIZE}" fill="#f4f1ea"/><circle cx="256" cy="200" r="130" fill="#1f4e79"/><path d="M180 200 l55 55 l100 -110" stroke="#fff" stroke-width="26" fill="none" stroke-linecap="round" stroke-linejoin="round"/><rect x="66" y="372" width="380" height="76" rx="14" fill="#c0392b"/><text x="256" y="425" font-family="Arial, Helvetica, sans-serif" font-size="44" font-weight="700" fill="#fff" text-anchor="middle">VERIFIED</text></svg>`)).png().toBuffer();
};
jobs.push(['badge.png', await badge(SIZE)]);
jobs.push(['badge-upscaled-2x.png', await sharp(await badge(256)).resize(SIZE, SIZE, { kernel: 'lanczos3' }).png().toBuffer()]);
fs.mkdirSync(path.join(outDir, 'nested'), { recursive: true });
jobs.push(['nested/upscaled-2x-copy.webp', await sharp(await at(256)).resize(SIZE, SIZE).webp({ quality: 92 }).toBuffer()]);

for (const [name, buf] of jobs) await write(name, buf);
console.log(`wrote ${jobs.length} images to ${outDir}`);
