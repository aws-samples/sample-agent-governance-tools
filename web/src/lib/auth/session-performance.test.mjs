import {externalModule} from '../../../test-support/external-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync,statSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Script} from 'node:vm';
const dir=dirname(fileURLToPath(import.meta.url));const web=resolve(dir,'../../..');const require=createRequire(resolve(web,'package.json'));const ts=require('typescript');
function fixture() {
 let reads=0,deletes=0;const modules=new Map();
 function load(file){
  if(modules.has(file))return modules.get(file).exports;
  const m={exports:{}};modules.set(file,m);
  const code=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  function local(id){
   if(id==='server-only')return {};
   if(id==='./config')return {getAuthConfig:()=>({apiUrl:'https://api.example.invalid'})};
   if(id==='./session-store')return {getSession:async key=>{reads++;return key==='deleted'?null:{accessToken:key==='other'?'other-token':'fixture-token',accessTokenExpiresAt:Date.now()/1000+3600,expiresAt:Date.now()/1000+3600,displayName:'Test'};},deleteSession:async()=>{deletes++;},putSession:async()=>{throw Error('Unexpected write');}};
   if(!id.startsWith('.')&&!id.startsWith('@/'))return externalModule(id);
   const base=id.startsWith('@/')?resolve(web,'src',id.slice(2)):resolve(dirname(file),id);
   return load([base,base+'.ts'].find(x=>statSync(x,{throwIfNoEntry:false})?.isFile()));
  }
  new Script(`(function(require,module,exports){${code}\n})`,{filename:file}).runInThisContext()(local,m,m.exports);return m.exports;
 }
 return {session:load(resolve(dir,'session.ts')).authenticatedSession,counts:()=>({reads,deletes})};
}
const request=id=>({cookies:{get:()=>({value:id})}});
test('concurrent admin reads share in-flight principal verification but every session is checked',async()=>{
 const f=fixture();const saved=globalThis.fetch;let calls=0;let release;const pending=new Promise(r=>release=r);
 globalThis.fetch=async()=>{calls++;await pending;return Response.json({principal_id:'user',roles:['admin'],can:{},email:'test@example.invalid',team:'',source:'cognito'});};
 try{
  const work=Array.from({length:8},()=>f.session(request('same')));
  await new Promise(setImmediate);
  assert.equal(await f.session(request('deleted')),null);
  assert.equal(f.counts().reads,9);
  assert.equal(calls,1);
  release();await Promise.all(work);
  await f.session(request('same'));assert.equal(calls,2,'no settled principal cache');
  await f.session(request('other'));assert.equal(calls,3,'other tokens are isolated');
 }finally{release();globalThis.fetch=saved;}
});
test('rejected principal verifications are never cached or converted into access',async()=>{
 const f=fixture();const saved=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;return new Response('',{status:403});};
 try {assert.equal(await f.session(request('same')),null);assert.equal(await f.session(request('same')),null);assert.equal(calls,2);assert.equal(f.counts().deletes,2);}
 finally{globalThis.fetch=saved;}
});
