// Turns CLI inputs (files, directories, glob patterns) into a list of image paths. No dependencies.
import fs from 'node:fs';
import path from 'node:path';

export const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'tif', 'tiff'];
const SKIP_DIRS = new Set(['node_modules', '.git']);

const isGlob = (s) => /[*?[\]{}]/.test(s);
const toPosix = (p) => p.split(path.sep).join('/');

function walk(dir, out) {
	let entries;
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return out;
	}
	for (const e of entries) {
		const full = path.join(dir, e.name);
		if (e.isDirectory()) {
			if (!SKIP_DIRS.has(e.name)) walk(full, out);
		} else if (e.isFile()) out.push(full);
	}
	return out;
}

/** Minimal glob to RegExp: ** (any depth), * (within a segment), ?, [abc], {a,b}. */
export function globToRegExp(glob) {
	let re = '';
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === '*') {
			if (glob[i + 1] === '*') {
				i++;
				if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
			} else re += '[^/]*';
		} else if (c === '?') re += '[^/]';
		else if (c === '[') {
			const end = glob.indexOf(']', i);
			if (end < 0) re += '\\[';
			else { re += glob.slice(i, end + 1); i = end; }
		} else if (c === '{') {
			const end = glob.indexOf('}', i);
			if (end < 0) re += '\\{';
			else { re += '(?:' + glob.slice(i + 1, end).split(',').map((s) => s.replace(/[.+^$()|\\]/g, '\\$&')).join('|') + ')'; i = end; }
		} else re += c.replace(/[.+^$()|\\]/g, '\\$&');
	}
	return new RegExp('^' + re + '$', process.platform === 'win32' ? 'i' : '');
}

export function collectImages(inputs, exts = IMAGE_EXT) {
	const extOk = (f) => exts.includes(path.extname(f).slice(1).toLowerCase());
	const found = new Set();
	for (const input of inputs) {
		if (isGlob(input)) {
			const posix = toPosix(input);
			const parts = posix.split('/');
			const firstMagic = parts.findIndex(isGlob);
			const base = parts.slice(0, firstMagic).join('/') || '.';
			const re = globToRegExp(parts.slice(firstMagic).join('/'));
			for (const f of walk(base, [])) {
				const rel = toPosix(path.relative(base, f));
				if (re.test(rel) && extOk(f)) found.add(path.normalize(f));
			}
		} else if (fs.existsSync(input) && fs.statSync(input).isDirectory()) {
			for (const f of walk(input, [])) if (extOk(f)) found.add(path.normalize(f));
		} else if (fs.existsSync(input)) {
			found.add(path.normalize(input));
		} else {
			throw new Error(`not found: ${input}`);
		}
	}
	return [...found].sort();
}
