import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import Busboy from 'busboy';
import sharp from 'sharp';
import { Readable, Transform } from 'node:stream';
import { env,id,k,get,set } from './store.js';
export const mediaConfigured=Boolean(env.B2_KEY_ID&&env.B2_APPLICATION_KEY&&env.B2_BUCKET&&env.B2_REGION);
const client=mediaConfigured?new S3Client({region:env.B2_REGION,endpoint:'https://s3.'+env.B2_REGION+'.backblazeb2.com',credentials:{accessKeyId:env.B2_KEY_ID,secretAccessKey:env.B2_APPLICATION_KEY},forcePathStyle:true}):null;
function unavailable(){return Object.assign(Error('Media storage is not configured.'),{status:503});}
export async function mediaUrl(m){if(!client)throw unavailable();return getSignedUrl(client,new GetObjectCommand({Bucket:env.B2_BUCKET,Key:m.key}),{expiresIn:300});}
export async function removeMedia(m){if(!client)throw unavailable();await client.send(new DeleteObjectCommand({Bucket:env.B2_BUCKET,Key:m.key}));}
function validateVideo(buf,type){return type==='video/mp4'?buf.length>=12&&buf.subarray(4,8).toString()==='ftyp':type==='video/webm'&&buf.length>=4&&buf.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]));}
export async function upload(req,expectedCsrf,owner){
  if(!client)throw unavailable();
  const bb=Busboy({headers:req.headers,limits:{files:1,fields:3,parts:4,fileSize:100*1024*1024,fieldSize:1024}});
  let csrf='', task=null,invalid=false;
  const done=new Promise((resolve,reject)=>{
    bb.on('field',(name,value)=>{if(name==='csrf')csrf=value;});
    bb.on('filesLimit',()=>{invalid=true;});bb.on('partsLimit',()=>{invalid=true;});bb.on('fieldsLimit',()=>{invalid=true;});
    bb.on('file',(name,stream,info)=>{
      stream.on('error',()=>{invalid=true;});
      if(name!=='media'||csrf!==expectedCsrf){invalid=true;stream.resume();return;}
      task=storeStream(stream,info.mimeType,owner).then(v=>({value:v}),error=>({error}));
    });
    bb.on('error',reject);req.on('aborted',()=>reject(Error('Upload aborted')));
    bb.on('close',resolve);req.pipe(bb);
  });
  await done;
  const result=task?await task:null;
  if(invalid||csrf!==expectedCsrf){if(result?.value)await removeMedia(result.value);throw Object.assign(Error('Invalid upload.'),{status:400});}
  if(!result?.value)throw result?.error||Object.assign(Error('Select a file.'),{status:400});
  return result.value;
}
async function storeStream(stream,mime,owner){
  const mid=id(),key='products/'+owner+'/'+mid;
  let limited=false;stream.on('limit',()=>{limited=true;});
  const imageTypes=['image/jpeg','image/png','image/webp','image/avif'];
  if(imageTypes.includes(mime)){
    const chunks=[];let bytes=0;
    for await(const chunk of stream){bytes+=chunk.length;if(bytes<=12*1024*1024)chunks.push(chunk);}
    if(limited||bytes>12*1024*1024)throw Object.assign(Error('Images must be under 12 MB.'),{status:413});
    let buffer;try{const image=sharp(Buffer.concat(chunks),{limitInputPixels:25000000,failOn:'error'});const metadata=await image.metadata();if(!['jpeg','png','webp','heif'].includes(metadata.format))throw Error('format');buffer=await image.rotate().resize({width:1800,height:1800,fit:'inside',withoutEnlargement:true}).webp({quality:82}).toBuffer();}catch{throw Object.assign(Error('Invalid image.'),{status:400});}
    await client.send(new PutObjectCommand({Bucket:env.B2_BUCKET,Key:key,Body:buffer,ContentType:'image/webp',CacheControl:'private, max-age=300'}));
    return {id:mid,key,type:'image/webp',owner};
  }
  if(!['video/mp4','video/webm'].includes(mime)){stream.resume();throw Object.assign(Error('Unsupported media type.'),{status:400});}
  const iterator=stream[Symbol.asyncIterator]();let first=Buffer.alloc(0);
  while(first.length<12){const n=await iterator.next();if(n.done)break;first=Buffer.concat([first,n.value]);}
  if(!validateVideo(first,mime)){stream.resume();throw Object.assign(Error('Invalid video header.'),{status:400});}
  const body=Readable.from((async function*(){yield first;for await(const chunk of { [Symbol.asyncIterator]:()=>iterator })yield chunk;if(limited)throw Error('File too large');})(),{objectMode:false});
  try{await new Upload({client,params:{Bucket:env.B2_BUCKET,Key:key,Body:body,ContentType:mime},queueSize:1,partSize:5*1024*1024,leavePartsOnError:false}).done();}
  catch{body.destroy();stream.resume();throw Object.assign(Error('Video upload failed or exceeded size limit.'),{status:400});}
  return {id:mid,key,type:mime,owner};
}
