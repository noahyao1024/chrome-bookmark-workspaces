import test from 'node:test';
import assert from 'node:assert/strict';
import {createSearchIndex, flattenTree, packSearchIndexFrames} from './search-index.mjs';
const url='https://example.test/view?a=1#panel';
const tree=[{id:'0',title:'',children:[{id:'1',title:'Bookmarks bar',children:[{id:'2',title:'Work',children:[{id:'3',title:'Dashboard',url}]}]}]}];
function event() {const listeners=[];return {addListener:f=>listeners.push(f),removeListener:()=>{},fire:(...a)=>listeners.forEach(f=>f(...a))};}
test('native bookmarks preserve Work paths, aliases, exact URLs and live IDs',async()=>{
  assert.deepEqual(flattenTree(tree),[{id:'3',title:'Dashboard',url,path:'Work'}]);
  const values=[],api={bookmarks:{getTree:async()=>tree},tabs:{},windows:{getAll:async()=>[
    {id:7,tabs:[{id:10,index:0,url,title:'Live'}]},{id:8,incognito:true,tabs:[{id:11,index:0,url:'https://secret.test'}]}
  ]}};
  const index=createSearchIndex(api,{targets:async()=>[]},{profile:'Default',entries:[]},v=>values.push(v));
  try {
    await index.configure([{url,title:'alias'}]);
    const last=values.at(-1);assert.equal(last.profile,'Default');assert.equal(last.items.length,1);
    assert.deepEqual(JSON.parse(last.items[0].arg),{version:1,url,windowId:'7',tabId:'10',tabIndex:1});
    assert.ok(last.items[0].match.includes('alias'));assert.match(last.items[0].subtitle,/Work/);
  } finally {index.stop();}
});
test('tab and bookmark events rebuild results without a new search invocation',async()=>{
  let title='Old';const updates=event(),changed=event(),values=[];
  const api={bookmarks:{getTree:async()=>tree,onChanged:changed},tabs:{onUpdated:updates},
    windows:{getAll:async()=>[{id:7,tabs:[{id:10,index:0,url,title}]}]}};
  const index=createSearchIndex(api,{targets:async()=>[]},{profile:'Default',entries:[]},v=>values.push(v));
  try {
    await index.configure([]);title='New';updates.fire(10,{title});await index.refresh();
    assert.match(values.at(-1).items[0].match,/new/);
    api.bookmarks.getTree=async()=>[{id:'0',children:[]}];changed.fire();await index.refresh();
    assert.equal(values.at(-1).items[0]._source,'opened');assert.equal(values.at(-1).items[0].title,'New');
  } finally {index.stop();}
});

test('activation refreshes the preferred existing entry without waiting for the repair timer',async()=>{
  const home='https://assistant.example.test/app',activated=event(),values=[];
  const books=[{id:'0',children:[{id:'1',title:'Bookmarks bar',children:[{id:'2',title:'assistant',url:home}]}]}];
  const tabs=[{id:10,index:0,url:home+'/a',title:'First',lastAccessed:100},{id:11,index:1,url:home+'/b',title:'Second',lastAccessed:200}];
  const api={bookmarks:{getTree:async()=>books},tabs:{onActivated:activated},windows:{getAll:async()=>[{id:7,tabs}]}};
  const entries={targets:async()=>tabs.map(t=>({entryId:'assistant',entryURL:home,url:t.url,tabId:String(t.id),windowId:'7',lastAccessed:t.lastAccessed}))};
  const index=createSearchIndex(api,entries,{profile:'Default',entries:[{id:'assistant',url:home}]},value=>values.push(value));
  const preferred=()=>JSON.parse(values.at(-1).items.find(row=>row._source==='bookmark').arg).tabId;
  try {await index.configure([]);assert.equal(preferred(),'11');tabs[0].lastAccessed=300;activated.fire({tabId:10,windowId:7});await index.refresh();assert.equal(preferred(),'10');}
  finally {index.stop();}
});

test('large search indexes split into bounded UTF-8 chunks while small ones stay single-frame',()=>{
  const small={profile:'Default',generatedAt:1,items:[{title:'A',url}]};
  assert.equal(packSearchIndexFrames(small).length,1);
  assert.equal(packSearchIndexFrames(small)[0].type,'search_index');
  const large={profile:'Default',generatedAt:2,items:Array.from({length:5000},(_,i)=>({
    title:`中文报表 ${i}`,subtitle:'书签 · Work',match:`中文报表 ${i}`,
    arg:JSON.stringify({version:1,url:`https://example.test/reports/${i}?region=sg&view=summary&pad=${'x'.repeat(200)}`})
  }))};
  const frames=packSearchIndexFrames(large);
  assert.ok(frames.length>1);
  const enc=new TextEncoder();
  const reassembled=[];
  for(let i=0;i<frames.length;i++){
    const f=frames[i];
    assert.equal(f.type,'search_index_chunk');assert.equal(f.seq,i);assert.equal(f.total,frames.length);
    assert.ok(enc.encode(JSON.stringify(f)).length<=512*1024);
    reassembled.push(...f.items);
  }
  assert.equal(reassembled.length,5000);
  assert.equal(frames[0].meta.profile,'Default');
});
