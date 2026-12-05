# image-sharpness-scanner

Find the soft, upscaled and blurry images in a build folder before your users do.

Point it at a folder (or a glob) and it ranks every image by a **softness factor**: roughly how many pixels each
pixel of real detail has been spread over. `1.0` means the image carries full detail for its size. `2.0` means it
looks like it was made at half the size and blown up. It needs no reference image, and it is fast enough to run
in CI on every build.

Typical catches: a hero image exported from a thumbnail, an AI upscale that smeared everything, a texture that
was resized up somewhere in the pipeline, a "2x" retina asset that is really a 1x asset stretched.

## Install

```sh
npm install --save-dev image-sharpness-scanner
# or run it once without installing
npx image-sharpness-scanner dist
```

Node 18 or newer. The only dependency is [sharp](https://sharp.pixelplumbing.com/) for decoding
PNG, JPEG, WebP, AVIF, GIF and TIFF.

## Usage

```sh
image-sharpness-scanner <dir | file | "glob"> [...more] [options]
```

```sh
image-sharpness-scanner dist                              # every image under dist/, soft ones listed
image-sharpness-scanner "public/**/*.{png,webp}" --all     # list sharp ones too
image-sharpness-scanner dist --json sharpness.json        # full measurements for every image
image-sharpness-scanner dist --fail-on blurry             # exit 1 if anything is blurry or worse (CI)
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--soft <n>` | `1.15` | factor at which an image counts as soft |
| `--blurry <n>` | `1.6` | factor at which it counts as blurry |
| `--very-blurry <n>` | `2.5` | factor at which it counts as very blurry |
| `--fail-on <level>` | never | exit with code 1 if any image reaches `soft`, `blurry` or `very-blurry` |
| `--json <file>` | | write every result, with the measurements behind it |
| `--all` | off | also list the images that came out sharp |
| `--top <n>` | | only list the worst `n` |
| `--min-size <px>` | `64` | skip images smaller than this on either side (icons) |
| `--edge-ref <px>` | `1.4` | edge width of a crisp image; see calibration below |
| `--ext <list>` | `png,jpg,jpeg,webp,avif,gif,tif,tiff` | extensions to scan |
| `-q, --quiet` | | no progress output |

Quote glob patterns so your shell passes them through unexpanded. `**`, `*`, `?`, `[abc]` and `{a,b}` are
supported. `node_modules` and `.git` are always skipped.

Exit codes: `0` ok, `1` an image reached the `--fail-on` level, `2` bad arguments or nothing to scan.

## Example

The repo generates its own test set: one procedurally drawn scene (shapes, fine lines, text, a checkerboard and
a grain layer, no real artwork) saved sharp, then degraded the ways real assets get degraded.

```sh
npm install
npm run example        # node example/generate.mjs && image-sharpness-scanner example/images --all
```

Real output:

```
factor  level        size         detail of    edge px  file
  4.27  very-blurry  512x512      120x120         5.98  example/images/blur-sigma2.5.png
  2.38  blurry       512x512      215x215         3.33  example/images/upscaled-3x.jpg
  2.11  blurry       512x512      243x243         2.96  example/images/badge-upscaled-2x.png
  1.92  blurry       512x512      267x267         2.82  example/images/upscaled-2x.png
  1.91  blurry       512x512      268x268          2.8  example/images/nested/upscaled-2x-copy.webp
  1.66  blurry       512x512      308x308         2.32  example/images/blur-sigma1.png
  1.26  soft         512x512      406x406         1.92  example/images/upscaled-1.33x.png
  1.01  sharp        512x512      507x507         1.55  example/images/sharp.webp
  1.00  sharp        512x512      512x512         1.28  example/images/badge.png
  1.00  sharp        512x512      512x512         1.58  example/images/sharp-q70.jpg
  1.00  sharp        512x512      512x512         1.54  example/images/sharp.png

12 images in 1.0s: 4 sharp, 1 soft, 5 blurry, 1 very blurry; 1 flat (nothing to measure)
```

The true answers: `upscaled-1.33x` was made at 384 px, `upscaled-2x` at 256 px, `upscaled-3x` at 171 px, all
stretched to 512. `sharp-q70.jpg` is the sharp image saved at JPEG quality 70, which costs it nothing here.
`flat-gradient.png` is a smooth gradient with no detail to judge, so it is reported as flat, not as blurry.

- **factor**: the softness factor (lower is better).
- **detail of**: the size the image's detail would actually fit in, `width / factor` by `height / factor`.
- **edge px**: the median edge width in pixels (see below).

`--json` adds, per image, both underlying estimates (`spectralFactor`, `edgeFactor`), the effective
`bandwidth`, the number of edges measured and the analysis settings, so a surprising score can be explained.

## How it works

Every image is decoded to luminance (transparent areas are put on mid grey) and measured two independent ways.

### 1. Spectral bandwidth

An image that was enlarged by 2x has no detail finer than 2 pixels: the top half of its frequency range is empty,
however many pixels it has. The scanner measures that directly.

1. The image is cut into overlapping 128 px tiles (64 px for small images). Each tile is windowed (Hann) and
   run through a 2D FFT, and the power is averaged in rings from zero to the Nyquist frequency. That is the
   radially averaged power spectrum.
2. Each ring is weighted by `r²`. Natural images have power falling about `1/r²`, so after this weighting a
   properly sharp photograph is roughly flat out to Nyquist.
3. Content varies, so instead of assuming a shape the scanner **learns the image's own trend** from the low band
   (5% to 20% of Nyquist), where any image worth scanning has detail, and extrapolates it to Nyquist.
4. Above that band, every ring keeps `min(1, measured / expected)` of its share. Summing the shares gives the
   **effective bandwidth**: `1.0` if the whole range is populated, about `0.5` if everything above half Nyquist is
   missing.
5. `spectralFactor = 1 / bandwidth`.

### 2. Edge width

For every contrasty edge along every row and column (at least 60 grey levels end to end), the scanner finds the
steepest point, follows the monotonic run either side, and measures the **10% to 90% rise distance** in pixels.
A crisp edge in a well-made image rises in about 1.3 to 1.6 px; stretch the image 2x and every edge takes twice
as long. The median width over all edges is compared with a reference:

```
edgeFactor = max(1, medianEdgeWidth / edgeRef)       edgeRef defaults to 1.4 px
```

### Combining them

Each measure over-reads in a different situation. The spectrum reads flat vector-style graphics as soft (they
have little fine texture to begin with, see `badge.png`, which scores 2.19 on the spectrum alone). Edge width
reads strongly textured images as softer than they are (grain is not edges). So the reported factor is the
**lower** of the two: an image is only flagged when both measures agree it is missing detail.

### Thresholds

The defaults read the factor the way you would read "screen pixels per texture pixel" when a picture is drawn
bigger than its own pixels:

| factor | level | what it looks like |
| --- | --- | --- |
| < 1.15 | sharp | full detail |
| 1.15 to 1.6 | soft | fine on a phone, slightly soft on a big screen |
| 1.6 to 2.5 | blurry | visibly blurry at 100% |
| 2.5 and up | very blurry | mush |

### Calibration

`edgeRef = 1.4` was set so that the sharp test images land at 1.0 to 1.1 on the edge measure. If your art style
is unusually crisp (pixel art, hard-edged UI with no anti-aliasing) or unusually soft by design, run the scanner
on a few images you know are right and set `--edge-ref` to their typical `edge px`.

## Limitations

- **It measures detail, not intent.** A deliberately soft background, a depth-of-field photo or a foggy scene
  scores as soft. Use the ranking to decide what to look at, not as a verdict.
- **Sharpening hides upscales.** An image that was upscaled and then sharpened (or upscaled by an AI model that
  invents texture) can score as sharp, because its edges are narrow and its spectrum is filled with invented
  detail. This catches plain resizes and blur, not every kind of fake detail.
- **Nearest-neighbour enlargements** (blocky pixel-art scaling) are not caught: their edges are perfectly hard.
- **Heavy JPEG artifacts** add false high-frequency energy and can make a soft image read slightly sharper.
- **Flat images** (gradients, solid fills, mostly-empty sprites) have nothing to measure and are reported as flat.
- **Anisotropic stretching** (only one axis enlarged) reads as a partial factor, since both directions are
  averaged.
- Very large images are sampled: at most 400 spectrum tiles per image, evenly spread.
- It looks at files, not at how they are displayed. A sharp 512 px image shown 1024 px wide on screen will still
  look soft, and this tool cannot know that.

## Programmatic use

```js
import { analyzeImage, levelOf } from 'image-sharpness-scanner';

const r = await analyzeImage('hero.webp');
console.log(r.factor, levelOf(r.factor, { soft: 1.15, blurry: 1.6, veryBlurry: 2.5 }));
```

## License

Apache-2.0. See [LICENSE](LICENSE).
