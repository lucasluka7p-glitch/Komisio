/** Install private, pinned OCR runtime files without changing the host OS or running package scripts. */
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = resolve(process.env.KOMISIO_OCR_ROOT || '.native/ocr');
if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Le runtime OCR Render requiert Linux x64.');
const manifest = JSON.parse(await readFile(fileURLToPath(new URL('./render-ocr-packages.json', import.meta.url)), 'utf8'));
const libraries = [join(root, 'usr/lib/x86_64-linux-gnu'), join(root, 'lib/x86_64-linux-gnu')].join(':');
const env = { ...process.env, LD_LIBRARY_PATH: libraries, TESSDATA_PREFIX: join(root, 'usr/share/tesseract-ocr/5/tessdata') };
const packages = join(root, '.packages'); await mkdir(packages, { recursive: true });
const installed = new Set();
function run(program, args, options = {}) {
  const result = spawnSync(program, args, { env, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024, ...options });
  if (result.error || result.status !== 0) throw Error(`Installation OCR interrompue : ${program}.`);
  return result.stdout || '';
}
async function install(name) {
  if (installed.has(name)) return;
  const entry = manifest.packages[name]; if (!entry) throw Error('Dépendance OCR absente du manifeste.');
  const url = new URL(entry.url);
  if (url.protocol !== 'https:' || !['deb.debian.org', 'security.debian.org'].includes(url.hostname) || url.username || url.password || !/^[a-f0-9]{64}$/.test(entry.sha256) || entry.bytes > 20 * 1024 * 1024) throw Error('Paquet OCR invalide.');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(45000) });
  if (!response.ok || Number(response.headers.get('content-length') || 0) > entry.bytes) throw Error('Téléchargement OCR indisponible.');
  const reader = response.body.getReader(); const chunks = []; let bytes = 0;
  for (;;) { const part = await reader.read(); if (part.done) break; bytes += part.value.length; if (bytes > entry.bytes) { await reader.cancel(); throw Error('Paquet OCR trop volumineux.'); } chunks.push(part.value); }
  const data = Buffer.concat(chunks, bytes);
  if (bytes !== entry.bytes || createHash('sha256').update(data).digest('hex') !== entry.sha256) throw Error('Empreinte du paquet OCR incorrecte.');
  const path = join(packages, name + '.deb'); await writeFile(path, data);
  // Extraction only: no sudo, package database changes, or maintainer scripts.
  run('dpkg-deb', ['--extract', path, root]); await rm(path); installed.add(name);
}
// Build images can have libraries that the running image does not. Carry all pinned
// dependencies rather than relying on libraries detected only during the build.
const names = Object.keys(manifest.packages);
for (let offset = 0; offset < names.length; offset += 4) {
  await Promise.all(names.slice(offset, offset + 4).map(install));
}
const dependency = {
  'libarchive.so.13':'libarchive13', 'libgif.so.7':'libgif7', 'libwebp.so.7':'libwebp7', 'libwebpmux.so.3':'libwebpmux3', 'libwebpdemux.so.2':'libwebpdemux2', 'libtiff.so.6':'libtiff6', 'libpng16.so.16':'libpng16-16', 'libjpeg.so.62':'libjpeg62-turbo', 'libopenjp2.so.7':'libopenjp2-7', 'libcurl.so.4':'libcurl4', 'libnghttp2.so.14':'libnghttp2-14', 'libssh2.so.1':'libssh2-1', 'libpsl.so.5':'libpsl5', 'librtmp.so.1':'librtmp1', 'libldap-2.5.so.0':'libldap-2.5-0', 'liblber-2.5.so.0':'libldap-2.5-0', 'libbrotlidec.so.1':'libbrotli1', 'libbrotlicommon.so.1':'libbrotli1', 'libidn2.so.0':'libidn2-0', 'libunistring.so.2':'libunistring2', 'libsasl2.so.2':'libsasl2-2', 'libgnutls.so.30':'libgnutls30', 'libnettle.so.8':'libnettle8', 'libhogweed.so.6':'libhogweed6', 'libgmp.so.10':'libgmp10', 'liblzma.so.5':'liblzma5', 'libzstd.so.1':'libzstd1', 'libbz2.so.1.0':'libbz2-1.0', 'libxml2.so.2':'libxml2', 'libicuuc.so.72':'libicu72', 'libicudata.so.72':'libicu72', 'libp11-kit.so.0':'libp11-kit0', 'libtasn1.so.6':'libtasn1-6', 'libkrb5.so.3':'libkrb5-3', 'libgssapi_krb5.so.2':'libgssapi-krb5-2', 'libkeyutils.so.1':'libkeyutils1', 'libkrb5support.so.0':'libkrb5support0', 'libk5crypto.so.3':'libk5crypto3', 'libcom_err.so.2':'libcom-err2', 'libjbig.so.0':'libjbig0', 'libLerc.so.4':'liblerc4', 'libdeflate.so.0':'libdeflate0',
};
const executable = join(root, 'usr/bin/tesseract');
for (let attempt = 0; attempt < 8; attempt++) {
  const output = run('ldd', [executable]);
  const missing = [...output.matchAll(/^\s*(\S+)\s+=>\s+not found\s*$/gm)].map(match => match[1]);
  if (!missing.length) break;
  if (attempt === 7 || missing.some(name => !dependency[name])) throw Error('Bibliothèques OCR indisponibles sur cet hébergement.');
  await Promise.all([...new Set(missing.map(name => dependency[name]))].map(install));
}
run(executable, ['--version']);
const languages = run(executable, ['--list-langs']);
if (!/^eng$/m.test(languages) || !/^fra$/m.test(languages)) throw Error('Modèles OCR français et anglais manquants.');
await writeFile(join(root, 'runtime.json'), JSON.stringify({ tesseract: manifest.packages['tesseract-ocr'].version, languages: ['eng', 'fra'], packages: [...installed] }));
console.log('Runtime OCR privé installé et vérifié : français et anglais.');
