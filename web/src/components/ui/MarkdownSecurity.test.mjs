import {externalModule} from '../../../test-support/external-modules.mjs';
import assert from 'node:assert/strict';
import {readFileSync,statSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Script} from 'node:vm';
import test from 'node:test';
const dir=dirname(fileURLToPath(import.meta.url)),web=resolve(dir,'../../..'),require=createRequire(resolve(web,'package.json'));
const ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server'),{NextIntlClientProvider}=require('next-intl');
const messages = {
 en: {playground: require('./messages/en/playground.json'), common: require('./messages/en/common.json')},
 ko: {playground: require('./messages/ko/playground.json'), common: require('./messages/ko/common.json')},
};
const cache=new Map();
function load(file){
 if(cache.has(file))return cache.get(file).exports;
 const loadedModule={exports:{}};cache.set(file,loadedModule);
 const code=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const local=id=>{if(!id.startsWith('.')&&!id.startsWith('@/'))return externalModule(id);const base=id.startsWith('@/')?resolve(web,'src',id.slice(2)):resolve(dirname(file),id);const p=[base,base+'.ts',base+'.tsx'].find(x=>statSync(x,{throwIfNoEntry:false})?.isFile());assert(p);return load(p);};
 new Script(`(function(require,module,exports){${code}\n})`,{filename:file}).runInThisContext()(local,loadedModule,loadedModule.exports);return loadedModule.exports;
}
const {Markdown}=load(resolve(dir,'Markdown.tsx'));
function render(text,locale){
 return renderToStaticMarkup(React.createElement(NextIntlClientProvider,{locale,timeZone:'UTC',messages:messages[locale],onError(error){throw error;}},React.createElement(Markdown,{text})));
}
for(const locale of ['en','ko']){
 test(`hostile tool output stays text and allowed destinations require interaction (${locale})`,()=>{
  const html=render('**Tool output**\n\n<script>alert(1)</script>\n\n[Claimed trusted label](https://other.example.test/path?q=example)',locale);
  assert(!html.includes('<script>'));assert(html.includes('&lt;script&gt;'));
  assert.match(html,/<button[^>]*role="link"/);assert.match(html,/title="https:\/\/other.example.test\/path\?q=example"/);
  assert(!html.includes('href='));assert(!html.includes('<iframe'));assert(!html.includes('<img'));
 });
 test(`oversized/deep tool output stays bounded and announces its preview (${locale})`,()=>{
  const html=render('x'.repeat(131072),locale);
  assert(html.length<67000);assert(html.includes(messages[locale].playground.outputSafety.truncated));
  const deep=render('> '.repeat(100)+'<img onerror="alert(1)"/>',locale);
  assert((deep.match(/<blockquote/g)||[]).length<=12);assert(!deep.includes('<img'));
 });
}
