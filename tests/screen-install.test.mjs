// SPDX-License-Identifier: MIT
// Offline regression tests: all device operations below use simulated transports.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {webcrypto} from 'node:crypto';
import vm from 'node:vm';
import * as protocol from '../web/protocol.mjs';
import {AppClient,FlashClient,validDevice} from '../web/hid.mjs';

const root=new URL('../',import.meta.url);
const DEFAULT_ASSETS={
  cat:(await readFile(new URL('images/link-screen/CAT.BIN',root))).length,
  gif:(await readFile(new URL('images/link-screen/S1.GIF',root))).length,
};
const source=(await readFile(new URL('web/cat-install.mjs',root),'utf8'))
  .replace(/^import .* from '\.\/hid.mjs';$/m,'const {AppClient,FlashClient}=dependencies;')
  .replace(/^import .* from '\.\/protocol.mjs';$/m,'const {crc16,sha256,sum16,validateBuild,validateGif}=dependencies;');

// Check real HTML as well as the simulated DOM used by the behavioral tests.
const html=await readFile(new URL('web/cat.html',root),'utf8');
for(const [,id] of source.matchAll(/\$\('([^']+)'\)/g))
  assert.ok(html.includes('id="'+id+'"'),'HTML is missing control '+id);

function storage(){
  const data=new Map();
  return {getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key)};
}
function ui({version=[0,0,66,0],capacity=1024,series=13,stock=2,revision=0x4366,themeId=0,customThemeId=0,session=storage()}={}){
  const nodes=new Map(),calls=[];
  const get=id=>{
    if(!nodes.has(id))nodes.set(id,{value:['target','asset-profile'].includes(id)?'link-screen':'',checked:false,disabled:false,textContent:'',hidden:true});
    return nodes.get(id);
  };
  const app={
    io:{exchange:async(packet,match)=>{
      calls.push(['register',packet[3]]);
      if(packet[3]===0x44&&version===null)throw Error('version unavailable');
      const data=packet[3]===0x44?version:[1,stock&255,stock>>>8];
      const reply=new Uint8Array(256),end=data.length+7;
      reply.set([0xbe,0xe4,data.length+10,packet[3],data.length,0,0,...data]);
      const crc=protocol.sum16(reply.subarray(0,end));
      reply.set([crc&255,crc>>>8,0xed],end);
      assert.ok(match(reply));return reply;
    }},
    queryIps:async field=>{
      calls.push(['query',field]);
      if(field===14){if(capacity===null)throw Error('no capacity');return capacity;}
      if(field===15)return series;
      if(field===13)return 0x4341;
      if(field===18)return revision;
      if(field===25||field===26){
        if(!themeId)throw Object.assign(Error('Unsupported theme field'),{status:5});
        return field===25?themeId&65535:themeId>>>16;
      }
      return 0;
    },
    control:async op=>calls.push(['control',op]),
    stock:async (sub,a,b,c,payload)=>{
      if(sub===1)calls.push(['asset',new TextDecoder().decode(payload.subarray(0,11))]);
    },
    listFiles:async()=>[
      {name:'CAT.BIN',bytes:DEFAULT_ASSETS.cat},
      {name:'S1.GIF',bytes:DEFAULT_ASSETS.gif},
    ],
    enterIap:async target=>calls.push(['boot',target]),
    close:async()=>{},
  };
  const deps={...protocol,
    AppClient:{connect:async()=>{calls.push(['app']);return app;}},
    FlashClient:{connect:async plan=>{
      calls.push(['iap',plan.target,plan.pid]);
      return {io:{close:async()=>{}},reboot:async()=>calls.push(['reboot']),
        flash:async()=>calls.push(['flash',plan.target])};
    }},
  };
  vm.runInNewContext(source,{
    dependencies:deps,document:{getElementById:get},
    sessionStorage:session,Uint8Array,DataView,TextEncoder,TextDecoder,Date,Map,Set,
    fetch:async path=>{
      if(customThemeId&&path.startsWith('../images/custom/')){
        if(path.endsWith('/manifest.json')){
          const meta=JSON.parse(await readFile(new URL('images/link-screen/manifest.json',root),'utf8'));
          return {ok:true,json:async()=>({...meta,themeId:customThemeId})};
        }
        path=path.replace('/images/custom/','/images/link-screen/');
      }
      const location=new URL(path.replace(/^\.\.\//,''),root);
      try{const data=await readFile(location);return {ok:true,json:async()=>JSON.parse(data),arrayBuffer:async()=>Uint8Array.from(data).buffer};}
      catch{return {ok:false};}
    },
  });
  return {get,calls,session,
    choose:async target=>{get('target').value=target;get('target').onchange();await get('prepare').onclick();get('confirm').checked=true;},
    click:id=>get(id).onclick(),message:()=>get('result').textContent,
  };
}

test('screen installation uses the display transport',async()=>{
  for(const version of [[0,0,64,0],[0,0,66,0],[0,0,99,7],null]){
    const page=ui({version});await page.choose('link-screen');await page.click('enter');
    assert.ok(page.calls.some(c=>c[0]==='boot'&&c[1]==='ips'));
    assert.ok(!page.calls.some(c=>c[0]==='register'&&c[1]===0x44),'installation must use the display transport');
    await page.click('iap');await page.click('flash');
    assert.ok(page.calls.some(c=>c[0]==='flash'&&c[1]==='ips'));
  }
});

test('the 4366 display installs and uploads its bundled default artwork',async()=>{
  const page=ui({revision:0x4366});
  await page.choose('link-screen');
  assert.match(page.message(),/校验通过/);
  assert.equal(page.get('asset-profile').value,'link-screen');
  await page.click('enter');
  await page.click('iap');
  await page.click('flash');
  assert.deepEqual(page.calls.filter(c=>['boot','iap','flash'].includes(c[0])),
    [['boot','ips'],['iap','ips',0x3078],['flash','ips']]);
  page.get('overwrite').checked=true;
  await page.click('upload');
  assert.match(page.message(),/素材传输完成/);
  await page.click('inspect');
  assert.match(page.message(),/屏幕修订 4366/);
});

test('inspect displays device information',async()=>{
  const page=ui({version:[0,0,99,7]});await page.click('inspect');
  assert.match(page.message(),/0\.99\.7/);assert.match(page.message(),/屏幕修订 4366/);
});

test('4365 can reuse default assets and upgrade its screen alone',async()=>{
  const page=ui({version:[0,0,89,0],revision:0x4365});
  await page.click('inspect');
  assert.match(page.message(),/屏幕修订 4365.*安装 4366/);
  assert.doesNotMatch(page.message(),/已读取到原厂屏幕/);
  await page.choose('link-screen');
  await page.click('enter');
  await page.click('iap');
  await page.click('flash');
  assert.deepEqual(page.calls.filter(c=>['boot','iap','flash','asset'].includes(c[0])),
    [['boot','ips'],['iap','ips',0x3078],['flash','ips']]);
  page.get('overwrite').checked=true;
  await page.click('upload');
  assert.match(page.message(),/素材传输完成/);
});

test('the 4366 artwork uploads to the default screen and rejects a different theme or revision',async()=>{
  const page=ui();
  page.get('overwrite').checked=true;
  await page.click('upload');
  assert.deepEqual(page.calls.filter(c=>c[0]==='asset'),[['asset','CAT     BIN'],['asset','S1      GIF']]);
  assert.match(page.message(),/素材传输完成/);
  for(const config of [{revision:0x4363},{themeId:0x12345678}]){
    const mismatch=ui(config);
    mismatch.get('overwrite').checked=true;
    await mismatch.click('upload');
    assert.match(mismatch.message(),/请先安装|不配套/);
    assert.ok(!mismatch.calls.some(c=>c[0]==='asset'));
  }
});

test('custom 4366 assets require the matching nonzero theme ID',async()=>{
  const customThemeId=0x12340000;
  const page=ui({customThemeId,themeId:customThemeId});
  await page.choose('custom');
  assert.match(page.message(),/校验通过/);
  assert.equal(page.get('asset-profile').value,'custom');
  page.get('overwrite').checked=true;
  await page.click('upload');
  assert.match(page.message(),/素材传输完成/);
  const mismatch=ui({customThemeId});
  mismatch.get('asset-profile').value='custom';
  mismatch.get('overwrite').checked=true;
  await mismatch.click('upload');
  assert.match(mismatch.message(),/不配套/);
  assert.ok(!mismatch.calls.some(c=>c[0]==='asset'));
});

test('a page reload preserves the checked plan for the same screen image',async()=>{
  const page=ui();await page.choose('link-screen');await page.click('enter');
  const reloaded=ui({session:page.session});await reloaded.choose('link-screen');
  assert.match(reloaded.message(),/已恢复/);await reloaded.click('iap');
  assert.ok(reloaded.calls.some(c=>c[0]==='iap'));
  assert.ok(!reloaded.calls.some(c=>c[0]==='app'));
});

test('expired or mismatched records cannot bypass screen capacity checks',async()=>{
  for(const saved of [
    {sha256:'wrong',hardwareChecked:true,bootRequested:true,time:Date.now()},
    {sha256:'9c306bd7830e61754fc0f06520614d41e96e1f5bff86bd791490008515a07111',hardwareChecked:true,bootRequested:true,time:Date.now()-1800001},
  ]){
    const session=storage();session.setItem('rainy75-screen-install-v1',JSON.stringify(saved));
    const page=ui({session});await page.choose('link-screen');await page.click('iap');
    assert.match(page.message(),/容量核对记录/);assert.ok(!page.calls.some(c=>c[0]==='iap'));
  }
});

test('already in IAP: probe and factory recovery can connect without an app device',async()=>{
  for(const target of ['probe','restore-screen']){
    const page=ui();await page.choose(target);assert.equal(page.get('iap').disabled,false);
    await page.click('iap');await page.click('flash');
    assert.ok(!page.calls.some(c=>c[0]==='app'));
    assert.ok(page.calls.some(c=>c[0]==='iap'&&c[2]===0x3078));
  }
});

test('unverified or mismatched screen capacity blocks the extended image before boot',async()=>{
  for(const config of [{capacity:null},{capacity:512},{series:12}]){
    const page=ui(config);await page.choose('link-screen');await page.click('enter');
    assert.ok(!page.calls.some(c=>c[0]==='boot'));
    await page.click('iap');assert.ok(!page.calls.some(c=>c[0]==='iap'));
  }
});

test('main firmware choices are rejected and normal exit sends no flash operation',async()=>{
  const page=ui();await page.choose('main');assert.match(page.message(),/不允许/);
  assert.equal(page.get('enter').disabled,true);
  await page.click('exit-iap');assert.ok(page.calls.some(c=>c[0]==='reboot'));
  assert.ok(!page.calls.some(c=>c[0]==='flash'));
});

test('disconnecting immediately after entering IAP does not report a boot failure',async()=>{
  const packets=[];
  const app=new AppClient({send:async data=>packets.push(Array.from(data)),close:async()=>{throw Error('device disconnected');}});
  await app.enterIap('ips');
  assert.deepEqual(packets,[[0xbe,0xfc,5,0,0xed]]);
});

function device(pid=0x3078){
  const report={reportId:0,items:[{reportSize:8,reportCount:64}]};
  return {vendorId:0x36b0,productId:pid,collections:[{usagePage:0xff60,usage:0x61,outputReports:[report],inputReports:[report]}]};
}
async function image(folder,name){
  const bytes=Uint8Array.from(await readFile(new URL('images/'+folder+'/'+name,root)));
  const manifest=JSON.parse(await readFile(new URL('images/'+folder+'/manifest.json',root),'utf8'));
  return {bytes,manifest,plan:await protocol.validateBuild(bytes,manifest)};
}

test('all shipped firmware and artwork hashes match their manifests',async()=>{
  for(const [folder,name] of [['link-screen','rainy75v2-ips-cat.bin'],['probe-screen','rainy75v2-ips-probe.bin'],['restore-screen','rainy75v2-ips-restore.bin']]){
    const {manifest,plan}=await image(folder,name);assert.equal(plan.target,'ips');
    if(folder==='link-screen'){
      assert.equal(manifest.screenRevision,0x4366);
      for(const [name,hash] of [['CAT.BIN',manifest.assetSha256],['S1.GIF',manifest.s1Sha256]])
        assert.equal(await protocol.sha256(await readFile(new URL('images/link-screen/'+name,root))),hash);
    }
  }
});

test('4366 places Chinese menu code after the factory image',async()=>{
  const {bytes,manifest}=await image('link-screen','rainy75v2-ips-cat.bin');
  assert.equal(manifest.screenRevision,0x4366);
  const factory=await readFile(new URL('factory/ips-0.02.bin',root));
  const menu=manifest.menuCodeStart-0x08000000-manifest.applicationBase;
  const code=manifest.codeStart-0x08000000-manifest.applicationBase;
  assert.equal(menu,(factory.length+3)&~3);
  assert.ok(bytes.subarray(menu,code).some(n=>n!==0xff));
  assert.ok(bytes.subarray(factory.length,menu).every(n=>n===0xff));
  for(let i=0;i<factory.length;++i){
    if(manifest.patches.some(({fileOffset,bytes:n})=>i>=fileOffset&&i<fileOffset+n))continue;
    if(factory[i]!==bytes[i])assert.fail('unexpected modification at '+i.toString(16));
  }
});

test('screen flash simulation writes and verifies every byte of the actual 4366 image',async()=>{
  const {bytes,plan}=await image('link-screen','rainy75v2-ips-cat.bin');plan.hardwareChecked=true;
  const writes=[],verify=[],events=[];
  const io={device:device(),exchange:async packet=>{
    events.push(packet[0]);
    if(packet[0]===0x80&&packet[1])writes.push(Buffer.from(packet.subarray(2)));
    if(packet[0]===0x82)verify.push(Uint8Array.from(packet));
    return new Uint8Array(64);
  },send:async packet=>events.push(packet[0]),close:async()=>{}};
  assert.ok(validDevice(io.device,0x3078,64));
  await new FlashClient(io,plan,{pause:async()=>{}}).flash();
  assert.deepEqual(Buffer.concat(writes),Buffer.from(bytes));
  for(const packet of verify){
    const off=new DataView(packet.buffer).getUint32(2,true)-plan.base;
    assert.deepEqual(packet.subarray(6),bytes.subarray(off,off+56));
  }
  assert.equal(verify.length,Math.ceil(bytes.length/56));
  assert.equal(events[0],0x81);assert.equal(events.at(-1),0x83);
});

test('corruption, a missing hardware check, and main IAP are rejected before erase',async()=>{
  const {bytes,manifest,plan}=await image('link-screen','rainy75v2-ips-cat.bin');
  const damaged=bytes.slice();damaged[100]^=1;
  await assert.rejects(protocol.validateBuild(damaged,manifest),/SHA-256/);
  await assert.rejects(protocol.validateBuild(bytes,{...manifest,target:'main'}));
  let writes=0;
  await assert.rejects(new FlashClient({device:device(),send:async()=>writes++,exchange:async()=>writes++},plan).flash(),/未擦除/);
  await assert.rejects(FlashClient.connect({target:'main',pid:0x3079}),/不允许/);
  assert.equal(writes,0);
});
