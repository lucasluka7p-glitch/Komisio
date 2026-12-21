import sharp from 'sharp';
sharp.cache(false); sharp.concurrency(1);
if (process.argv[2] === '--check') {
  console.log(JSON.stringify({ ready: true, sharp: sharp.versions.sharp }));
} else {
  const [input, output, rotation = '0', threshold = 'false'] = process.argv.slice(2);
  if (!input || !output || !['0', '90', '180', '270', 'vision-safe', 'vision-region'].includes(rotation)) process.exit(2);
  const image = sharp(input, { limitInputPixels: 20_000_000, sequentialRead: true, failOn: 'error' });
  const meta = await image.metadata();
  const small = Math.max(meta.width || 0, meta.height || 0) < 1000;
  // Preserve colour and fine contrast for the resource-limited neural retry.
  // The native fallback keeps its own larger, contrast-normalised view.
  let pipeline;
  if(rotation==='vision-region'){
    const region=JSON.parse(threshold),width=[5,6,7,8].includes(meta.orientation)?meta.height:meta.width,height=[5,6,7,8].includes(meta.orientation)?meta.width:meta.height;
    if(!width||!height||!Array.isArray(region)||region.length!==4||region.some(v=>!Number.isFinite(v)||v<0||v>1)||region[2]<.2||region[3]<.2||region[0]+region[2]>1.001||region[1]+region[3]>1.001)process.exit(2);
    const left=Math.floor(region[0]*width),top=Math.floor(region[1]*height);
    pipeline=image.rotate().extract({left,top,width:Math.min(width-left,Math.floor(region[2]*width)),height:Math.min(height-top,Math.floor(region[3]*height))}).resize({width:960,height:960,fit:'inside',withoutEnlargement:true}).flatten({background:'white'});
  }else pipeline = rotation === 'vision-safe'
    ? image.rotate().resize({ width: 960, height: 960, fit: 'inside', withoutEnlargement: true }).flatten({ background: 'white' })
    : image.rotate(rotation === '0' ? undefined : Number(rotation)).resize({ width: small ? 1600 : 2000, height: small ? 1600 : 2000, fit: 'inside', withoutEnlargement: !small }).flatten({ background: 'white' }).greyscale().normalise().sharpen({ sigma: 0.6 });
  if (threshold === 'true') pipeline = pipeline.threshold(150);
  const info = await pipeline.png({ compressionLevel: 1 }).toFile(output);
  console.log(JSON.stringify({ width: info.width, height: info.height }));
}
