import sharp from 'sharp';
// Derive a display-only asset. The original logo is never overwritten.
export async function prepareBrand(original){
  const fallback={image:original,css:':root{--brand-surface:#fff;--brand-ink:#242321;--brand-accent:#94703b;--brand-muted:#625e57;--brand-button:#242321;--brand-button-ink:#fff}'};
  try{
    const {data,info}=await sharp(original).resize({width:1000,height:1000,fit:'inside',withoutEnlargement:true}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    const {width:w,height:h,channels}=info;if(channels!==4)return fallback;
    const corners=[0,w-1,(h-1)*w,w*h-1].map(i=>Array.from(data.subarray(i*4,i*4+4)));
    if(corners.every(p=>p[3]<16))return fallback;
    const base=corners[0];
    const near=i=>{const j=i*4;return data[j+3]>=245&&Math.max(...[0,1,2].map(k=>Math.abs(data[j+k]-base[k])))<=10;};
    if(!corners.every(p=>p[3]>=245&&Math.max(...[0,1,2].map(k=>Math.abs(p[k]-base[k])))<=5))return fallback;
    const visited=new Uint8Array(w*h),queue=new Uint32Array(w*h);let read=0,write=0;
    const add=i=>{if(!visited[i]){visited[i]=1;if(near(i))queue[write++]=i;}};
    for(let x=0;x<w;x++){add(x);add((h-1)*w+x);}
    for(let y=0;y<h;y++){add(y*w);add(y*w+w-1);}
    while(read<write){const i=queue[read++],x=i%w;data[i*4+3]=0;if(x>0)add(i-1);if(x<w-1)add(i+1);if(i>=w)add(i-w);if(i<(h-1)*w)add(i+w);}
    if(write< w*h*.02||write>w*h*.95)return fallback;
    const dark=base[0]*.2126+base[1]*.7152+base[2]*.0722<128;
    const surface='rgb('+base.slice(0,3).join(',')+')';
    const css=':root{--brand-surface:'+surface+';--brand-ink:'+(dark?'#fff':'#242321')+';--brand-accent:'+(dark?'#efd4a2':'#94703b')+';--brand-muted:'+(dark?'#e6ded2':'#625e57')+';--brand-button:'+(dark?'#ead3aa':'#242321')+';--brand-button-ink:'+(dark?'#242321':'#fff')+'}';
    return {image:await sharp(data,{raw:{width:w,height:h,channels:4}}).png().toBuffer(),css};
  }catch{console.warn('Logo preparation skipped; using original image.');return fallback;}
}
