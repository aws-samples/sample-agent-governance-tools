import {externalModule} from '../../../test-support/external-modules.mjs';
import assert from 'node:assert/strict';
import {readFileSync, statSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Script} from 'node:vm';
import test from 'node:test';
const dir=dirname(fileURLToPath(import.meta.url)), web=resolve(dir,'../../..');
const require=createRequire(resolve(web,'package.json')), ts=require('typescript');
const {NextRequest}=require('next/server');
const config={apiUrl:'https://api.example.test',cognitoDomain:'https://idp.example.test',clientId:'fixture-client',webBaseUrl:'https://portal.example.test',sessionTable:'fixture',region:'us-east-1',userPoolId:'fixture-pool'};
const principal={principal_id:'fixture-user',roles:['user'],email:'user@example.test',team:'',source:'fixture',can:{}};
const tokens={access_token:'access',refresh_token:'refresh',expires_in:3600};
function barrier(){let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};}
function conditionFailure(){return Object.assign(new Error('Conditional write rejected'),{name:'ConditionalCheckFailedException'});}
function database(){
 const rows=new Map();let failRevocation=false;
 return {rows,setFailRevocation(value){failRevocation=value;},async send(command){
  const x=command.input,key=x.Key?.PK??x.Item?.PK, prior=rows.get(key);
  if(command.kind==='GetCommand')return{Item:prior?structuredClone(prior):undefined};
  if(command.kind==='DeleteCommand'){rows.delete(key);return{Attributes:prior};}
  assert.equal(command.kind,'PutCommand');
  if(x.Item.Revoked&&failRevocation)throw new Error('Fixture storage unavailable');
  let c=x.ConditionExpression||'';const values=x.ExpressionAttributeValues||{};
  for(const[name,value]of Object.entries(x.ExpressionAttributeNames||{}))c=c.replaceAll(name,value);
  if(c.includes('attribute_not_exists(PK)')&&prior)throw conditionFailure();
  if(c.includes('attribute_exists(PK)')&&!prior)throw conditionFailure();
  if(c.includes('attribute_not_exists(Revoked)')&&prior?.Revoked!==undefined)throw conditionFailure();
  if(c.includes('ExpiresAt > :now')&&!(prior?.ExpiresAt>values[':now']))throw conditionFailure();
  if(c.includes('AccessToken = :expectedToken')&&prior?.AccessToken!==values[':expectedToken'])throw conditionFailure();
  if(c.includes('Revision = :revision')&&prior?.Revision!==values[':revision'])throw conditionFailure();
  if(c.includes('attribute_not_exists(Revision)')&&prior?.Revision!==undefined)throw conditionFailure();
  rows.set(key,structuredClone(x.Item));return{};
 }};
}
function app(db=database(),{realConfig=false,extra={}}={}){
 const cache=new Map();
 function load(file){
  if(cache.has(file))return cache.get(file).exports;
  const loadedModule={exports:{}};cache.set(file,loadedModule);
  const js=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const local=id=>{
   if(id in extra)return extra[id];
   if(id==='server-only')return{};
   if(!realConfig&&(id==='./config'||id==='@/lib/auth/config'))return{getAuthConfig:()=>config,authCallbackUrl:()=>config.webBaseUrl+'/api/auth/callback/cognito'};
   if(id==='next-intl/server')return{getTranslations:async()=>()=> 'fixture'};
   if(id==='@aws-sdk/client-dynamodb')return{DynamoDBClient:class{}};
   if(id==='@aws-sdk/lib-dynamodb')return{DynamoDBDocumentClient:{from:()=>({send:c=>db.send(c)})},...Object.fromEntries(['GetCommand','PutCommand','DeleteCommand'].map(kind=>[kind,class{constructor(input){this.kind=kind;this.input=input;}}]))};
   if(!id.startsWith('.')&&!id.startsWith('@/'))return externalModule(id);
   const base=id.startsWith('@/')?resolve(web,'src',id.slice(2)):resolve(dirname(file),id);
   const found=[base,base+'.ts',base+'.tsx'].find(p=>statSync(p,{throwIfNoEntry:false})?.isFile());assert(found,`Cannot load ${id}`);return load(found);
  };
  new Script(`(function(require,module,exports){${js}\n})`,{filename:file}).runInThisContext()(local,loadedModule,loadedModule.exports);
  return loadedModule.exports;
 }
 return{db,load:relative=>load(resolve(web,'src',relative))};
}
async function seed(a,id='fixture-session'){
 const now=Math.floor(Date.now()/1000);
 await a.load('lib/auth/session-store.ts').putSession(id,{accessToken:'old',refreshToken:'refresh',accessTokenExpiresAt:now+10,expiresAt:now+3600,displayName:'User'});
}
const cookieRequest=id=>new NextRequest(config.webBaseUrl+'/api/backend/api/me',{headers:{Cookie:`agora_session=${id}`}});
function apiFetch(url){
 if(String(url)===config.apiUrl+'/api/me')return Response.json(principal);
 if(String(url)===config.cognitoDomain+'/oauth2/userInfo')return Response.json({sub:principal.principal_id,email:principal.email});
 throw new Error('Unexpected network target');
}
async function withFetch(fn,work){const saved=globalThis.fetch;globalThis.fetch=fn;try{return await work();}finally{globalThis.fetch=saved;}}

for(const origin of ['https://foreign.example.test','https://sibling.example.test','null',null]){
 test(`login denies non-origin request ${origin} before storing tokens`,async()=>{
  const a=app();let upstream=0;
  await withFetch(async url=>{upstream++;return apiFetch(url);},async()=>{
   const headers={'Content-Type':'application/json'};if(origin!==null)headers.Origin=origin;
   const r=await a.load('app/api/auth/session/route.ts').POST(new NextRequest(config.webBaseUrl+'/api/auth/session',{method:'POST',headers,body:JSON.stringify(tokens)}));
   assert.equal(r.status,403);assert.equal(upstream,0);assert.equal(a.db.rows.size,0);
  });
 });
}
test('login rejects text/plain JSON and bounded token overflow before authentication',async()=>{
 for(const [body,type,status] of [[JSON.stringify(tokens),'text/plain',415],[JSON.stringify({...tokens,access_token:'x'.repeat(20000)}),'application/json',400]]){
  const a=app();await withFetch(async()=>{throw Error('must not authenticate');},async()=>{
   const r=await a.load('app/api/auth/session/route.ts').POST(new NextRequest(config.webBaseUrl+'/api/auth/session',{method:'POST',headers:{Origin:config.webBaseUrl,'Content-Type':type},body}));assert.equal(r.status,status);
  });
 }
});
for(const hint of ['bad.signature.token','header.'+Buffer.from(JSON.stringify({sub:'different',name:'Forged Admin',iss:'wrong',aud:'wrong',exp:1})).toString('base64url')+'.fake']){
 test(`same-origin login uses verified profile, never ID-token hint ${hint.slice(0,6)}`,async()=>{
  const a=app();await withFetch(async url=>apiFetch(url),async()=>{
   const r=await a.load('app/api/auth/session/route.ts').POST(new NextRequest(config.webBaseUrl+'/api/auth/session',{method:'POST',headers:{Origin:config.webBaseUrl,'Content-Type':'application/json'},body:JSON.stringify({...tokens,id_token:hint})}));
   assert.equal(r.status,200);const body=await r.json();assert.equal(body.display_name,principal.email);assert.deepEqual(body.roles,['user']);assert(r.headers.get('set-cookie').includes('HttpOnly'));
  });
 });
}
for(const method of ['POST','PUT','PATCH','DELETE']){
 test(`BFF ${method} rejects foreign Origin before authentication`,async()=>{
  const a=app();let reads=0;const send=a.db.send.bind(a.db);a.db.send=async cmd=>{reads++;return send(cmd);};
  await withFetch(async()=>{throw Error('Unexpected upstream');},async()=>{
   const r=await a.load('app/api/backend/[...path]/route.ts')[method](new NextRequest(config.webBaseUrl+'/api/backend/api/example',{method,headers:{Origin:'https://foreign.example.test',Cookie:'agora_session=fixture-session','Content-Type':'application/json'},body:'{}'}),{params:Promise.resolve({path:['api','example']})});
   assert.equal(r.status,403);assert.equal(reads,0);
  });
 });
}
for(const order of ['normal','logout-after','logout-before-write']){
 test(`session refresh preserves durable logout: ${order}`,async()=>{
  const db=database(),a=app(db),other=app(db);await seed(a);await seed(a,'independent');const started=barrier(),release=barrier();
  await withFetch(async(url,init)=>{
   if(String(url).endsWith('/oauth2/token')){started.resolve();await release.promise;return Response.json({...tokens,access_token:'new',token_type:'Bearer'});}return apiFetch(url,init);
  },async()=>{
   const work=a.load('lib/auth/session.ts').authenticatedSession(cookieRequest('fixture-session'));
   await started.promise;
   try{
    if(order==='logout-before-write')await other.load('lib/auth/session.ts').removeRequestSession(cookieRequest('fixture-session'));
    release.resolve();await work;
    if(order==='logout-after')await other.load('lib/auth/session.ts').removeRequestSession(cookieRequest('fixture-session'));
    const result=await other.load('lib/auth/session.ts').authenticatedSession(cookieRequest('fixture-session'));
    assert.equal(Boolean(result),order==='normal');
    assert(await other.load('lib/auth/session-store.ts').getSession('independent'));
   }finally{release.resolve();}
  });
 });
}
test('GET logout never deletes session; POST reports revocation failure without success redirect',async()=>{
 const a=app();await seed(a);const route=a.load('app/api/auth/logout/route.ts');
 if(route.GET){const r=await route.GET(cookieRequest('fixture-session'));assert([405,303].includes(r.status));assert(await a.load('lib/auth/session-store.ts').getSession('fixture-session'));}
 a.db.setFailRevocation(true);
 assert.equal(typeof route.POST,'function');
 const r=await route.POST(new NextRequest(config.webBaseUrl+'/api/auth/logout',{method:'POST',headers:{Origin:config.webBaseUrl,Cookie:'agora_session=fixture-session'}}));
 assert.equal(r.status,503);assert.equal(r.headers.get('location'),null);assert.equal(r.headers.get('set-cookie'),null);
});
test('explicit loopback SRP logout returns local login only after confirmed revocation',async()=>{
 const saved=process.env.AGORA_WEB_ALLOW_LOCAL_HTTP;process.env.AGORA_WEB_ALLOW_LOCAL_HTTP='true';
 try{
  for(const origin of ['http://localhost:3000','http://127.0.0.1:3000','http://[::1]:3000']){
   for(const accept of ['application/json','text/html']){
    const localConfig={...config,webBaseUrl:origin};
    const cfg={getAuthConfig:()=>localConfig};
    const a=app(undefined,{extra:{'./config':cfg,'@/lib/auth/config':cfg}});await seed(a);
    const route=a.load('app/api/auth/logout/route.ts');
    const request=new NextRequest(origin+'/api/auth/logout',{method:'POST',headers:{Origin:origin,Accept:accept,Cookie:'agora_session=fixture-session'}});
    const response=await route.POST(request);
    if(accept==='application/json'){assert.equal(response.status,200);assert.equal((await response.json()).logout_url,'/login');}
    else{assert.equal(response.status,303);assert.equal(response.headers.get('location'),origin+'/login');}
    assert.equal(await a.load('lib/auth/session-store.ts').getSession('fixture-session'),null);
    assert(response.headers.get('set-cookie')?.includes('agora_session=;'));
   }
  }
 }finally{if(saved===undefined)delete process.env.AGORA_WEB_ALLOW_LOCAL_HTTP;else process.env.AGORA_WEB_ALLOW_LOCAL_HTTP=saved;}
});
test('HTTPS hosted logout keeps Cognito redirect even with local development enabled',async()=>{
 const saved=process.env.AGORA_WEB_ALLOW_LOCAL_HTTP;process.env.AGORA_WEB_ALLOW_LOCAL_HTTP='true';
 try{
  const a=app();await seed(a);
  const response=await a.load('app/api/auth/logout/route.ts').POST(new NextRequest(config.webBaseUrl+'/api/auth/logout',{method:'POST',headers:{Origin:config.webBaseUrl,Accept:'application/json',Cookie:'agora_session=fixture-session'}}));
  const destination=new URL((await response.json()).logout_url);
  assert.equal(destination.origin,config.cognitoDomain);assert.equal(destination.pathname,'/logout');
  assert.equal(destination.searchParams.get('logout_uri'),config.webBaseUrl);
  assert.equal(destination.searchParams.get('client_id'),config.clientId);
 }finally{if(saved===undefined)delete process.env.AGORA_WEB_ALLOW_LOCAL_HTTP;else process.env.AGORA_WEB_ALLOW_LOCAL_HTTP=saved;}
});
test('local logout still denies foreign origins and retains cookies when revocation fails',async()=>{
 const saved=process.env.AGORA_WEB_ALLOW_LOCAL_HTTP;process.env.AGORA_WEB_ALLOW_LOCAL_HTTP='true';
 try{
  const origin='http://localhost:3000',cfg={getAuthConfig:()=>({...config,webBaseUrl:origin})};
  const a=app(undefined,{extra:{'./config':cfg,'@/lib/auth/config':cfg}});await seed(a);
  const route=a.load('app/api/auth/logout/route.ts');
  const request=originHeader=>new NextRequest(origin+'/api/auth/logout',{method:'POST',headers:{Origin:originHeader,Accept:'application/json',Cookie:'agora_session=fixture-session'}});
  assert.equal((await route.POST(request('https://foreign.example.test'))).status,403);
  assert(await a.load('lib/auth/session-store.ts').getSession('fixture-session'));
  a.db.setFailRevocation(true);
  const response=await route.POST(request(origin));
  assert.equal(response.status,503);assert.equal(response.headers.get('set-cookie'),null);
  assert.equal(response.headers.get('location'),null);
  assert.equal((await response.json()).logout_url,undefined);
 }finally{if(saved===undefined)delete process.env.AGORA_WEB_ALLOW_LOCAL_HTTP;else process.env.AGORA_WEB_ALLOW_LOCAL_HTTP=saved;}
});
test('hosted configuration rejects HTTP, credentials, path/query/hash and accepts explicit loopback development',()=>{
 const values={AGORA_WEB_AUTH_MODE:'cognito',AGORA_WEB_BASE_URL:config.webBaseUrl,AGORA_API_URL:config.apiUrl,AGORA_AUTH_COGNITO_DOMAIN:config.cognitoDomain,AGORA_AUTH_COGNITO_CLIENT_ID:'fixture',AGORA_AUTH_SESSION_TABLE:'fixture',AGORA_AUTH_COGNITO_USER_POOL_ID:'fixture'};
 const saved=Object.fromEntries([...Object.keys(values),'AGORA_WEB_ALLOW_LOCAL_HTTP'].map(k=>[k,process.env[k]]));
 try{
  Object.assign(process.env,values);delete process.env.AGORA_WEB_ALLOW_LOCAL_HTTP;
  for(const key of ['AGORA_API_URL','AGORA_AUTH_COGNITO_DOMAIN','AGORA_WEB_BASE_URL']){
   for(const value of ['http://remote.example.test','https://user:password@example.test','https://example.test/path','https://example.test?query=1','https://example.test/#fragment']){
    process.env[key]=value;assert.throws(()=>app(undefined,{realConfig:true}).load('lib/auth/config.ts').getAuthConfig(),undefined,`${key} ${value}`);
   }process.env[key]=values[key];
  }
  process.env.AGORA_WEB_BASE_URL='http://localhost:3000';process.env.AGORA_API_URL='http://127.0.0.1:19100';assert.throws(()=>app(undefined,{realConfig:true}).load('lib/auth/config.ts').getAuthConfig());
  process.env.AGORA_WEB_ALLOW_LOCAL_HTTP='true';assert.equal(app(undefined,{realConfig:true}).load('lib/auth/config.ts').getAuthConfig().apiUrl,'http://127.0.0.1:19100');
 }finally{for(const[k,v]of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});

test('BFF strips caller authority and forwards the session only to the configured API',async()=>{
 const a=app();await seed(a);for(const value of a.db.rows.values())value.AccessTokenExpiresAt=Date.now()/1000+3600;
 let forwarded;
 await withFetch(async(url,init)=>{
  if(String(url)===config.apiUrl+'/api/me')return apiFetch(url);
  forwarded={url:String(url),headers:new Headers(init.headers),redirect:init.redirect};
  return Response.json({ok:true},{headers:{'Set-Cookie':'bad=value'}});
 },async()=>{
  const r=await a.load('app/api/backend/[...path]/route.ts').POST(new NextRequest(config.webBaseUrl+'/api/backend/api/example',{method:'POST',headers:{Origin:config.webBaseUrl,'Content-Type':'application/json',Cookie:'agora_session=fixture-session',Authorization:'Bearer forged','X-Agora-Roles':'admin'},body:'{}'}),{params:Promise.resolve({path:['api','example']})});
  assert.equal(r.status,200);assert.equal(forwarded.url,config.apiUrl+'/api/example');assert.equal(forwarded.headers.get('authorization'),'Bearer old');assert.equal(forwarded.headers.get('cookie'),null);assert.equal(forwarded.headers.get('x-agora-roles'),null);assert.equal(forwarded.redirect,'manual');assert.equal(r.headers.get('set-cookie'),null);
 });
});
test('revocation never stores unknown cookie IDs and cannot be replaced by fresh-session creation',async()=>{
 const a=app(),store=a.load('lib/auth/session-store.ts');await store.deleteSession('not-a-session');assert.equal(a.db.rows.size,0);
 await seed(a);await store.deleteSession('fixture-session');const revoked=[...a.db.rows.values()][0];assert.equal(revoked.Revoked,true);assert.equal(revoked.AccessToken,undefined);assert.equal(revoked.RefreshToken,undefined);
 const expiry=revoked.ExpiresAt;await store.deleteSession('fixture-session');assert.equal([...a.db.rows.values()][0].ExpiresAt,expiry);
 await assert.rejects(seed(a),{name:'ConditionalCheckFailedException'});
});
test('parallel Web instances cannot overwrite the winning refresh version',async()=>{
 const db=database(),one=app(db),two=app(db);await seed(one);let exchanges=0;const started=barrier(),first=barrier(),second=barrier();
 await withFetch(async(url)=>{
  if(String(url).endsWith('/oauth2/token')){const order=++exchanges;if(order===2)started.resolve();await(order===1?first.promise:second.promise);return Response.json({...tokens,access_token:`winner-${order}`,token_type:'Bearer'});}return apiFetch(url);
 },async()=>{
  const p=one.load('lib/auth/session.ts').authenticatedSession(cookieRequest('fixture-session'));
  const q=two.load('lib/auth/session.ts').authenticatedSession(cookieRequest('fixture-session'));
  await started.promise;first.resolve();await p;second.resolve();await q;
  assert.equal((await one.load('lib/auth/session-store.ts').getSession('fixture-session')).accessToken,'winner-1');assert.equal(exchanges,2);
 });
});
test('old or subject-mismatched stored display names never override verified principal',async()=>{
 for(const subject of [undefined,'different-user']){
  const a=app();await seed(a);for(const value of a.db.rows.values()){value.AccessTokenExpiresAt=Date.now()/1000+3600;value.DisplayName='Forged Administrator';value.DisplayNameSubject=subject;}
  await withFetch(async url=>apiFetch(url),async()=>assert.equal((await a.load('lib/auth/session.ts').authenticatedSession(cookieRequest('fixture-session'))).displayName,principal.email));
 }
});
for(const code of [301,302,307,308]){
 test(`credential refresh rejects ${code} without a follow-up request`,async()=>{
  const a=app();await seed(a);let calls=0;
  await withFetch(async(url,init)=>{
   calls++;assert.equal(String(url),config.cognitoDomain+'/oauth2/token');assert.equal(init.redirect,'error');return new Response(null,{status:code,headers:{Location:'https://other.example.test/capture'}});
  },async()=>{
   assert.equal(await a.load('lib/auth/session.ts').authenticatedSession(cookieRequest('fixture-session')),null);assert.equal(calls,1);
  });
 });
}
test('OAuth callback retains one-use state and PKCE while disabling credential redirects',async()=>{
 const a=app(),store=a.load('lib/auth/session-store.ts');await store.putOAuthState('state',{codeVerifier:'verifier',returnTo:'/catalog/browse'},Date.now()/1000+600);
 let exchanges=0;
 await withFetch(async(url,init)=>{
  assert.equal(init.redirect,'error');
  if(String(url).endsWith('/oauth2/token')){exchanges++;const body=new URLSearchParams(init.body);assert.equal(body.get('code_verifier'),'verifier');return Response.json({...tokens,token_type:'Bearer'});}
  return apiFetch(url);
 },async()=>{
  const request=()=>new NextRequest(config.webBaseUrl+'/api/auth/callback/cognito?code=fixture&state=state',{headers:{Cookie:'agora_oauth_state=state'}});
  const route=a.load('app/api/auth/callback/cognito/route.ts');const ok=await route.GET(request());assert.equal(ok.status,307);assert.equal(ok.headers.get('location'),config.webBaseUrl+'/catalog/browse');
  const duplicate=await route.GET(request());assert(duplicate.headers.get('location').includes('expired_state'));assert.equal(exchanges,1);
 });
});
test('SRP SDK receives memory-only storage and cleanup clears it even when SDK sign-out fails',async()=>{
 const sdk=require('amazon-cognito-identity-js');let storage, persistentReads=0,failSignOut=false;
 const oldWindow=globalThis.window;Object.defineProperty(globalThis,'window',{configurable:true,value:{get localStorage(){persistentReads++;throw Error('Persistent storage forbidden');}}});
 class Pool extends sdk.CognitoUserPool {constructor(options){super(options);storage=options.Storage;assert(storage);assert.equal(this.storage,storage);}getCurrentUser(){return{signOut(){if(failSignOut)throw Error('Fixture sign-out failure');}};}}
 class User {authenticateUser(_auth,callbacks){storage.setItem('fixture.refresh','secret');callbacks.onSuccess({getAccessToken:()=>({getExpiration:()=>Date.now()/1000+3600,getJwtToken:()=> 'access'}),getIdToken:()=>({getJwtToken:()=> 'id'}),getRefreshToken:()=>({getToken:()=> 'refresh'})});}}
 try{
  const a=app(undefined,{extra:{'amazon-cognito-identity-js':{CognitoUserPool:Pool,CognitoUser:User,AuthenticationDetails:class{}}}});
  await withFetch(async()=>Response.json({cognitoUserPoolId:'us-east-1_fixture',cognitoClientId:'fixture-client'}),async()=>{
   const srp=a.load('lib/auth-srp.ts');await srp.signIn('user@example.test','fixture-password');
   // One best-effort legacy cleanup access; the real SDK uses the explicit memory adapter.
   assert.equal(persistentReads,1);assert.equal(storage.getItem('fixture.refresh'),'secret');
   failSignOut=true;await assert.rejects(srp.clearSrpCache());assert.equal(storage.getItem('fixture.refresh'),null);
  });
 }finally{if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;}
});

test('SRP removes only this client legacy persistent credentials without reading their values',async()=>{
 const sdk=require('amazon-cognito-identity-js');const keys=new Map([
  ['CognitoIdentityServiceProvider.fixture-client.user.refreshToken','old-fixture'],
  ['CognitoIdentityServiceProvider.fixture-client.user.idToken','old-fixture'],
  ['CognitoIdentityServiceProvider.fixture-client.LastAuthUser','old-user'],
  ['CognitoIdentityServiceProvider.other-client.user.refreshToken','preserve'],
  ['CognitoIdentityServiceProvider.fixture-client-suffix.user.refreshToken','preserve'],
  ['ui.sidebar.width','preserve'],
 ]);
 const savedWindow=globalThis.window;
 globalThis.window={localStorage:{get length(){return keys.size;},key(index){return [...keys.keys()][index]??null;},removeItem(key){keys.delete(key);},getItem(){throw Error('Credential values must not be read');},setItem(){throw Error('New credentials must not be persisted');}}};
 class User {authenticateUser(_auth,callbacks){callbacks.onSuccess({getAccessToken:()=>({getExpiration:()=>Date.now()/1000+3600,getJwtToken:()=> 'access'}),getIdToken:()=>({getJwtToken:()=> 'id'}),getRefreshToken:()=>({getToken:()=> 'refresh'})});}}
 try{
  const a=app(undefined,{extra:{'amazon-cognito-identity-js':{CognitoUserPool:sdk.CognitoUserPool,CognitoUser:User,AuthenticationDetails:class{}}}});
  await withFetch(async()=>Response.json({cognitoUserPoolId:'us-east-1_fixture',cognitoClientId:'fixture-client'}),async()=>a.load('lib/auth-srp.ts').signIn('user@example.test','fixture-password'));
  assert.deepEqual([...keys.keys()],['CognitoIdentityServiceProvider.other-client.user.refreshToken','CognitoIdentityServiceProvider.fixture-client-suffix.user.refreshToken','ui.sidebar.width']);
 }finally{if(savedWindow===undefined)delete globalThis.window;else globalThis.window=savedWindow;}
});

test('actual CognitoUser caches successful login and password challenge tokens only in the pool memory adapter',async()=>{
 const sdk=require('amazon-cognito-identity-js'),persistent=new Map(),users=[];
 const savedWindow=globalThis.window;
 globalThis.window={localStorage:{
  get length(){return persistent.size;},key:index=>[...persistent.keys()][index]??null,
  getItem:key=>persistent.get(key)??null,setItem:(key,value)=>persistent.set(key,value),
  removeItem:key=>persistent.delete(key),clear:()=>persistent.clear(),
 }};
 const now=Math.floor(Date.now()/1000);
 const jwt='eyJhbGciOiJub25lIn0.'+Buffer.from(JSON.stringify({iat:now,exp:now+3600,sub:'fixture-subject'})).toString('base64url')+'.fixture-unusable';
 const session=()=>new sdk.CognitoUserSession({
  IdToken:new sdk.CognitoIdToken({IdToken:jwt}),AccessToken:new sdk.CognitoAccessToken({AccessToken:jwt}),
  RefreshToken:new sdk.CognitoRefreshToken({RefreshToken:'fixture-unusable-refresh'}),
 });
 class ActualUser extends sdk.CognitoUser {
  constructor(options){super(options);users.push(this);}
  authenticateUser(_details,callbacks){
   if(this.getUsername()==='challenge@example.test'){callbacks.newPasswordRequired();return;}
   this.setSignInUserSession(session());callbacks.onSuccess(this.getSignInUserSession());
  }
  completeNewPasswordChallenge(_password,_attributes,callbacks){
   this.setSignInUserSession(session());callbacks.onSuccess(this.getSignInUserSession());
  }
  forgotPassword(callbacks){callbacks.onSuccess();}
  confirmPassword(_code,_password,callbacks){callbacks.onSuccess();}
 }
 try{
  const a=app(undefined,{extra:{'amazon-cognito-identity-js':{...sdk,CognitoUser:ActualUser}}});
  await withFetch(async()=>Response.json({cognitoUserPoolId:'us-east-1_fixture',cognitoClientId:'fixture-client'}),async()=>{
   const srp=a.load('lib/auth-srp.ts');
   assert.equal((await srp.signIn('user@example.test','fixture-password')).status,'ok');
   assert.equal(persistent.size,0,'The real SDK cacheTokens must not persist login tokens');
   assert(users[0].storage.getItem('CognitoIdentityServiceProvider.fixture-client.user@example.test.refreshToken'));
   await srp.clearSrpCache();
   assert.equal(users[0].storage.getItem('CognitoIdentityServiceProvider.fixture-client.user@example.test.refreshToken'),null);
   const challenge=await srp.signIn('challenge@example.test','fixture-password');
   assert.equal(challenge.status,'new_password_required');await challenge.complete('fixture-new-password');
   assert.equal(persistent.size,0,'The real SDK cacheTokens must not persist challenge tokens');
   await srp.requestPasswordReset('user@example.test');
   await srp.confirmPasswordReset('user@example.test','fixture-code','fixture-new-password');
   assert.equal(users.length,4);
   for(const user of users)assert.equal(user.storage,user.pool.storage,'Every directly created user shares the pool memory adapter');
   await srp.clearSrpCache();
   assert.equal(persistent.size,0);
  });
 }finally{if(savedWindow===undefined)delete globalThis.window;else globalThis.window=savedWindow;}
});
