import assert from 'node:assert/strict';
import test from 'node:test';
import {uploadMcpFolder} from './mcp.ts';

test('MCP file uploads use bounded concurrency and finalize only after all succeed',async()=>{
 const previous=globalThis.fetch;let active=0,peak=0,completed=0,finalized=false;
 const files=Array.from({length:12},(_,i)=>({path:`file${i}.py`,content:'test'}));
 globalThis.fetch=async (input,init)=>{
  const url=String(input);
  if(url.endsWith('/deploy/init'))return Response.json({asset_id:'asset',version:'1',upload_id:'upload',urls:Object.fromEntries(files.map(f=>[f.path,'https://upload.example.test/'+f.path]))});
  if(url.startsWith('https://upload.example.test/')){active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,15));active--;completed++;return new Response(null,{status:200});}
  if(url.endsWith('/deploy/finalize')){assert.equal(completed,12);finalized=true;return Response.json({asset_id:'asset',version:'1'});}
  throw new Error('Unexpected request '+url);
 };
 try {await uploadMcpFolder((key)=>key,{name:'sample',files},'owner');assert(finalized);assert(peak>1 && peak<=4,`peak=${peak}`);}
 finally{globalThis.fetch=previous;}
});

test('failed file upload prevents finalize',async()=>{
 const previous=globalThis.fetch;let finalized=false;
 globalThis.fetch=async input=>{
  const url=String(input);
  if(url.endsWith('/deploy/init'))return Response.json({asset_id:'asset',version:'1',upload_id:'upload',urls:{'a.py':'https://upload.example.test/a.py'}});
  if(url.startsWith('https://upload.example.test/'))return new Response(null,{status:500});
  finalized=true;return Response.json({});
 };
 try {await assert.rejects(uploadMcpFolder(key=>key,{name:'sample',files:[{path:'a.py',content:'a'}]},'owner'));assert.equal(finalized,false);}
 finally{globalThis.fetch=previous;}
});
