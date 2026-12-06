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
function ui({version=[0,0,66,0],capacity=1024,series=13,stock=2,session=storage()}={}){
  const nodes=new Map(),calls=[];
  const get=id=>{
    if(!nodes.has(id))nodes.set(id,{value:id==='target'?'screen':'',checked:false,disabled:false,textContent:'',hidden:true});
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
      return 0;
    },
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
    dependencies:deps,document:{body:{dataset:{install:'portable',screenOnly:'true'}},getElementById:get},
    sessionStorage:session,Uint8Array,DataView,TextEncoder,TextDecoder,Date,Map,Set,
    fetch:async path=>{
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
    const page=ui({version});await page.choose('screen');await page.click('enter');
    assert.ok(page.calls.some(c=>c[0]==='boot'&&c[1]==='ips'));
    assert.ok(!page.calls.some(c=>c[0]==='register'&&c[1]===0x44),'installation must use the display transport');
    await page.click('iap');await page.click('flash');
    assert.ok(page.calls.some(c=>c[0]==='flash'&&c[1]==='ips'));
  }
});

test('inspect displays device information',async()=>{
  const page=ui({version:[0,0,99,7]});await page.click('inspect');
  assert.match(page.message(),/0\.99\.7/);assert.match(page.message(),/本包仅更新屏幕/);
});

test('a page reload preserves the checked plan for the same screen image',async()=>{
  const page=ui();await page.choose('screen');await page.click('enter');
  const reloaded=ui({session:page.session});await reloaded.choose('screen');
  assert.match(reloaded.message(),/已恢复/);await reloaded.click('iap');
  assert.ok(reloaded.calls.some(c=>c[0]==='iap'));
  assert.ok(!reloaded.calls.some(c=>c[0]==='app'));
});

test('expired or mismatched records cannot bypass screen capacity checks',async()=>{
  for(const saved of [
    {sha256:'wrong',hardwareChecked:true,bootRequested:true,time:Date.now()},
    {sha256:'38d27af61311f7eef782b0b6eb511f15b1f5ca61c3d50489dc026520563a1302',hardwareChecked:true,bootRequested:true,time:Date.now()-1800001},
  ]){
    const session=storage();session.setItem('rainy75-screen-install-v1',JSON.stringify(saved));
    const page=ui({session});await page.choose('screen');await page.click('iap');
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
    const page=ui(config);await page.choose('screen');await page.click('enter');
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
  for(const [folder,name] of [['screen','rainy75v2-ips-cat.bin'],['probe-screen','rainy75v2-ips-probe.bin'],['restore-screen','rainy75v2-ips-restore.bin']]){
    const {manifest,plan}=await image(folder,name);assert.equal(plan.target,'ips');
    if(folder==='screen'){
      for(const [name,hash] of [['CAT.BIN',manifest.assetSha256],['S1.GIF',manifest.s1Sha256]])
        assert.equal(await protocol.sha256(await readFile(new URL('images/screen/'+name,root))),hash);
    }
  }
});

test('screen flash simulation writes and verifies every byte of the actual 4358 image',async()=>{
  const {bytes,plan}=await image('screen','rainy75v2-ips-cat.bin');plan.hardwareChecked=true;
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
  const {bytes,manifest,plan}=await image('screen','rainy75v2-ips-cat.bin');
  const damaged=bytes.slice();damaged[100]^=1;
  await assert.rejects(protocol.validateBuild(damaged,manifest),/SHA-256/);
  await assert.rejects(protocol.validateBuild(bytes,{...manifest,target:'main'}));
  let writes=0;
  await assert.rejects(new FlashClient({device:device(),send:async()=>writes++,exchange:async()=>writes++},plan).flash(),/未擦除/);
  await assert.rejects(FlashClient.connect({target:'main',pid:0x3079}),/不允许/);
  assert.equal(writes,0);
});
