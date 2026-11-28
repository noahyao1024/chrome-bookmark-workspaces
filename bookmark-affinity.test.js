const test=require('node:test');
const assert=require('node:assert/strict');
const aliases=require('./alias-core.js');
const home='https://assistant.example.test/app?pli=1';
const bookmark={title:'assistant',url:home,path:'Bookmarks bar'};
const policy={id:'assistant-home',url:home};
const tabs=[{tabId:'10',windowId:'1',url:'https://assistant.example.test/app/topic-a?pli=1',title:'Travel notes'},
  {tabId:'11',windowId:'1',url:'https://assistant.example.test/app/topic-b?pli=1',title:'Research outline'}];
const targets=tabs.map((t,i)=>({entryId:policy.id,entryURL:home,url:t.url,tabId:t.tabId,windowId:t.windowId,bound:false,lastAccessed:100+i}));
const options={indexMode:true,entryPolicies:[policy],entryTargets:targets};

test('entry bookmarks expose reuse while preserving their saved copy and force-new URLs',()=>{
  const original=JSON.stringify(bookmark),rows=aliases.items([bookmark],tabs,'',true,options);
  const saved=rows.find(row=>row._source==='bookmark'),payload=JSON.parse(saved.arg);
  assert.equal(payload.url,home);assert.equal(payload.entryURL,home);assert.equal(payload.entryHint,true);assert.equal(payload.tabId,'11');
  assert.match(saved.subtitle,/已打开 2 个标签.*返回已有页面/);
  assert.equal(saved.mods.ctrl.arg,home);assert.equal(JSON.parse(saved.mods.cmd.arg).url,home);
  assert.equal(JSON.parse(saved.mods.cmd.arg).forceNew,true);assert.equal(saved.mods.cmd.subtitle,'另开收藏入口');
  assert.equal(JSON.stringify(bookmark),original);
});
test('related actions keep short saved names and put the actual page title in the subtitle',()=>{
  const rows=aliases.items([bookmark],tabs,'',true,options);
  const related=rows.filter(row=>row._source==='opened-related');assert.equal(related.length,2);
  for(const row of related) {
    const payload=JSON.parse(row.arg),tab=tabs.find(t=>t.tabId===payload.tabId);
    assert.equal(row.title,'assistant');assert.ok(row.subtitle.includes(tab.title));assert.equal(payload.url,tab.url);
    assert.equal(row.mods.ctrl.arg,tab.url);assert.equal(JSON.parse(row.mods.cmd.arg).url,tab.url);
    const exact=rows.find(x=>x._source==='opened' && JSON.parse(x.arg).tabId===tab.tabId);
    assert.equal(exact._tabKey,row._tabKey);assert.deepEqual(exact._relatedBookmarks,['assistant']);
    assert.equal(JSON.parse(exact.arg).entryId,undefined);
  }
});
test('a remembered entry target outranks a newer unbound view',()=>{
  const rows=aliases.items([bookmark],tabs,'',true,{...options,entryTargets:targets.map((t,i)=>({...t,bound:i===0}))});
  const saved=rows.find(row=>row._source==='bookmark');assert.equal(JSON.parse(saved.arg).tabId,'10');
});
test('similar hosts, invalid hints and removed favorites never gain a saved association',()=>{
  for(const bad of [{...targets[0],windowId:'other-profile'}, {...targets[0],tabId:'missing'}, {...targets[0],url:tabs[0].url+'/changed'}, {...targets[0],entryURL:home+'&authuser=1'}]) {
    const rows=aliases.items([bookmark],tabs,'',true,{...options,entryTargets:[bad]});
    assert.equal(rows.some(row=>row._relatedBookmarks?.length || row._source==='opened-related'),false);
    assert.equal(JSON.parse(rows.find(row=>row._source==='bookmark').arg).entryHint,undefined);
  }
  const rows=aliases.items([],tabs,'',true,options);
  assert.equal(rows.some(row=>row._relatedBookmarks?.length || row._source==='opened-related'),false);
});
test('specific bookmarked pages keep their exact action beside an explicit app-entry action',()=>{
  const deep={title:'Saved research',url:tabs[1].url,path:'Work'};
  const rows=aliases.items([bookmark,deep],tabs,'',true,options);
  const exact=rows.find(row=>row._source==='opened-bookmark' && JSON.parse(row.arg).url===deep.url);
  assert.equal(exact.title,deep.title);assert.equal(JSON.parse(exact.arg).entryId,undefined);
  assert.ok(rows.some(row=>row._source==='opened-related' && JSON.parse(row.arg).tabId==='11'));
});
