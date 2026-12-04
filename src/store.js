import { randomBytes, randomUUID, createHmac, createCipheriv, createDecipheriv, timingSafeEqual } from 'node:crypto';
export const env = process.env;
export const production = env.NODE_ENV === 'production';
export const origin = new URL(env.PUBLIC_URL || (env.RAILWAY_PUBLIC_DOMAIN ? 'https://'+env.RAILWAY_PUBLIC_DOMAIN : 'http://localhost:3000')).origin;
if (production && !origin.startsWith('https:')) throw Error('PUBLIC_URL must use HTTPS in production');
if (env.PAYMENT_PROVIDER && env.PAYMENT_PROVIDER !== 'disabled') throw Error('Unsupported payment provider');
const required = ['SESSION_SECRET','ENCRYPTION_KEY','ADMIN_EMAIL','ADMIN_PASSWORD_HASH','UPSTASH_REDIS_REST_URL','UPSTASH_REDIS_REST_TOKEN'];
const missing = required.filter(k => !env[k]);
const invalid = [];
if (env.SESSION_SECRET && env.SESSION_SECRET.length < 32) invalid.push('SESSION_SECRET (minimum 32 characters)');
if (env.ENCRYPTION_KEY && Buffer.from(env.ENCRYPTION_KEY,'base64').length !== 32) invalid.push('ENCRYPTION_KEY (32 bytes encoded as base64)');
if (env.ADMIN_PASSWORD_HASH && !/^\$2[aby]\$(1[2-6])\$[./A-Za-z0-9]{53}$/.test(env.ADMIN_PASSWORD_HASH)) invalid.push('ADMIN_PASSWORD_HASH (bcrypt hash, cost 12–16)');
if (env.UPSTASH_REDIS_REST_URL) { try { if (new URL(env.UPSTASH_REDIS_REST_URL).protocol !== 'https:') invalid.push('UPSTASH_REDIS_REST_URL (HTTPS required)'); } catch { invalid.push('UPSTASH_REDIS_REST_URL (invalid URL)'); } }
export const configured = missing.length === 0 && invalid.length === 0;
const secret = configured ? env.SESSION_SECRET : randomBytes(32).toString('hex');
const key = configured ? Buffer.from(env.ENCRYPTION_KEY,'base64') : randomBytes(32);
if (!configured) console.warn('Store setup mode; account and order routes disabled. Missing: '+(missing.join(', ')||'none')+'; invalid: '+(invalid.join(', ')||'none'));
const redisURL = env.UPSTASH_REDIS_REST_URL;

export const id = () => randomUUID();
export const token = () => randomBytes(32).toString('base64url');
export function digest(value) { return createHmac('sha256',secret).update(String(value)).digest('hex'); }
export function equal(a,b) { const x=Buffer.from(String(a)),y=Buffer.from(String(b)); return x.length===y.length && timingSafeEqual(x,y); }
export function seal(value, context) {
  const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(context));
  const data=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
  return [iv,cipher.getAuthTag(),data].map(x=>x.toString('base64url')).join('.');
}
export function open(value, context) {
  const [iv,tag,data]=value.split('.').map(x=>Buffer.from(x,'base64url'));
  const cipher=createDecipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(context)); cipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([cipher.update(data),cipher.final()]).toString('utf8'));
}
export async function redis(...command) {
  if (!redisURL || !env.UPSTASH_REDIS_REST_TOKEN) throw Error('Database not configured');
  const response=await fetch(redisURL,{method:'POST',headers:{Authorization:'Bearer '+env.UPSTASH_REDIS_REST_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(command),signal:AbortSignal.timeout(10000)});
  if(!response.ok) { console.error('Redis HTTP failure',response.status,command[0]); throw Object.assign(Error('Database temporarily unavailable'),{status:503}); }
  const result=await response.json();
  if(result.error) { console.error('Redis command rejected',command[0],String(result.error).split(/[ :]/)[0].replace(/[^A-Z_]/g,'').slice(0,24)); throw Object.assign(Error('Database operation failed'),{status:503}); }
  return result.result;
}
const prefix='jm:v1:';
export const k=(...parts)=>prefix+parts.join(':');
export const get=async key=>{const v=await redis('GET',key); return v===null?null:JSON.parse(v);};
export const set=(key,value,ttl)=>redis('SET',key,JSON.stringify(value),...(ttl?['EX',ttl]:[]));
export const evalScript=(source,keys,args)=>redis('EVAL',source,keys.length,...keys,...args);
export async function page(index,offset=0,limit=24) {
  const keys=await redis('ZREVRANGE',index,offset,offset+limit-1);
  if(!keys?.length)return [];
  return (await redis('MGET',...keys)).filter(v=>v!==null).map(v=>JSON.parse(v));
}
export const sessionTTL=60*60*24*14;
export async function newSession(res,user=null,role='guest',cart=[]) {
  const raw=token(), session={user,role,csrf:token(),cart,created:Date.now()};
  if(role==='customer'){const record=await userById(user);if(!record)throw Error('Account unavailable');session.version=record.sessionVersion||'';}
  if(role==='admin')session.version=digest(env.ADMIN_EMAIL.toLowerCase()+'\n'+env.ADMIN_PASSWORD_HASH);
  await set(k('session',digest(raw)),session,role==='admin'?28800:sessionTTL);
  res.setHeader('Set-Cookie','jm_session='+raw+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+(role==='admin'?28800:sessionTTL)+(production?'; Secure':''));
  return {raw,...session};
}
export async function session(req,res) {
  const raw=(req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith('jm_session='))?.slice(11);
  if(raw && /^[A-Za-z0-9_-]{43}$/.test(raw)){
    const value=await get(k('session',digest(raw)));
    if(value){
      let valid=true;
      if(value.role==='customer'){const account=await userById(value.user);valid=Boolean(account)&&(account.sessionVersion||'')===(value.version||'');}
      if(value.role==='admin')valid=value.version===digest(env.ADMIN_EMAIL.toLowerCase()+'\n'+env.ADMIN_PASSWORD_HASH);
      if(valid)return {raw,...value};
      await redis('DEL',k('session',digest(raw)));
    }
  }
  return newSession(res);
}
export async function saveSession(s) {const {raw,...value}=s;const ttl=await redis('TTL',k('session',digest(raw)));if(ttl>0)await redis('SET',k('session',digest(raw)),JSON.stringify(value),'XX','EX',ttl);}
export async function rotate(res,s,user,role) {
  await redis('DEL',k('session',digest(s.raw)));
  const next=await newSession(res,user,role,s.cart||[]);if(s.code){next.code=s.code;await saveSession(next);}return next;
}
export async function rate(name,limit=10,seconds=900) {
  const n=await evalScript("local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n",[k('rate',digest(name))],[seconds]);
  return Number(n)<=limit;
}
export async function indexedPut(recordKey,index,record,score=Date.now()) {
  await evalScript("redis.call('SET',KEYS[1],ARGV[1]);redis.call('ZADD',KEYS[2],ARGV[2],KEYS[1]);return 1",[recordKey,index],[JSON.stringify(record),score]);
}
export async function register(email,hash,name) {
  const uid=id(), record={id:uid,passwordHash:hash,profile:seal({email,name,addresses:[]},'user:'+uid),verified:false,created:Date.now()};
  const result=await evalScript("if redis.call('EXISTS',KEYS[1])==1 then return 0 end;redis.call('SET',KEYS[1],ARGV[1]);redis.call('SET',KEYS[2],ARGV[2]);redis.call('ZADD',KEYS[3],ARGV[3],KEYS[2]);return 1",[k('email',digest(email)),k('user',uid),k('users')],[JSON.stringify(uid),JSON.stringify(record),Date.now()]);
  return result===1?record:null;
}
export async function userByEmail(email){const uid=await get(k('email',digest(email)));return uid?get(k('user',uid)):null;}
export const userById=uid=>get(k('user',uid));
export const profile=user=>open(user.profile,'user:'+user.id);
export const publicProduct=p=>p&&p.published&&!p.deleted;
export const price=p=>p.salePrice===null?p.price:p.salePrice;
export const stock=p=>p.variants.reduce((sum,v)=>sum+v.quantity,0);
export function dollars(value,min=0,max=100000000){const raw=String(value??'').trim();if(!/^\d{1,9}(?:\.\d{1,2})?$/.test(raw))throw Object.assign(Error('Enter a dollar amount with up to two decimal places.'),{status:400});const [whole,fraction='']=raw.split('.');return int(Number(whole)*100+Number(fraction.padEnd(2,'0')),min,max);}
export function money(cents){return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);}
export function text(value,max=250,min=0){const v=String(value??'').trim();if(v.length<min||v.length>max)throw Object.assign(Error('Invalid field length.'),{status:400});return v;}
export function int(value,min=0,max=100000000){const v=Number(value);if(!Number.isSafeInteger(v)||v<min||v>max)throw Object.assign(Error('Invalid numeric value.'),{status:400});return v;}
export function emailAddress(value){const v=text(value,254,3).toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))throw Object.assign(Error('Invalid email address.'),{status:400});return v;}
export function productInput(f,old){
  const productId=old?.id||id(),sku=old?.sku||'JM-'+productId.replaceAll('-','').toUpperCase();
  const variants=f.variants?JSON.parse(text(f.variants,12000,2)):old?.variants?.length>1?old.variants:[{sku:old?.variants?.[0]?.sku||sku,size:old?.variants?.[0]?.size||'',color:old?.variants?.[0]?.color||'',quantity:int(f.quantity,0,1000000)}];
  if(!Array.isArray(variants)||!variants.length||variants.length>100)throw Object.assign(Error('Provide 1–100 variations.'),{status:400});
  const seen=new Set();
  const normalized=variants.map(v=>{const sku=text(v.sku,80,1);if(seen.has(sku))throw Object.assign(Error('Duplicate variation SKU.'),{status:400});seen.add(sku);return {sku,size:text(v.size,80),color:text(v.color,80),quantity:int(v.quantity,0,1000000)};});
  const original=dollars(f.price,1),sale=f.salePrice===''||f.salePrice==null?null:dollars(f.salePrice,1,original);
  const gender=text(f.gender,12);if(!['Men','Women','Unisex'].includes(gender))throw Object.assign(Error('Invalid collection.'),{status:400});
  return {id:productId,name:text(f.name,150,1),description:text(f.description,6000,1),price:original,salePrice:sale,category:text(f.category,100,1),gender,material:text(f.material??old?.material,100),metal:text(f.metal??old?.metal,100),gemstone:text(f.gemstone??old?.gemstone,100),sku,variants:normalized,published:f.published==='on',featured:f.featured==='on',newArrival:f.newArrival==='on',comingSoon:f.comingSoon==='on',media:old?.media||[],created:old?.created||Date.now(),updated:Date.now(),revision:token()};
}
export async function quote(cart,code=''){
  if(!Array.isArray(cart)||cart.length>50)throw Object.assign(Error('Cart limit exceeded.'),{status:400});
  const lines=[];
  for(const item of cart){
    const p=await get(k('product',item.id)),v=p?.variants.find(x=>x.sku===item.sku);
    if(!publicProduct(p)||p.comingSoon||!v||v.quantity<item.quantity||item.quantity<1)throw Object.assign(Error('A product is no longer available in that quantity.'),{status:409});
    lines.push({id:p.id,name:p.name,sku:v.sku,size:v.size,color:v.color,quantity:item.quantity,unitPrice:price(p),category:p.category,total:price(p)*item.quantity});
  }
  const subtotal=lines.reduce((a,b)=>a+b.total,0);
  let discount=0,shipping=lines.length?int(env.SHIPPING_CENTS||0):0;
  if(code){
    const promo=await get(k('promo',code.toUpperCase()));
    if(!promo||!promo.enabled||promo.expires<=Date.now()||subtotal<promo.minimum||promo.used>=promo.maxUses)throw Object.assign(Error('Promotion is unavailable.'),{status:400});
    const eligible=lines.filter(l=>(!promo.product||promo.product===l.id)&&(!promo.category||promo.category===l.category)).reduce((a,l)=>a+l.total,0);
    if(!eligible)throw Object.assign(Error('Promotion does not apply to this cart.'),{status:400});
    if(promo.type==='shipping')shipping=0;
    else discount=Math.min(eligible,promo.type==='percent'?Math.floor(eligible*promo.value/100):promo.value);
  }
  const tax=Math.round((subtotal-discount+shipping)*int(env.TAX_BPS||0,0,10000)/10000);
  return {lines,subtotal,discount,shipping,tax,total:subtotal-discount+shipping+tax};
}
export async function audit(action,subject=''){const event={id:id(),action,subject,time:Date.now()};await indexedPut(k('audit',event.id),k('audits'),event,event.time);}
export async function sendEmail(to,subject,body){
  if(!env.EMAIL_API_KEY||!env.EMAIL_FROM)return false;
  const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+env.EMAIL_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({from:env.EMAIL_FROM,to:[to],subject,text:body}),signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error('Email delivery unavailable');
  return true;
}
export const payments=Object.freeze({name:'disabled',enabled:false,async createCheckout(){throw Object.assign(Error('Online payments are not available.'),{status:503});},async verifyWebhook(){return false;}});
