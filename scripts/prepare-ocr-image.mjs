import { stat, unlink } from 'node:fs/promises';
import sharp from 'sharp';

sharp.cache(false);
sharp.concurrency(1);

const MAX_PIXELS = 20_000_000;
const MAX_SIDE = 7000;
const DEFAULT_MAX_INPUT_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_OUTPUT_BYTES = 25 * 1024 * 1024;

function envPositiveInt(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

const MAX_INPUT_BYTES = envPositiveInt('OCR_SHARP_MAX_INPUT_BYTES', DEFAULT_MAX_INPUT_BYTES);
const MAX_OUTPUT_BYTES = envPositiveInt('OCR_SHARP_MAX_OUTPUT_BYTES', DEFAULT_MAX_OUTPUT_BYTES);

async function checkInputSize(inputPath) {
  const info = await stat(inputPath);
  if (!info.isFile() || info.size <= 0) throw new Error('Image input empty');
  if (info.size > MAX_INPUT_BYTES) throw new Error('Image input size limit');
  return info.size;
}

async function runMeasureTilt(input, limitRaw = '14') {
  const limit = Number(limitRaw);
  if (!input || !Number.isFinite(limit) || limit <= 0 || limit > 45) throw new Error('Invalid tilt limit');
  await checkInputSize(input);
  const open = () => sharp(input, { limitInputPixels: MAX_PIXELS, sequentialRead: true, failOn: 'error' })
    .greyscale()
    .resize({ width: 700, height: 700, fit: 'inside', withoutEnlargement: true })
    .timeout({ seconds: 3 });
  const [{ data, info }, around] = await Promise.all([
    open().raw().toBuffer({ resolveWithObject: true }),
    open().blur(6).raw().toBuffer(),
  ]);
  const xs = [];
  const ys = [];
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const i = y * info.width + x;
      if (data[i] < around[i] - 22) {
        xs.push(x);
        ys.push(y);
      }
    }
  }
  if (xs.length < 400) return { tilt: 0 };
  const size = info.width + info.height;
  const score = (degrees) => {
    const sin = Math.sin((degrees * Math.PI) / 180);
    const cos = Math.cos((degrees * Math.PI) / 180);
    const rows = new Uint32Array(size * 2);
    for (let i = 0; i < xs.length; i++) rows[Math.round(ys[i] * cos - xs[i] * sin) + size]++;
    let total = 0;
    for (const count of rows) total += count * count;
    return total;
  };
  let best = 0;
  let top = score(0);
  const flat = top;
  for (let degrees = -limit; degrees <= limit; degrees += 0.5) {
    const value = score(degrees);
    if (value > top) {
      top = value;
      best = degrees;
    }
  }
  return { tilt: top > flat * 1.12 ? best : 0 };
}

async function runPrepare(input, output, mode = '0', extra = 'false', secondsRaw = '4') {
  if (!input || !output) throw new Error('Missing image path');
  await checkInputSize(input);
  const secondsParsed = Number(secondsRaw);
  const seconds = Math.max(1, Math.min(4, Number.isFinite(secondsParsed) && secondsParsed > 0 ? secondsParsed : 4));

  const image = sharp(input, { limitInputPixels: MAX_PIXELS, sequentialRead: true, failOn: 'error' });
  const meta = await image.metadata();
  if (!meta.width || !meta.height || meta.width > MAX_SIDE || meta.height > MAX_SIDE) {
    throw new Error('Image dimensions');
  }
  const small = Math.max(meta.width, meta.height) < 1000;
  let pipeline;

  if (mode === 'lighting') {
    const { data, info } = await image
      .rotate()
      .resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' })
      .greyscale()
      .timeout({ seconds })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const raw = { width: info.width, height: info.height, channels: 1 };
    const background = await sharp(data, { raw })
      .greyscale()
      .blur(Math.max(5, Math.min(18, Math.max(info.width, info.height) / 95)))
      .timeout({ seconds })
      .raw()
      .toBuffer();
    for (let i = 0; i < data.length; i++) {
      const paper = background[i];
      const ink = Math.max(0, paper - data[i] - 3);
      data[i] = Math.max(0, 255 - Math.round((ink * 360) / Math.max(35, paper)));
    }
    pipeline = sharp(data, { raw }).greyscale();
  } else if (mode === 'vision-region') {
    const region = JSON.parse(extra);
    const rotated = [5, 6, 7, 8].includes(meta.orientation || 0);
    const width = rotated ? meta.height : meta.width;
    const height = rotated ? meta.width : meta.height;
    if (
      !Array.isArray(region) ||
      region.length !== 4 ||
      region.some((v) => !Number.isFinite(v) || v < 0 || v > 1) ||
      region[2] < 0.2 ||
      region[3] < 0.2 ||
      region[0] + region[2] > 1.001 ||
      region[1] + region[3] > 1.001
    ) {
      throw new Error('Image region');
    }
    const left = Math.floor(region[0] * width);
    const top = Math.floor(region[1] * height);
    pipeline = image
      .rotate()
      .extract({
        left,
        top,
        width: Math.min(width - left, Math.floor(region[2] * width)),
        height: Math.min(height - top, Math.floor(region[3] * height)),
      })
      .resize({ width: 960, height: 960, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' });
  } else if (mode === 'vision-registration-tail') {
    const rotated = [5, 6, 7, 8].includes(meta.orientation || 0);
    const width = rotated ? meta.height : meta.width;
    const height = rotated ? meta.width : meta.height;
    const top = Math.floor(height * 0.6);
    pipeline = image
      .rotate()
      .extract({ left: 0, top, width, height: height - top })
      .resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' });
  } else if (mode === 'deskew') {
    const angle = Number(extra);
    if (!Number.isFinite(angle) || Math.abs(angle) > 20) throw new Error('Image angle');
    pipeline = image.rotate(angle, { background: 'white' }).flatten({ background: 'white' }).greyscale();
  } else if (mode === 'vision-safe') {
    pipeline = image
      .rotate()
      .resize({ width: 960, height: 960, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' });
  } else {
    if (!['0', '90', '180', '270'].includes(mode)) throw new Error('Image rotation');
    pipeline = image
      .rotate(mode === '0' ? undefined : Number(mode))
      .resize({
        width: small ? 1600 : 2000,
        height: small ? 1600 : 2000,
        fit: 'inside',
        withoutEnlargement: !small,
      })
      .flatten({ background: 'white' })
      .greyscale()
      .normalise()
      .sharpen({ sigma: 0.6 });
  }

  if (extra === 'true') pipeline = pipeline.threshold(150);
  const info = await pipeline.timeout({ seconds }).png({ compressionLevel: 1 }).toFile(output);
  if (info.size > MAX_OUTPUT_BYTES) {
    await unlink(output).catch(() => {});
    throw new Error('Image output size limit');
  }
  return {
    format: info.format,
    width: info.width,
    height: info.height,
    channels: info.channels,
    premultiplied: info.premultiplied,
    size: info.size,
  };
}

try {
  const [command, ...rest] = process.argv.slice(2);
  if (command === '--check') {
    console.log(JSON.stringify({ ready: !!sharp.versions?.vips, sharp: sharp.versions?.sharp || null, vips: sharp.versions?.vips || null }));
  } else if (command === '--measure-tilt') {
    const [input, limit = '14'] = rest;
    console.log(JSON.stringify(await runMeasureTilt(input, limit)));
  } else if (command === '--prepare') {
    const [input, output, mode = '0', extra = 'false', seconds = '4'] = rest;
    console.log(JSON.stringify(await runPrepare(input, output, mode, extra, seconds)));
  } else {
    const [input, output, mode = '0', extra = 'false', seconds = '4'] = [command, ...rest];
    console.log(JSON.stringify(await runPrepare(input, output, mode, extra, seconds)));
  }
} catch (error) {
  const code = error instanceof Error ? error.message.slice(0, 80) : 'Image worker error';
  console.error(JSON.stringify({ error: code }));
  process.exit(2);
}
