import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {URL} from 'node:url';
import bcrypt from 'bcryptjs';
import {prepareBrand} from './src/brand.js';
import * as db from './src/store.js';
import * as v from './src/views.js';
import {mediaConfigured,upload,mediaUrl,removeMedia} from './src/media.js';
const {env,k,get,set,redis,id,token,text,int,seal,open,digest,profile,origin,production}=db;
const port=Number(env.PORT)||3000;
const logo=await readFile(new URL('./logo.png',import.meta.url)),brand=await prepareBrand(logo),css=Buffer.concat([await readFile(new URL('./public/store.css',import.meta.url)),Buffer.from('\n'+brand.css)]);
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const redirect=(res,path)=>{res.writeHead(303,{Location:path});res.end();};
const html=(res,s,title,body,status=200,description)=>{res.writeHead(status,{'Content-Type':'text/html; charset=utf-8'});res.end(v.layout(s,title,body,description,title==='Fine jewelry'));};
const page=(res,s,title,body,status=200)=>html(res,s,title,v.title(title)+body,status);
const validId=x=>/^[0-9a-f-]{36}$/i.test(x||'');
const requireRole=(s,role)=>{if(s.role!==role)fail(s.role==='guest'?401:403,'Please sign in with the appropriate account.');};
const password=p=>{if(typeof p!=='string'||[...p].length<9||!/[A-Z]/.test(p)||!/[0-9]/.test(p))fail(400,'Your password must have at least 9 characters, one uppercase letter and one number.');if(Buffer.byteLength(p)>72)fail(400,'Password is too long (maximum 72 UTF-8 bytes).');return p;};
const passwordRules='<p class="password-help">At least 9 characters, one uppercase letter and one number. Special characters are optional.</p>';
const newPasswordAttrs='required autocomplete="new-password" minlength="9" maxlength="72" pattern="(?=.*[A-Z])(?=.*[0-9]).{9,}" title="At least 9 characters, one uppercase letter and one number"';
const hash=p=>bcrypt.hash(password(p),12);
const now=()=>Date.now();
function headers(res){res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');res.setHeader('X-Frame-Options','DENY');res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'self'; img-src 'self' https://*.backblazeb2.com; media-src 'self' https://*.backblazeb2.com; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; connect-src 'self'");if(production)res.setHeader('Strict-Transport-Security','max-age=31536000');}
async function fields(req,s){if(!String(req.headers['content-type']).startsWith('application/x-www-form-urlencoded'))fail(415,'Unsupported request format.');let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>65536)fail(413,'Request too large.');chunks.push(chunk);}const f=Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));if(!db.equal(f.csrf||'',s.csrf))fail(403,'Invalid form token. Refresh and try again.');return f;}
const productsIndex=k('products'),ordersIndex=k('orders'),threadsIndex=k('threads');
const offset=u=>{const n=Number(u.searchParams.get('offset')||0);return Number.isSafeInteger(n)&&n>=0&&n<=100000?n:0;};
const navPage=(u,off,hasMore)=>'<div class="row">'+(off?v.link(u.pathname+'?'+new URLSearchParams({...Object.fromEntries(u.searchParams),offset:String(Math.max(0,off-24))}),'Previous'):'')+(hasMore?v.link(u.pathname+'?'+new URLSearchParams({...Object.fromEntries(u.searchParams),offset:String(off+24)}),'Next'):'')+'</div>';
const adminPage=(res,s,title,body)=>html(res,s,title,'<div class="admin-shell"><aside class="admin-side"><div class="admin-brand">J &amp; M <small>STORE MANAGER</small></div>'+v.adminNav+'</aside><section class="admin-content"><div class="admin-heading"><div><p class="eyebrow">Store management</p><h1>'+v.esc(title)+'</h1></div>'+(['Dashboard','Products'].includes(title)?v.link('/admin/product','+ Add product'):'')+'</div>'+body+'</section></div>');
const getProduct=async x=>{if(!validId(x))fail(404,'Product not found.');const p=await get(k('product',x));if(!p||p.deleted)fail(404,'Product not found.');return p;};
const getOrder=async(x,s)=>{if(!validId(x))fail(404,'Order not found.');const o=await get(k('order',x));if(!o||(s.role!=='admin'&&o.user!==s.user))fail(404,'Order not found.');return o;};
const getThread=async(x,s)=>{if(!validId(x))fail(404,'Conversation not found.');const t=await get(k('thread',x));if(!t||(s.role!=='admin'&&t.user!==s.user))fail(404,'Conversation not found.');return t;};
const emailAvailable=()=>Boolean(env.EMAIL_API_KEY&&env.EMAIL_FROM);
async function notify(user,subject,message){if(!emailAvailable())return false;try{const u=await db.userById(user);return u?await db.sendEmail(profile(u).email,subject,message):false;}catch{return false;}}
async function issueEmail(user,purpose){
  if(!emailAvailable())return false;
  const raw=token(),key=k('token',purpose,digest(raw));
  await set(key,{user:user.id},1800);
  try{return await db.sendEmail(profile(user).email,purpose==='verify'?'Verify your J & M Designs email':'Reset your J & M Designs password',origin+'/'+purpose+'?token='+raw);}
  catch{await redis('DEL',key);return false;}
}
async function consumeToken(raw,purpose){
  if(!/^[A-Za-z0-9_-]{43}$/.test(raw||''))fail(400,'Invalid or expired link.');
  const key=k('token',purpose,digest(raw));const data=await redis('GETDEL',key);
  if(!data)fail(400,'Invalid or expired link.');return JSON.parse(data);
}
const authForm=(s,registration=false)=>v.form(registration?'/register':'/login',s,(registration?v.input('name','Full name','','text','required autocomplete="name"'):'')+v.input('email','Email address','','email','required autocomplete="email"')+v.input('password','Password','','password',registration?newPasswordAttrs:'required autocomplete="current-password"')+(registration?passwordRules:''),registration?'Create account':'Sign in');
const addressForm=(a={})=>v.input('name','Recipient',a.name,'text','required')+v.input('street','Street address',a.street,'text','required autocomplete="address-line1"')+v.input('unit','Apartment / suite (optional)',a.unit,'text','autocomplete="address-line2"')+v.input('city','City',a.city,'text','required')+v.input('state','State / region',a.state,'text','required')+v.input('postal','Postal code',a.postal,'text','required')+v.input('country','Country',a.country||'US','text','required');
function address(f){return {name:text(f.name,120,1),street:text(f.street,240,1),unit:text(f.unit,120),city:text(f.city,100,1),state:text(f.state,100,1),postal:text(f.postal,30,1),country:text(f.country,60,1)};}
function savedAddress(user){try{return address(profile(user).addresses?.[0]||{});}catch{return null;}}
function addressDisplay(a){return '<address class="shipping-address">'+v.esc(a.name)+'<br>'+v.esc(a.street)+(a.unit?'<br>'+v.esc(a.unit):'')+'<br>'+v.esc(a.city)+', '+v.esc(a.state)+' '+v.esc(a.postal)+'<br>'+v.esc(a.country)+'</address>';}
function adminOrderCard(o){const a=open(o.shipping,'order:'+o.id),name=o.customerName?open(o.customerName,'customer:'+o.id):a.name;return '<article class="panel order-summary"><div><p class="eyebrow">'+v.esc(o.number)+' · '+new Date(o.created).toLocaleDateString('en-US')+'</p><h3><a href="/admin/order/'+v.esc(o.id)+'">'+v.esc(name)+'</a></h3><p>'+o.lines.map(l=>v.esc(l.name)+' × '+l.quantity).join(' · ')+'</p><p>'+v.esc(a.city)+', '+v.esc(a.state)+' · '+v.esc(o.status)+' · '+v.esc(o.paymentStatus)+'</p></div><div><strong>'+db.money(o.total)+'</strong><br>'+v.link('/admin/order/'+o.id,'View order')+'</div></article>';}
function orderDetails(o,s){
  const a=open(o.shipping,'order:'+o.id);
  return '<p class="notice">Payment: '+v.esc(o.paymentStatus)+' · Fulfillment: '+v.esc(o.status)+'</p><h2>Items</h2>'+o.lines.map(l=>'<p>'+v.esc(l.name)+' / '+v.esc(l.sku)+' × '+l.quantity+' — '+db.money(l.total)+'</p>').join('')+v.totals(o)+'<h2>Shipping address for this order</h2>'+addressDisplay(a)+'<p>Carrier: '+v.esc(o.carrier||'Not assigned')+'<br>Tracking: '+v.esc(o.tracking||'Not assigned')+'</p>'+(s.role==='admin'?'<h2>Customer</h2><p>'+v.esc(o.customerName?open(o.customerName,'customer:'+o.id):a.name)+'<br>'+v.esc(o.email?open(o.email,'email:'+o.id):'')+'</p>'+v.link('/admin/customer/'+o.user,'View customer'):'');
}
const threadView=async(t,s)=>{
  const isAdmin=s.role==='admin',off=0;
  const raw=await db.page(k('threadMessages',t.id),off,50);
  const messages=raw.reverse().filter(m=>isAdmin||!m.internal).map(m=>'<div class="message"><small>'+v.esc(m.internal?'Internal note':m.sender==='admin'?'J & M Designs':'Customer')+' · '+new Date(m.created).toLocaleString('en-US')+'</small><p>'+v.esc(open(m.body,'message:'+m.id))+'</p></div>').join('');
  return '<p>'+v.esc(t.status)+'</p>'+(t.order?v.link((isAdmin?'/admin/order/':'/order/')+t.order,'Associated order'):'')+'<div class="panel">'+(messages||'<p>No messages yet.</p>')+'</div>'+(t.status==='open'?v.form('/messages/reply',s,'<input type="hidden" name="id" value="'+t.id+'">'+v.area('message','Your message')+(isAdmin?v.check('internal','Private internal note'):'') ,'Send message'):'')+(isAdmin?v.form('/admin/messages/status',s,'<input type="hidden" name="id" value="'+t.id+'">',t.status==='open'?'Resolve conversation':'Reopen conversation'):'');
};
const policies={
 '/about':['About us','J & M Designs is a jewelry brand based in Wilton, Connecticut. Explore our collections and contact us with questions about a piece.'],
 '/shipping':['Shipping and returns','Orders are manually fulfilled by J & M Designs. Shipping rates and estimated taxes are shown during checkout. The store is not accepting online payments yet; final shipping and return terms must be published before launch.'],
 '/privacy':['Privacy policy','We use account, shipping and support information to operate the store. Account and order information is stored securely. This pre-launch notice is not a finalized privacy policy; contact customer support with privacy questions.'],
 '/terms':['Terms and conditions','This storefront is in pre-launch mode. Online payment is unavailable and unpaid order requests are not completed purchases. Final terms must be approved before accepting payments.']
};
async function route(req,res){
  headers(res);const u=new URL(req.url,origin),p=u.pathname,m=req.method;
  if(production&&req.headers['x-forwarded-proto']!=='https'&&p!=='/health'){
    if(m!=='GET'&&m!=='HEAD')fail(400,'HTTPS required.');
    res.writeHead(308,{Location:origin+p+u.search});return res.end();
  }
  if(m==='GET'||m==='HEAD'){
    if(p==='/health'){
      try{if(db.configured)await redis('PING');res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({status:'ok',database:db.configured?'configured':'not configured'}));}
      catch{res.writeHead(503);return res.end('Unavailable');}
    }
    if(p==='/logo.png'||p==='/assets/hero-logo.png'||p==='/assets/store.css'){res.writeHead(200,{'Content-Type':p.endsWith('.png')?'image/png':'text/css; charset=utf-8','Cache-Control':'public, max-age=3600'});return res.end(m==='HEAD'?undefined:p==='/assets/hero-logo.png'?brand.image:p.endsWith('.png')?logo:css);}
    if(p==='/robots.txt'){res.writeHead(200,{'Content-Type':'text/plain'});return res.end('User-agent: *\nDisallow: /admin\nDisallow: /account\nDisallow: /cart\nDisallow: /checkout\nDisallow: /orders\nDisallow: /order/\nDisallow: /support\nSitemap: '+origin+'/sitemap.xml\n');}
    if(p==='/sitemap.xml'){const list=['/','/shop','/men','/women','/featured','/new','/about','/shipping','/privacy','/terms'];if(db.configured){const products=await db.page(productsIndex,0,1000);for(const product of products.filter(db.publicProduct))list.push('/product/'+product.id);}res.writeHead(200,{'Content-Type':'application/xml; charset=utf-8'});return res.end('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+list.map(x=>'<url><loc>'+v.esc(origin+x)+'</loc></url>').join('')+'</urlset>');}
  }
  const known=['/','/shop','/men','/women','/featured','/new','/account','/register','/login','/forgot','/reset','/verify','/logout','/cart','/checkout','/orders','/support','/wishlist','/admin',...Object.keys(policies)];
  if(!known.includes(p)&&!/^\/(product|media|order|message)\/[0-9a-f-]+$/.test(p)&&!/^\/(cart|wishlist|account|messages|admin)\/[a-z0-9/-]+$/.test(p))fail(404,'Page not found.');
  if(!db.configured){
    if(m==='GET'&&p==='/')return html(res,null,'Fine jewelry','<section class="hero"><div><p class="eyebrow">Made in Wilton, Connecticut</p><h1>Jewelry for every chapter.</h1><p>Our collections are being prepared. Check back soon.</p></div><img src="/logo.png" alt="J &amp; M Designs" width="310" height="261"></section>');
    fail(503,'The store database is not configured.');
  }
  const s=(m==='GET'&&!req.headers.cookie&&['/','/shop','/men','/women','/featured','/new','/about','/privacy','/terms','/shipping'].includes(p))?{role:'guest',cart:[]}:await db.session(req,res);
  if(p==='/admin'||p.startsWith('/admin/'))requireRole(s,'admin');
  if(m==='POST'){
    const allowedOrigins=new Set([origin,'https://www.jandmdesigns.shop','https://jandmdesigns.shop']);
    let requestOrigin=req.headers.origin;
    if(!requestOrigin && typeof req.headers.referer==='string'){
      try{requestOrigin=new URL(req.headers.referer).origin;}catch{}
    }
    if(!allowedOrigins.has(requestOrigin)){
      console.warn('Request origin rejected',requestOrigin==='null'?'opaque null origin':typeof requestOrigin==='string'?'unapproved origin':'missing origin and referer');
      fail(403,'Request origin is not permitted.');
    }
    if(!await db.rate('write:'+s.raw,120,60))fail(429,'Too many requests. Try again later.');
    if(p==='/admin/products/upload'){
      const product=await getProduct(u.searchParams.get('id'));if(product.media.length>=20)fail(400,'Media limit reached.');
      const media=await upload(req,s.csrf,product.id);
      const updated={...product,media:[...product.media,media],revision:token(),updated:now()};
      const result=await db.evalScript("local current=redis.call('GET',KEYS[1]); if not current or cjson.decode(current).revision~=ARGV[1] then return 0 end; redis.call('SET',KEYS[1],ARGV[2]);redis.call('SET',KEYS[2],ARGV[3]);return 1",[k('product',product.id),k('media',media.id)],[product.revision,JSON.stringify(updated),JSON.stringify(media)]);
      if(result!==1){await removeMedia(media);fail(409,'Product changed. Please retry.');}
      await db.audit('media uploaded',product.id);return redirect(res,'/admin/product?id='+product.id);
    }
    const f=await fields(req,s);
    if(p==='/register'||p==='/login'){
      const email=db.emailAddress(f.email),ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',').at(-1).trim();
      if(!await db.rate('login:email:'+email,8,900)||!await db.rate('login:ip:'+ip,40,900))fail(429,'Too many attempts. Please try again later.');
      if(p==='/register'){
        if(email===env.ADMIN_EMAIL.toLowerCase())fail(400,'Unable to register this email.');
        const user=await db.register(email,await hash(f.password),text(f.name,120,1));
        if(!user)fail(409,'Unable to register. Try signing in or resetting your password.');
        await db.rotate(res,s,user.id,'customer');await issueEmail(user,'verify');return redirect(res,'/account');
      }
      if(typeof f.password!=='string'||Buffer.byteLength(f.password)>72)fail(401,'Invalid email or password.');
      if(email===env.ADMIN_EMAIL.toLowerCase()){
        if(!await bcrypt.compare(f.password,env.ADMIN_PASSWORD_HASH))fail(401,'Invalid email or password.');
        await db.rotate(res,s,'administrator','admin');await db.audit('administrator sign-in');return redirect(res,'/admin');
      }
      const user=await db.userByEmail(email);
      const ok=await bcrypt.compare(f.password,user?.passwordHash||env.ADMIN_PASSWORD_HASH);
      if(!user||!ok)fail(401,'Invalid email or password.');
      await db.rotate(res,s,user.id,'customer');return redirect(res,'/account');
    }
    if(p==='/logout'){await redis('DEL',k('session',digest(s.raw)));res.setHeader('Set-Cookie','jm_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'+(production?'; Secure':''));return redirect(res,'/');}
    if(p==='/forgot'){
      if(!emailAvailable())fail(503,'Password reset email is not configured.');
      const email=db.emailAddress(f.email);if(!await db.rate('reset:'+email,3,3600))fail(429,'Please try again later.');
      const user=await db.userByEmail(email);if(user)await issueEmail(user,'reset');
      return page(res,s,'Check your inbox','<p>If an account exists, a password reset email will be requested.</p>');
    }
    if(p==='/reset'){
      const newHash=await hash(f.password),data=await consumeToken(f.token,'reset'),user=await db.userById(data.user);if(!user)fail(400,'Invalid reset link.');
      user.passwordHash=newHash;user.sessionVersion=token();await set(k('user',user.id),user);return redirect(res,'/account');
    }
    if(p==='/verify'){const data=await consumeToken(f.token,'verify'),user=await db.userById(data.user);if(!user)fail(400,'Invalid verification link.');user.verified=true;await set(k('user',user.id),user);return redirect(res,'/account');}
    if(p==='/account/verify'){requireRole(s,'customer');if(!await db.rate('verify:'+s.user,3,3600))fail(429,'Try again later.');const user=await db.userById(s.user);if(!await issueEmail(user,'verify'))fail(503,'Verification email is unavailable.');return page(res,s,'Email requested','<p>Check your inbox.</p>');}
    if(p==='/account/profile'||p==='/account/address'){
      requireRole(s,'customer');const user=await db.userById(s.user),pr=profile(user);
      if(p.endsWith('profile'))pr.name=text(f.name,120,1);else pr.addresses=[address(f)];
      user.profile=seal(pr,'user:'+user.id);await set(k('user',user.id),user);return redirect(res,p==='/account/address'&&f.returnTo==='checkout'?'/checkout':'/account');
    }
    if(p==='/cart/add'||p==='/cart/update'){
      const product=await getProduct(f.id),sku=text(f.sku,80,1),q=int(f.quantity,0,99);if(!db.publicProduct(product)||product.comingSoon)fail(409,'Product is not available.');
      const variant=product.variants.find(x=>x.sku===sku);if(!variant)fail(400,'Unknown variation.');
      const line=s.cart.find(x=>x.id===product.id&&x.sku===sku),quantity=p.endsWith('add')?(line?.quantity||0)+q:q;
      if(quantity>variant.quantity||quantity>99)fail(409,'Insufficient stock.');
      s.cart=s.cart.filter(x=>x.id!==product.id||x.sku!==sku);if(quantity)s.cart.push({id:product.id,sku,quantity});
      if(s.cart.length>50)fail(400,'Cart limit exceeded.');await db.saveSession(s);return redirect(res,'/cart');
    }
    if(p==='/cart/remove'){s.cart=s.cart.filter(x=>x.id!==f.id||x.sku!==f.sku);await db.saveSession(s);return redirect(res,'/cart');}
    if(p==='/cart/discount'){const code=text(f.code,50).toUpperCase();await db.quote(s.cart,code);s.code=code;await db.saveSession(s);return redirect(res,'/cart');}
    if(p==='/wishlist/add'||p==='/wishlist/remove'){requireRole(s,'customer');const product=await getProduct(f.id);if(p.endsWith('add')&&!db.publicProduct(product))fail(404,'Product not found.');await redis(p.endsWith('add')?'SADD':'SREM',k('wishlist',s.user),product.id);return redirect(res,'/wishlist');}
    if(p==='/checkout'){
      requireRole(s,'customer');if(!await db.rate('order-request:'+s.user,5,3600))fail(429,'Too many order requests. Try again later.');const user=await db.userById(s.user);if(!user.verified&&emailAvailable())fail(403,'Verify your email before submitting an order request.');
      const quote=await db.quote(s.cart,s.code||'');if(!quote.lines.length)fail(400,'Your bag is empty.');
      const a=savedAddress(user);if(!a)fail(400,'Save your complete shipping address in My account before ordering.');if(!db.equal(f.addressVersion||'',digest(JSON.stringify(a))))fail(409,'Your shipping address changed. Review checkout again.');const oid=id(),order={...quote,id:oid,number:'JM-'+oid.slice(0,8).toUpperCase(),user:s.user,customerName:seal(profile(user).name,'customer:'+oid),email:seal(profile(user).email,'email:'+oid),shipping:seal(a,'order:'+oid),status:'Pending Payment',paymentStatus:'Unpaid',created:now(),notes:''};
      const reqKey=k('checkout',digest(s.raw+JSON.stringify(s.cart)+JSON.stringify(a)));
      const result=await db.evalScript("local prior=redis.call('GET',KEYS[1]);if prior then return prior end;redis.call('SET',KEYS[1],ARGV[1],'EX',900);redis.call('SET',KEYS[2],ARGV[2]);redis.call('ZADD',KEYS[3],ARGV[3],KEYS[2]);redis.call('ZADD',KEYS[4],ARGV[3],KEYS[2]);return ARGV[1]",[reqKey,k('order',oid),ordersIndex,k('userOrders',s.user)],[oid,JSON.stringify(order),order.created]);
      s.cart=[];s.code='';await db.saveSession(s);return redirect(res,'/order/'+result);
    }
    if(p==='/messages/new'){
      requireRole(s,'customer');if(!await db.rate('new-thread:'+s.user,10,3600))fail(429,'Too many new conversations. Try again later.');const order=f.order?await getOrder(f.order,s):null,tid=id();
      const t={id:tid,user:s.user,order:order?.id||'',subject:text(f.subject,150,1),status:'open',created:now(),unreadAdmin:1};
      const mid=id(),message={id:mid,sender:'customer',internal:false,created:now(),body:seal(text(f.message,4000,1),'message:'+mid)};
      await db.evalScript("redis.call('SET',KEYS[1],ARGV[1]);redis.call('ZADD',KEYS[2],ARGV[3],KEYS[1]);redis.call('ZADD',KEYS[3],ARGV[3],KEYS[1]);redis.call('SET',KEYS[4],ARGV[2]);redis.call('ZADD',KEYS[5],ARGV[3],KEYS[4]);return 1",[k('thread',tid),threadsIndex,k('userThreads',s.user),k('message',mid),k('threadMessages',tid)],[JSON.stringify(t),JSON.stringify(message),t.created]);
      return redirect(res,'/message/'+tid);
    }
    if(p==='/messages/reply'){
      if(!['admin','customer'].includes(s.role))fail(401,'Sign in to send a message.');
      const t=await getThread(f.id,s),mid=id(),message={id:mid,sender:s.role,internal:s.role==='admin'&&f.internal==='on',created:now(),body:seal(text(f.message,4000,1),'message:'+mid)};
      const result=await db.evalScript("local raw=redis.call('GET',KEYS[1]);if not raw then return 0 end;local t=cjson.decode(raw);if t.status~='open' then return 0 end;if ARGV[3]=='customer' then t.unreadAdmin=(t.unreadAdmin or 0)+1 elseif ARGV[4]=='0' then t.unreadCustomer=(t.unreadCustomer or 0)+1 end;redis.call('SET',KEYS[1],cjson.encode(t));redis.call('SET',KEYS[2],ARGV[1]);redis.call('ZADD',KEYS[3],ARGV[2],KEYS[2]);return 1",[k('thread',t.id),k('message',mid),k('threadMessages',t.id)],[JSON.stringify(message),message.created,s.role,message.internal?'1':'0']);
      if(result!==1)fail(409,'Conversation is closed.');
      if(s.role==='admin'&&!message.internal)await notify(t.user,'New support reply','You have a new message at '+origin+'/message/'+t.id);
      return redirect(res,'/message/'+t.id);
    }
    if(p==='/admin/messages/status'){const t=await getThread(f.id,s);await db.evalScript("local t=cjson.decode(redis.call('GET',KEYS[1]));if t.status=='open' then t.status='resolved' else t.status='open' end;redis.call('SET',KEYS[1],cjson.encode(t));return 1",[k('thread',t.id)],[]);await db.audit('conversation status updated',t.id);return redirect(res,'/message/'+t.id);}
    if(p==='/admin/categories/add'){
      const name=text(f.name,100,1);await redis('SADD',k('categories'),name);return redirect(res,f.back==='product'?'/admin/product':'/admin/categories');
    }
    if(p==='/admin/pages/save'){
      if(!Object.hasOwn(policies,f.page))fail(400,'Unknown page.');
      await set(k('policy',f.page),text(f.body,30000,1));await db.audit('website page updated',f.page);return redirect(res,'/admin/pages');
    }
    if(p==='/admin/products/save'){
      const old=f.id?await getProduct(f.id):null;
      let product;try{product=db.productInput(f,old);}catch(e){if(e instanceof SyntaxError)fail(400,'Variations must be valid JSON.');throw e;}
      const result=await db.evalScript("local raw=redis.call('GET',KEYS[1]); if ARGV[1]~='' and (not raw or cjson.decode(raw).revision~=ARGV[1]) then return 0 end; redis.call('SET',KEYS[1],ARGV[2]);redis.call('ZADD',KEYS[2],ARGV[3],KEYS[1]);return 1",[k('product',product.id),productsIndex],[old?.revision||'',JSON.stringify(product),product.created]);
      if(result!==1)fail(409,'Product changed. Retry.');await redis('SADD',k('categories'),product.category);await db.audit('product saved',product.id);return redirect(res,'/admin/product?id='+product.id);
    }
    if(p==='/admin/products/delete'||p==='/admin/products/media-remove'||p==='/admin/products/media-primary'){
      const product=await getProduct(f.id),media=product.media.find(m=>m.id===f.media);
      if(p.endsWith('delete')){product.deleted=true;product.published=false;}
      else if(!media)fail(404,'Media not found.');
      else if(p.endsWith('media-remove'))product.media=product.media.filter(m=>m.id!==media.id);
      else product.media=[media,...product.media.filter(m=>m.id!==media.id)];
      const previous=product.revision;product.revision=token();product.updated=now();
      const result=await db.evalScript("local raw=redis.call('GET',KEYS[1]);if not raw or cjson.decode(raw).revision~=ARGV[1] then return 0 end;redis.call('SET',KEYS[1],ARGV[2]);return 1",[k('product',product.id)],[previous,JSON.stringify(product)]);
      if(result!==1)fail(409,'Product changed. Retry.');
      if(p.endsWith('delete')||p.endsWith('media-remove')){const obsolete=p.endsWith('delete')?product.media:[media];for(const item of obsolete){await redis('DEL',k('media',item.id));try{await removeMedia(item);}catch{await set(k('mediaCleanup',item.id),item);}}}
      await db.audit('product updated',product.id);return redirect(res,p.endsWith('delete')?'/admin/products':'/admin/product?id='+product.id);
    }
    if(p==='/admin/orders/update'){
      const o=await getOrder(f.id,s),status=text(f.status,40),allowed=['Pending Payment','Cancelled'];
      if(o.paymentStatus==='Paid')allowed.push('Processing','Preparing for Shipment','Shipped','Delivered');
      if(!allowed.includes(status))fail(400,'Unpaid orders cannot be fulfilled. Payment status is managed separately.');
      const carrier=text(f.carrier,100),tracking=text(f.tracking,150),notes=seal(text(f.notes,3000),'notes:'+o.id);
      const result=await db.evalScript("local o=cjson.decode(redis.call('GET',KEYS[1]));if o.paymentStatus~=ARGV[1] then return 0 end;o.status=ARGV[2];o.carrier=ARGV[3];o.tracking=ARGV[4];o.notes=ARGV[5];redis.call('SET',KEYS[1],cjson.encode(o));return 1",[k('order',o.id)],[o.paymentStatus,status,carrier,tracking,notes]);
      if(result!==1)fail(409,'Order changed. Please retry.');await db.audit('order updated',o.id);await notify(o.user,'Order update '+o.number,'Your order status: '+status+'. View details at '+origin+'/order/'+o.id);return redirect(res,'/admin/order/'+o.id);
    }
    if(p==='/admin/promos/save'){
      const code=text(f.code,50,1).toUpperCase();if(!/^[A-Z0-9_-]+$/.test(code))fail(400,'Use letters, numbers, hyphens, or underscores.');
      const type=f.type;if(!['percent','fixed','shipping'].includes(type))fail(400,'Invalid discount.');
      const expires=Date.parse(f.expires);if(!Number.isFinite(expires)||expires<=now())fail(400,'Choose a future expiration.');
      const old=await get(k('promo',code)),promo={code,type,value:type==='shipping'?0:type==='percent'?int(f.value,1,100):db.dollars(f.value,1),minimum:db.dollars(f.minimum||'0'),maxUses:int(f.maxUses,1,1000000),expires,product:text(f.product,36),category:text(f.category,100),enabled:f.enabled==='on',used:old?.used||0};
      await db.indexedPut(k('promo',code),k('promos'),promo);await db.audit('promotion saved',code);return redirect(res,'/admin/promos');
    }
    if(p==='/admin/promos/disable'){const code=text(f.code,50,1).toUpperCase(),promo=await get(k('promo',code));if(!promo)fail(404,'Promotion not found.');promo.enabled=false;await set(k('promo',code),promo);await db.audit('promotion disabled',code);return redirect(res,'/admin/promos');}
    fail(404,'Endpoint not found.');
  }
  if(m!=='GET')fail(405,'Method not allowed.');
  if(p==='/'){
    const products=(await db.page(productsIndex,0,24)).filter(db.publicProduct),featured=products.filter(x=>x.featured).slice(0,4);
    return html(res,s,'Fine jewelry','<section class="hero editorial"><div class="hero-copy"><p class="eyebrow">J &amp; M DESIGNS · WILTON, CT</p><h1>Jewelry with<br><em>meaning.</em></h1><p>Jewelry for the everyday, the extraordinary, and everything in between.</p><div class="row">'+v.link('/shop','Discover jewelry')+'<a class="hero-secondary" href="/about">Our story &rarr;</a></div></div><div class="hero-art"><img class="hero-logo" src="/assets/hero-logo.png?v=4" width="310" height="261" alt="J &amp; M Designs"></div></section><div class="store-strip"><span>Explore the collection</span><span>Find your signature piece</span><span>Personal customer care</span></div><section class="collections"><article class="collection"><p class="eyebrow">THE WOMEN’S COLLECTION</p><h2>For her</h2>'+v.link('/women','Shop women')+'</article><article class="collection"><p class="eyebrow">THE MEN’S COLLECTION</p><h2>For him</h2>'+v.link('/men','Shop men')+'</article></section><section class="section"><h2>Featured pieces</h2>'+v.grid(featured)+'</section><section class="section"><h2>New arrivals</h2>'+v.grid(products.filter(x=>x.newArrival).slice(0,4))+'</section>');
  }
  if(['/shop','/men','/women','/featured','/new'].includes(p)){
    const off=offset(u),batch=await db.page(productsIndex,off,25),q=(u.searchParams.get('q')||'').toLowerCase().slice(0,120),category=u.searchParams.get('category')||'',material=u.searchParams.get('material')||'',gender=u.searchParams.get('gender')||'',sort=u.searchParams.get('sort')||'',min=Number(u.searchParams.get('min')||0)*100,max=Number(u.searchParams.get('max')||1000000)*100;
    const list=batch.slice(0,24).filter(x=>db.publicProduct(x)&&(!q||[x.name,x.description,x.category,x.material].join(' ').toLowerCase().includes(q))&&(!category||x.category.toLowerCase()===category.toLowerCase())&&(!material||x.material.toLowerCase().includes(material.toLowerCase()))&&(!gender||x.gender===gender)&&db.price(x)>=min&&db.price(x)<=max&&(p!=='/men'||['Men','Unisex'].includes(x.gender))&&(p!=='/women'||['Women','Unisex'].includes(x.gender))&&(p!=='/featured'||x.featured)&&(p!=='/new'||x.newArrival));
    if(sort==='asc')list.sort((a,b)=>db.price(a)-db.price(b));if(sort==='desc')list.sort((a,b)=>db.price(b)-db.price(a));
    const title={'/shop':'Shop all','/men':'Men’s jewelry','/women':'Women’s jewelry','/featured':'Featured pieces','/new':'New arrivals'}[p];
    const filter='<form class="filters" method="get">'+v.input('q','Search',q)+v.input('category','Category',category)+v.input('material','Material',material)+v.input('gender','Collection (Men, Women, Unisex)',gender)+v.input('min','Minimum price',u.searchParams.get('min')||'','number','min="0" step="0.01"')+v.input('max','Maximum price',u.searchParams.get('max')||'','number','min="0" step="0.01"')+'<label>Sort<select name="sort"><option value="">Newest</option><option value="asc" '+(sort==='asc'?'selected':'')+'>Price low to high</option><option value="desc" '+(sort==='desc'?'selected':'')+'>Price high to low</option></select></label><button>Apply filters</button></form>';
    return page(res,s,title,filter+v.grid(list)+navPage(u,off,batch.length>24));
  }
  if(p.startsWith('/product/')){const product=await getProduct(p.split('/')[2]);if(!db.publicProduct(product))fail(404,'Product not found.');return html(res,s,product.name,v.productPage(product,s),200,product.description.slice(0,160));}
  if(p.startsWith('/media/')){
    const media=await get(k('media',p.split('/')[2]));if(!media)fail(404,'Media not found.');
    const product=await getProduct(media.owner);if(!db.publicProduct(product)&&s.role!=='admin')fail(404,'Media not found.');
    if(!product.media.some(x=>x.id===media.id))fail(404,'Media not found.');
    return redirect(res,await mediaUrl(media));
  }
  if(p==='/login'||p==='/account'){
    if(s.role==='guest')return page(res,s,'My account',authForm(s)+'<p><a href="/register">Create an account</a> · <a href="/forgot">Forgot password?</a></p>');
    if(s.role==='admin')return page(res,s,'Administrator',v.link('/admin','Open dashboard')+v.form('/logout',s,'','Sign out'));
    const user=await db.userById(s.user);if(!user)fail(401,'Account unavailable.');const pr=profile(user);
    return page(res,s,'Welcome, '+pr.name,'<p>'+v.esc(pr.email)+' · '+(user.verified?'Email verified':'Email not verified')+'</p>'+(!user.verified&&emailAvailable()?v.form('/account/verify',s,'','Request verification email'):!emailAvailable()?'<p>Email notifications are not configured.</p>':'')+'<div class="row">'+v.link('/orders','My orders')+v.link('/support','My messages')+v.link('/wishlist','Wishlist')+'</div><h2>Profile</h2>'+v.form('/account/profile',s,v.input('name','Full name',pr.name,'text','required'),'Update profile')+'<h2 id="shipping-address">Saved shipping address</h2>'+v.form('/account/address',s,addressForm(pr.addresses[0]),'Save address')+v.form('/logout',s,'','Sign out'));
  }
  if(p==='/register')return page(res,s,'Create account',authForm(s,true));
  if(p==='/forgot')return page(res,s,'Reset password',emailAvailable()?v.form('/forgot',s,v.input('email','Email','','email','required'),'Request reset link'):'<p>Email password reset is unavailable until email service is configured.</p>');
  if(p==='/reset'||p==='/verify')return page(res,s,p==='/reset'?'Set new password':'Verify email',v.form(p,s,'<input type="hidden" name="token" value="'+v.esc(u.searchParams.get('token')||'')+'">'+(p==='/reset'?v.input('password','New password','','password',newPasswordAttrs)+passwordRules:'') ,p==='/reset'?'Reset password':'Verify email'));
  if(p==='/cart'||p==='/checkout'){
    if(p==='/checkout'){requireRole(s,'customer');const user=await db.userById(s.user),q=await db.quote(s.cart,s.code||'');return page(res,s,'Checkout','<p class="notice">Online payments are unavailable. You may submit an unpaid order request. No charge is made, stock is not reserved, and fulfillment is not guaranteed.</p>'+v.totals(q)+(q.lines.length?(savedAddress(user)?'<h2>Ship to</h2><div class="panel">'+addressDisplay(savedAddress(user))+'<details><summary>Change shipping address</summary>'+v.form('/account/address',s,'<input type="hidden" name="returnTo" value="checkout">'+addressForm(savedAddress(user)),'Update shipping address')+'</details>'+'</div>'+v.form('/checkout',s,'<input type="hidden" name="addressVersion" value="'+v.esc(digest(JSON.stringify(savedAddress(user))))+'">','Submit unpaid order request'):'<div class="notice">Add a complete shipping address before placing an order.</div>'+v.form('/account/address',s,'<input type="hidden" name="returnTo" value="checkout">'+addressForm(profile(user).addresses?.[0]||{name:profile(user).name}),'Save address and continue')):'<p>Your bag is empty.</p>'));}
    let q=null;try{q=await db.quote(s.cart,s.code||'');}catch(e){if(!e.status)throw e;}
    const items=await Promise.all(s.cart.map(async item=>{const product=await get(k('product',item.id));return '<article class="panel"><h3>'+v.esc(product?.name||'Unavailable product')+'</h3><p>'+v.esc(item.sku)+'</p>'+v.form('/cart/update',s,'<input type="hidden" name="id" value="'+item.id+'"><input type="hidden" name="sku" value="'+v.esc(item.sku)+'">'+v.input('quantity','Quantity',item.quantity,'number','min="0" max="99"'),'Update quantity')+v.form('/cart/remove',s,'<input type="hidden" name="id" value="'+item.id+'"><input type="hidden" name="sku" value="'+v.esc(item.sku)+'">','Remove')+'</article>';}));
    return page(res,s,'Shopping bag',items.join('')+(items.length?(q?v.totals(q):'<p class="notice">Review unavailable products or remove the discount code.</p>')+v.form('/cart/discount',s,v.input('code','Promotion code',s.code||''),'Apply')+(q?v.link(s.role==='customer'?'/checkout':'/account',s.role==='customer'?'Checkout':'Sign in to checkout'):''):'<p>Your bag is empty.</p>'+v.link('/shop','Shop jewelry')));
  }
  if(p==='/wishlist'){requireRole(s,'customer');const ids=await redis('SSCAN',k('wishlist',s.user),'0','COUNT',100);const list=await Promise.all((ids[1]||[]).map(x=>get(k('product',x))));return page(res,s,'Wishlist',v.grid(list.filter(db.publicProduct))+list.filter(db.publicProduct).map(x=>v.form('/wishlist/remove',s,'<input type="hidden" name="id" value="'+x.id+'">','Remove '+x.name)).join(''));}
  if(p==='/orders'){requireRole(s,'customer');const off=offset(u),list=await db.page(k('userOrders',s.user),off,25);return page(res,s,'My orders',list.slice(0,24).map(x=>v.orderCard(x)).join('')+(list.length?'':'<p>No orders yet.</p>')+navPage(u,off,list.length>24));}
  if(p.startsWith('/order/')){requireRole(s,'customer');const o=await getOrder(p.split('/')[2],s);return page(res,s,'Order '+o.number,orderDetails(o,s)+v.link('/support?order='+o.id,'Contact support about this order'));}
  if(p==='/support'){if(s.role==='guest')return page(res,s,'Customer support','<p>Sign in to start a private support conversation.</p>'+v.link('/account','Sign in'));if(s.role==='admin')return redirect(res,'/admin/messages');const off=offset(u),list=await db.page(k('userThreads',s.user),off,25);return page(res,s,'Customer support',v.form('/messages/new',s,v.input('subject','Subject','','text','required')+v.input('order','Order ID (optional)',u.searchParams.get('order')||'')+v.area('message','Message'),'Start conversation')+'<h2>Your conversations</h2>'+list.slice(0,24).map(t=>'<div class="panel">'+v.link('/message/'+t.id,t.subject)+'<p>'+v.esc(t.status)+(t.unreadCustomer?' · New replies':'')+'</p></div>').join('')+navPage(u,off,list.length>24));}
  if(p.startsWith('/message/')){if(!['customer','admin'].includes(s.role))fail(401,'Sign in to view messages.');const t=await getThread(p.split('/')[2],s);return page(res,s,t.subject,await threadView(t,s));}
  if(Object.hasOwn(policies,p))return page(res,s,policies[p][0],'<div class="panel pre">'+v.esc((await get(k('policy',p)))??policies[p][1])+'</div>');
  if(p==='/admin'){
    const [products,orders,customers,threads]=await Promise.all([redis('ZCARD',productsIndex),redis('ZCARD',ordersIndex),redis('ZCARD',k('users')),redis('ZCARD',threadsIndex)]);
    const recent=await db.page(ordersIndex,0,10);
    return adminPage(res,s,'Dashboard','<div class="stats">'+[['Product records',products],['Order requests',orders],['Customers',customers],['Conversations',threads]].map(([l,n])=>'<div class="stat">'+l+'<strong>'+n+'</strong></div>').join('')+'</div><p class="notice">Online payments disabled. Unpaid requests do not reserve inventory or count as revenue.</p><h2>Recent orders</h2>'+recent.map(adminOrderCard).join('')+v.form('/logout',s,'','Sign out'));
  }
  if(p==='/admin/products'||p==='/admin/inventory'){const off=offset(u),list=await db.page(productsIndex,off,25);return adminPage(res,s,p.endsWith('inventory')?'Inventory':'Products',v.link('/admin/product','Add product')+list.slice(0,24).filter(x=>!x.deleted).map(x=>'<div class="panel"><h3>'+v.esc(x.name)+'</h3><p>'+(x.published?'Published':'Draft')+' · Stock '+db.stock(x)+(db.stock(x)<=5?' · Low stock':'')+'</p>'+v.link('/admin/product?id='+x.id,'Edit product')+'</div>').join('')+navPage(u,off,list.length>24));}
  if(p==='/admin/categories'){
    const categories=await redis('SMEMBERS',k('categories'));return adminPage(res,s,'Categories',v.form('/admin/categories/add',s,v.input('name','New category','','text','required maxlength="100"'),'Add category')+'<div class="panel">'+categories.map(x=>'<p>'+v.esc(x)+'</p>').join('')+'</div>');
  }
  if(p==='/admin/pages'){
    const entries=await Promise.all(Object.entries(policies).map(async ([path,[title,body]])=>v.form('/admin/pages/save',s,'<h2>'+v.esc(title)+'</h2><input type="hidden" name="page" value="'+v.esc(path)+'">'+v.area('body','Page content',(await get(k('policy',path)))??body),'Save page')));
    return adminPage(res,s,'Website pages',entries.join(''));
  }
  if(p==='/admin/product'){
    const product=u.searchParams.get('id')?await getProduct(u.searchParams.get('id')):null;
    const media=product?'<h2>Product media</h2>'+product.media.map(x=>'<div class="panel">'+(x.type.startsWith('image/')?'<img width="150" src="/media/'+x.id+'" alt="Product preview">':'<video width="220" controls src="/media/'+x.id+'"></video>')+v.form('/admin/products/media-primary',s,'<input type="hidden" name="id" value="'+product.id+'"><input type="hidden" name="media" value="'+x.id+'">','Move to first')+v.form('/admin/products/media-remove',s,'<input type="hidden" name="id" value="'+product.id+'"><input type="hidden" name="media" value="'+x.id+'">','Remove media')+'</div>').join('')+(mediaConfigured?'<form class="form" method="post" action="/admin/products/upload?id='+product.id+'" enctype="multipart/form-data">'+v.csrf(s)+'<label>Choose image or video<input required type="file" name="media" accept="image/jpeg,image/png,image/webp,image/avif,video/mp4,video/webm"></label><button>Upload media</button></form>':'<p>B2 media storage is not configured.</p>')+v.form('/admin/products/delete',s,'<input type="hidden" name="id" value="'+product.id+'">','Delete product'):'<p>Save the product before uploading media.</p>';
    return adminPage(res,s,product?'Edit product':'Add product',v.productForm(s,product||{},[...new Set(['Rings','Necklaces','Bracelets','Earrings',...await redis('SMEMBERS',k('categories'))])])+media);
  }
  if(p==='/admin/orders'){const off=offset(u),list=await db.page(ordersIndex,off,25);return adminPage(res,s,'Orders',list.slice(0,24).map(adminOrderCard).join('')+navPage(u,off,list.length>24));}
  if(p.startsWith('/admin/order/')){const o=await getOrder(p.split('/')[3],s),statusOptions=o.paymentStatus==='Paid'?['Processing','Preparing for Shipment','Shipped','Delivered','Cancelled']:['Pending Payment','Cancelled'];return adminPage(res,s,'Order '+o.number,orderDetails(o,s)+v.form('/admin/orders/update',s,'<input type="hidden" name="id" value="'+o.id+'"><label>Fulfillment status<select name="status">'+statusOptions.map(x=>'<option '+(x===o.status?'selected':'')+'>'+x+'</option>').join('')+'</select></label>'+v.input('carrier','Carrier',o.carrier)+v.input('tracking','Tracking number',o.tracking)+v.area('notes','Private notes',o.notes?open(o.notes,'notes:'+o.id):''),'Update order'));}
  if(p.startsWith('/admin/customer/')){
    const uid=p.split('/')[3];if(!validId(uid))fail(404,'Customer not found.');const customer=await db.userById(uid);if(!customer)fail(404,'Customer not found.');const pr=profile(customer),off=offset(u),orders=await db.page(k('userOrders',uid),off,25);
    return adminPage(res,s,pr.name,'<div class="panel"><h2>Contact details</h2><p>'+v.esc(pr.email)+'</p><h2>Current saved address</h2>'+(savedAddress(customer)?addressDisplay(savedAddress(customer)):'<p>No saved address.</p>')+'</div><h2>Order history</h2><p>Use the address recorded on each order when shipping.</p>'+orders.slice(0,24).map(adminOrderCard).join('')+(orders.length?'':'<p>No orders yet.</p>')+navPage(u,off,orders.length>24));
  }
  if(p==='/admin/customers'){const off=offset(u),list=await db.page(k('users'),off,25);return adminPage(res,s,'Customers',list.slice(0,24).map(x=>{const pr=profile(x);return '<div class="panel"><h3>'+v.esc(pr.name)+'</h3><p>'+v.esc(pr.email)+' · '+(x.verified?'Verified':'Unverified')+'</p>'+v.link('/admin/customer/'+x.id,'View customer')+'</div>';}).join('')+navPage(u,off,list.length>24));}
  if(p==='/admin/messages'){const off=offset(u),list=await db.page(threadsIndex,off,25),status=u.searchParams.get('status')||'';return adminPage(res,s,'Customer messages','<p><a href="/admin/messages">All</a> · <a href="/admin/messages?status=open">Open</a> · <a href="/admin/messages?status=resolved">Resolved</a></p>'+list.slice(0,24).filter(x=>!status||x.status===status).map(t=>'<div class="panel">'+v.link('/message/'+t.id,t.subject)+'<p>'+v.esc(t.status)+' · '+(t.unreadAdmin||0)+' customer messages</p></div>').join('')+navPage(u,off,list.length>24));}
  if(p==='/admin/promos'){const off=offset(u),list=await db.page(k('promos'),off,25);return adminPage(res,s,'Promotions',v.form('/admin/promos/save',s,v.input('code','Code','','text','required')+'<label>Type<select name="type"><option value="percent">Percentage</option><option value="fixed">Fixed dollar discount</option><option value="shipping">Free shipping</option></select></label>'+v.input('value','Value (% or $)',0,'number','step="0.01" min="0"')+v.input('minimum','Minimum purchase ($)',0,'number','step="0.01" min="0"')+v.input('maxUses','Maximum uses',100,'number')+v.input('expires','Expires (UTC)','','date','required')+v.input('product','Product ID (optional)')+v.input('category','Category (optional)')+v.check('enabled','Enabled',true),'Save promotion')+list.slice(0,24).map(x=>'<div class="panel"><h3>'+v.esc(x.code)+'</h3><p>'+v.esc(x.type)+' · '+(x.enabled?'Enabled':'Disabled')+'</p>'+v.form('/admin/promos/disable',s,'<input type="hidden" name="code" value="'+v.esc(x.code)+'">','Disable')+'</div>').join('')+navPage(u,off,list.length>24));}
  if(p==='/admin/settings'||p==='/admin/payments')return adminPage(res,s,p.endsWith('payments')?'Payments':'Website settings','<div class="panel"><p>Database: configured</p><p>Media storage: '+(mediaConfigured?'configured':'not configured')+'</p><p>Transactional email: '+(emailAvailable()?'configured':'not configured')+'</p><p>Online payments: disabled</p><p>Shipping and estimated tax are controlled by Railway environment variables.</p></div>');
  if(p==='/admin/audit'){const off=offset(u),list=await db.page(k('audits'),off,25);return adminPage(res,s,'Security and activity logs',list.slice(0,24).map(e=>'<div class="panel">'+v.esc(e.action)+' · '+v.esc(e.subject)+' · '+new Date(e.time).toLocaleString('en-US')+'</div>').join('')+navPage(u,off,list.length>24));}
  fail(404,'Page not found.');
}
const server=createServer(async(req,res)=>{
  try{await route(req,res);}catch(e){if(res.headersSent){res.destroy();return;}const status=Number.isInteger(e.status)&&e.status>=400&&e.status<600?e.status:500;if(status>=500)console.error('Request failed',req.method,e.name,e.code||'',String(e.stack||'').split('\n').slice(1,5).map(line=>line.trim().replace(/https?:\/\/\S+/g,'[redacted]')).join(' | '));page(res,null,status===404?'Page not found':status===500?'Service unavailable':'Request not completed','<p>'+v.esc(status===500?'An unexpected service error occurred. Try again later.':e.message)+'</p>'+v.link('/','Return home'),status);}
});
server.requestTimeout=180000;server.headersTimeout=15000;server.keepAliveTimeout=5000;
server.listen(port,'0.0.0.0',()=>console.log('J & M Designs listening on port '+port));
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{server.close(()=>process.exit(0));setTimeout(()=>process.exit(1),15000).unref();});
