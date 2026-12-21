import sharp from 'sharp';
sharp.cache(false);sharp.concurrency(1);
/** Tilt of the printed rows in degrees, measured on a small copy. Zero when no direction clearly dominates. */
export async function measureTilt(input:string,limit=14){
 const open=()=>sharp(input,{limitInputPixels:20_000_000,sequentialRead:true,failOn:'error'}).greyscale().resize({width:700,height:700,fit:'inside',withoutEnlargement:true}).timeout({seconds:3});
 const {data,info}=await open().raw().toBuffer({resolveWithObject:true}),around=await open().blur(6).raw().toBuffer();
 const xs:number[]=[],ys:number[]=[];
 // Ink is darker than its own surroundings: a dark table behind the page does not count.
 for(let y=0;y<info.height;y++)for(let x=0;x<info.width;x++){const i=y*info.width+x;if(data[i]<around[i]-22){xs.push(x);ys.push(y);}}
 if(xs.length<400)return 0;
 const size=info.width+info.height,score=(degrees:number)=>{
  const sin=Math.sin(degrees*Math.PI/180),cos=Math.cos(degrees*Math.PI/180),rows=new Uint32Array(size*2);
  for(let i=0;i<xs.length;i++)rows[Math.round(ys[i]*cos-xs[i]*sin)+size]++;
  let total=0;for(const count of rows)total+=count*count;return total;
 };
 let best=0,top=score(0);const flat=top;
 for(let degrees=-limit;degrees<=limit;degrees+=.5){const value=score(degrees);if(value>top){top=value;best=degrees;}}
 return top>flat*1.12?best:0;
}
/** Bounded image preparation in the existing worker, without starting V8 per pass. */
export async function prepareOcrImage(input:string,output:string,mode='0',extra='false',seconds=4){
 const image=sharp(input,{limitInputPixels:20_000_000,sequentialRead:true,failOn:'error'}),meta=await image.metadata();
 if(!meta.width||!meta.height||meta.width>7000||meta.height>7000)throw Error('Image dimensions');
 const small=Math.max(meta.width,meta.height)<1000;let pipeline;
 if(mode==='lighting'){
  // Estimate the paper shade around each stroke. A single global threshold
  // loses characters on the darker side of a phone photo.
  const {data,info}=await image.rotate().resize({width:2000,height:2000,fit:'inside',withoutEnlargement:true})
    .flatten({background:'white'}).greyscale().timeout({seconds}).raw().toBuffer({resolveWithObject:true});
  const raw={width:info.width,height:info.height,channels:1 as const};
  const background=await sharp(data,{raw}).greyscale()
    .blur(Math.max(5,Math.min(18,Math.max(info.width,info.height)/95)))
    .timeout({seconds}).raw().toBuffer();
  for(let i=0;i<data.length;i++){
    const paper=background[i],ink=Math.max(0,paper-data[i]-3);
    data[i]=Math.max(0,255-Math.round(ink*360/Math.max(35,paper)));
  }
  pipeline=sharp(data,{raw}).greyscale();
 }else if(mode==='vision-region'){
  const region=JSON.parse(extra),width=[5,6,7,8].includes(meta.orientation||0)?meta.height:meta.width,height=[5,6,7,8].includes(meta.orientation||0)?meta.width:meta.height;
  if(!Array.isArray(region)||region.length!==4||region.some(v=>!Number.isFinite(v)||v<0||v>1)||region[2]<.2||region[3]<.2||region[0]+region[2]>1.001||region[1]+region[3]>1.001)throw Error('Image region');
  const left=Math.floor(region[0]*width),top=Math.floor(region[1]*height);
  pipeline=image.rotate().extract({left,top,width:Math.min(width-left,Math.floor(region[2]*width)),height:Math.min(height-top,Math.floor(region[3]*height))}).resize({width:960,height:960,fit:'inside',withoutEnlargement:true}).flatten({background:'white'});
 }else if(mode==='vision-registration-tail'){
  const width=[5,6,7,8].includes(meta.orientation||0)?meta.height:meta.width,height=[5,6,7,8].includes(meta.orientation||0)?meta.width:meta.height,top=Math.floor(height*.6);
  pipeline=image.rotate().extract({left:0,top,width,height:height-top}).resize({width:2000,height:2000,fit:'inside',withoutEnlargement:true}).flatten({background:'white'});
 }else if(mode==='deskew'){
  // Small tilt of an already prepared page.
  const angle=Number(extra);
  if(!Number.isFinite(angle)||Math.abs(angle)>20)throw Error('Image angle');
  pipeline=image.rotate(angle,{background:'white'}).flatten({background:'white'}).greyscale();
 }else if(mode==='vision-safe')pipeline=image.rotate().resize({width:960,height:960,fit:'inside',withoutEnlargement:true}).flatten({background:'white'});
 else{
  if(!['0','90','180','270'].includes(mode))throw Error('Image rotation');
  pipeline=image.rotate(mode==='0'?undefined:Number(mode)).resize({width:small?1600:2000,height:small?1600:2000,fit:'inside',withoutEnlargement:!small}).flatten({background:'white'}).greyscale().normalise().sharpen({sigma:.6});
 }
 if(extra==='true')pipeline=pipeline.threshold(150);
 return pipeline.timeout({seconds:Math.max(1,Math.min(4,seconds))}).png({compressionLevel:1}).toFile(output);
}
