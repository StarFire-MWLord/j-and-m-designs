import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import sharp from 'sharp';
test('server starts without live credentials and does not expose private files',async t=>{
  const port=34183,env={PATH:process.env.PATH,NODE_ENV:'test',PORT:String(port),PUBLIC_URL:'http://127.0.0.1:'+port};
  const child=spawn(process.execPath,['server.js'],{env,stdio:['ignore','pipe','pipe']});
  t.after(async()=>{if(child.exitCode===null){child.kill();await once(child,'exit');}});
  let ready=false;
  for(let i=0;i<80;i++){try{if((await fetch(env.PUBLIC_URL+'/health')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}
  assert.ok(ready,'server must start');
  const home=await fetch(env.PUBLIC_URL+'/');assert.equal(home.status,200);assert.match(await home.text(),/Jewelry for every chapter/);
  assert.ok(home.headers.get('content-security-policy'));
  assert.equal((await fetch(env.PUBLIC_URL+'/logo.png')).status,200);
  for(const path of ['/server.js','/.env','/.git/config','/missing','/package.json'])assert.equal((await fetch(env.PUBLIC_URL+path)).status,404);
  assert.equal((await fetch(env.PUBLIC_URL+'/admin')).status,503);
});
test('patched image library encodes WebP',async()=>{
  const data=await sharp({create:{width:32,height:32,channels:3,background:'#b09050'}}).webp().toBuffer();
  assert.equal((await sharp(data).metadata()).format,'webp');
});
