import test from 'node:test';
import assert from 'node:assert/strict';
import {createEntryReuse,withinScope} from './entry-reuse.mjs';
import {activate} from './native-activate.mjs';

const rule={id:'assistant-home',url:'https://assistant.example.test/app?pli=1',scope:{origin:'https://assistant.example.test',pathPrefix:'/app/',queryKeys:['pli','hl'],allowFragment:false}};
const entry={version:1,url:rule.url,entryId:rule.id,entryURL:rule.url};
function fixture() {
  const tabs=[{id:10,windowId:1,url:'https://assistant.example.test/app/topic-a?pli=1',lastAccessed:100,groupId:-1},
    {id:11,windowId:1,url:'https://assistant.example.test/app/topic-b?pli=1',lastAccessed:200,groupId:-1}];
  let creates=0;
  const api={tabs:{query:async()=>tabs.map(t=>({...t})),get:async id=>{const tab=tabs.find(t=>t.id===id);if(!tab)throw Error('closed');return {...tab};},
    update:async(id,p)=>({...tabs.find(t=>t.id===id),...p}),create:async p=>{creates++;return {id:12,...p};}},
    windows:{get:async()=>({id:1,type:'normal',focused:true}),getLastFocused:async()=>({id:1,type:'normal',focused:true})}};
  return {tabs,api,entries:createEntryReuse(api,[rule]),creates:()=>creates};
}
test('app namespaces exclude account selectors, other accounts, sharing links and unrelated sites',()=>{
  assert.equal(withinScope(rule,'https://assistant.example.test/app/topic?pli=1&hl=en'),true);
  for(const url of ['https://assistant.example.test/app/topic?authuser=1','https://assistant.example.test/u/1/app/topic',
    'https://assistant.example.test/share/topic','https://assistant.example.test/app/topic#account=1','http://assistant.example.test/app/topic',
    'https://assistant.example.test.evil/app/topic','https://www.google.com/search?q=assistant'])assert.equal(withinScope(rule,url),false,url);
});
test('returning through a favorite hint repeatedly reuses an existing conversation',async()=>{
  const f=fixture();for(let i=0;i<4;i++) {
    const r=await activate(f.api,{...entry,tabId:'11',windowId:'1',entryHint:true},{entries:f.entries});
    assert.equal(r.kind,'focused');assert.equal(r.tabId,'11');
  }
  assert.equal(f.creates(),0);
});
test('stale favorite hints re-resolve safely while precise selected-page actions stay strict',async()=>{
  const f=fixture();f.tabs.splice(1,1);
  const result=await activate(f.api,{...entry,tabId:'11',entryHint:true},{entries:f.entries});
  assert.equal(result.kind,'focused');assert.equal(result.tabId,'10');assert.equal(f.creates(),0);
  const precise=await activate(f.api,{...entry,url:'https://assistant.example.test/app/topic-b?pli=1',tabId:'11',entryHint:true},{entries:f.entries});
  assert.equal(precise.kind,'failed');assert.equal(f.creates(),0);
});
test('a stale hint cannot guess among multiple unbound targets or override account restrictions',async()=>{
  const f=fixture();let result=await activate(f.api,{...entry,tabId:'999',entryHint:true},{entries:f.entries});
  assert.equal(result.reason,'ambiguous_entry');assert.equal(f.creates(),0);
  f.tabs.forEach(t=>{t.url+='&authuser=1';});
  result=await activate(f.api,{...entry,tabId:'10',entryHint:true},{entries:f.entries});
  assert.equal(result.reason,'entry_scope_constraints');assert.equal(f.creates(),0);
});
test('explicit force-new still opens the exact saved entry URL',async()=>{
  const f=fixture(),r=await activate(f.api,{...entry,tabId:'11',entryHint:true,forceNew:true},{entries:f.entries});
  assert.equal(r.kind,'opened');assert.equal(r.requestedURL,rule.url);assert.equal(f.creates(),1);
});

test('cached favorite hints respect the latest selection while explicit page choices can change it',async()=>{
  const f=fixture();
  const oldHint={...entry,tabId:'11',entryHint:true};
  assert.equal((await activate(f.api,oldHint,{entries:f.entries})).tabId,'11');
  assert.equal((await activate(f.api,{...entry,url:f.tabs[0].url,tabId:'10'},{entries:f.entries})).tabId,'10');
  const reused=await activate(f.api,oldHint,{entries:f.entries});
  assert.equal(reused.tabId,'10');assert.equal(reused.matchType,'entry-bound');
  assert.equal((await activate(f.api,{...entry,url:f.tabs[1].url,tabId:'11'},{entries:f.entries})).tabId,'11');
  assert.equal(f.creates(),0);
});
