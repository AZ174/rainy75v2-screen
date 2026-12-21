// SPDX-License-Identifier: MIT
// Offline regression tests: all device operations below use simulated transports.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {webcrypto} from 'node:crypto';
import vm from 'node:vm';
import * as protocol from '../web/protocol.mjs';
import {AppClient,FlashClient,ScreenLink,validDevice} from '../web/hid.mjs';

const root=new URL('../',import.meta.url);
const DEFAULT_ASSETS={
  cat:(await readFile(new URL('images/link-screen/CAT.BIN',root))).length,
  gif:(await readFile(new URL('images/link-screen/S1.GIF',root))).length,
};
const source=(await readFile(new URL('web/cat-install.mjs',root),'utf8'))
  .replace(/^import .* from '\.\/hid.mjs';$/m,'const {AppClient,FlashClient,ScreenLink}=dependencies;')
  .replace(/^import .* from '\.\/protocol.mjs';$/m,'const {crc16,sha256,sum16,validateBuild,validateGif}=dependencies;');

// Check real HTML as well as the simulated DOM used by the behavioral tests.
const html=await readFile(new URL('web/cat.html',root),'utf8');
for(const [,id] of source.matchAll(/\$\('([^']+)'\)/g))
  assert.ok(html.includes('id="'+id+'"'),'HTML is missing control '+id);

function storage(){
  const data=new Map();
  return {getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key)};
}
function ui({setup,corrupt,version=[0,0,66,0],capacity=1024,series=13,stock=2,revision=0x4367,themeId=0,customThemeId=0,kind='cat',stockError=0,session=storage()}={}){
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
      if(field===13){
        if(kind==='legacy')throw Object.assign(Error('RANGE'),{status:5});
        if(kind==='timeout')throw Error('timeout');
        return kind==='cat'?0x4341:kind==='capacity'?0:0x1234;
      }
      if(field===0)return 0x5536;
      if(field===18)return revision;
      if(field===25||field===26){
        if(!themeId)throw Object.assign(Error('Unsupported theme field'),{status:5});
        return field===25?themeId&65535:themeId>>>16;
      }
      return 0;
    },
    control:async op=>calls.push(['control',op]),
    stock:async (sub,a,b,c,payload)=>{
      if(sub===0){calls.push(['stock',sub]);if(stockError)throw Object.assign(Error('query failed'),{status:stockError});}
      if(sub===1)calls.push(['asset',new TextDecoder().decode(payload.subarray(0,11))]);
    },
    listFiles:async()=>{calls.push(['list']);return [
      {name:'CAT.BIN',bytes:DEFAULT_ASSETS.cat},
      {name:'S1.GIF',bytes:DEFAULT_ASSETS.gif},
    ];},
    enterIap:async target=>calls.push(['boot',target]),
    close:async()=>{calls.push(['close']);},
  };
  const deps={...protocol,
    AppClient:{connect:async()=>{calls.push(['app']);return app;}},
    FlashClient:{connect:async plan=>{
      calls.push(['iap',plan.target,plan.pid]);
      return {io:{close:async()=>{}},reboot:async()=>calls.push(['reboot']),
        flash:async()=>calls.push(['flash',plan.target])};
    }},
  };
  setup?.({app,deps});
  vm.runInNewContext(source,{
    setTimeout,clearTimeout,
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
      try{const data=await readFile(location);if(corrupt&&path.includes('/'+corrupt+'/')&&path.endsWith('.bin'))data[0]^=1;return {ok:true,json:async()=>JSON.parse(data),arrayBuffer:async()=>Uint8Array.from(data).buffer};}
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

test('the 4367 display installs and uploads its bundled default artwork',async()=>{
  const page=ui({revision:0x4367});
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
  assert.match(page.message(),/屏幕修订 4367/);
});

test('inspect displays device information',async()=>{
  const page=ui({version:[0,0,99,7]});await page.click('inspect');
  assert.match(page.message(),/0\.99\.7/);assert.match(page.message(),/屏幕修订 4367/);
});

test('capacity replacement allows L6 or stock 0.02 but protects CAT and uncertain devices',async()=>{
  for(const [options,allowed] of [[{kind:'legacy'},true],[{capacity:null},true],
      [{kind:'legacy',stock:3},false],[{kind:'cat'},false],[{kind:'capacity'},false],
      [{kind:'unknown'},false],[{kind:'timeout'},false]]){
    const page=ui(options);
    await page.choose('probe');
    await page.click('enter');
    assert.equal(page.calls.some(c=>c[0]==='boot'),allowed,JSON.stringify(options));
  }
});

test('diagnostic reads fence identical ACKs and reject malformed padding',async()=>{
  const text=new TextEncoder().encode('S4.BIN 110080\n');
  const sent=[];
  let sub=10,value=0,padding=0;
  const app=new AppClient({
    send:async packet=>{
      sub=packet[3];sent.push(sub);
      const at=packet[4];
      value=sub===10?256+text.length:text[at]|(text[at+1]||0)<<8;
    },
    exchange:async()=>{
      const p=new Uint8Array(256);
      p.set([190,228,14,132,4,0,0,sub,0,value&255,value>>8,87,3,237,padding]);
      return p;
    },
  },{pause:async()=>{}});
  assert.deepEqual(await app.listFiles({diagnostic:true}),[{name:'S4.BIN',bytes:110080}]);
  assert.equal(sent[0],11);
  assert.ok(sent.every((sub,i)=>!i||sub!==sent[i-1]));
  padding=1;
  await assert.rejects(app.listFiles({diagnostic:true}),/非零/);
});

test('native diagnostics only query and list files, even when S1 is active',async()=>{
  for(const stockError of [0,7,8]){
    const page=ui({stockError});
    await page.click('check-stock');
    assert.deepEqual(page.calls,[['app'],['list'],['stock',0],['close']]);
    assert.match(page.message(),stockError===8?/原厂查询失败/:/读取通过.*S1.GIF.*未测试写入/);
  }
});

for(const revision of [0x4365,0x4366])test(revision.toString(16)+' can reuse default assets and upgrade its screen alone',async()=>{
  const page=ui({version:[0,0,89,0],revision});
  await page.click('inspect');
  assert.match(page.message(),/屏幕修订 436[56].*安装 4367/);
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

test('the 4367 artwork uploads to the default screen and rejects a different theme or revision',async()=>{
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

test('custom 4367 assets require the matching nonzero theme ID',async()=>{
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

test('the bundled S1 marker keeps its display dimensions and reserved palette',async()=>{
  const gif=await readFile(new URL('images/link-screen/S1.GIF',root));
  protocol.validateGif(gif);
  assert.deepEqual([...gif.subarray(13+250*3,13+254*3)],[255,0,255,0,255,0,255,255,0,0,0,255]);
});

test('all shipped firmware and artwork hashes match their manifests',async()=>{
  for(const [folder,name] of [['link-screen','rainy75v2-ips-cat.bin'],['probe-screen','rainy75v2-ips-probe.bin'],['restore-screen','rainy75v2-ips-restore.bin']]){
    const {manifest,plan}=await image(folder,name);assert.equal(plan.target,'ips');
    if(folder==='link-screen'){
      assert.equal(manifest.screenRevision,0x4367);
      for(const [name,hash] of [['CAT.BIN',manifest.assetSha256],['S1.GIF',manifest.s1Sha256]])
        assert.equal(await protocol.sha256(await readFile(new URL('images/link-screen/'+name,root))),hash);
    }
  }
});

test('capacity image only patches the original IPS dispatch call and uses stock padding',async()=>{
  const {bytes,manifest}=await image('probe-screen','rainy75v2-ips-probe.bin');
  const factory=await readFile(new URL('factory/ips-0.02.bin',root));
  const offset=0x805b5b8-0x8004000;
  assert.deepEqual(manifest.patches,[{fileOffset:offset,bytes:4}]);
  assert.equal(bytes.length,0x80000-0x4000);
  assert.deepEqual(bytes.subarray(0,offset),new Uint8Array(factory.subarray(0,offset)));
  assert.deepEqual(bytes.subarray(offset+4,factory.length),new Uint8Array(factory.subarray(offset+4)));
});

test('4367 places Chinese menu code after the factory image',async()=>{
  const {bytes,manifest}=await image('link-screen','rainy75v2-ips-cat.bin');
  assert.equal(manifest.screenRevision,0x4367);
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

test('screen flash simulation writes and verifies every byte of the actual 4367 image',async()=>{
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

// The chooser is mocked, but image bytes, manifests and the installer's
// decision logic are real. No browser HID API or hardware is used.
function installation({factory=true,readError,probeKind=0,size=1024,series=13,failProbe=false,
                       needsGrant=false,partial=false,ambiguous=false,...options}={}){
  let probed=false,requests=0;
  const steps=[];
  const page=ui({...options,setup({app,deps}){
    app.io.close=app.close;
    app.queryIps=async field=>{
      steps.push(field);
      if(factory&&!probed){
        if(readError)throw Error('transport failure');
        if(partial&&field===15)return series;
        throw Object.assign(Error('unsupported'),{cause:{code:'IPS_NO_REPLY'}});
      }
      return ({13:probeKind,14:size,15:series})[field];
    };
    const flashDevice=async plan=>{
      assert.equal(plan.target,'ips');
      assert.equal(plan.pid,0x3078);
      assert.equal(plan.hardwareChecked,true);
      assert.equal(plan.bytes.length,plan.which==='probe'?507904:540672);
      return {io:{close:async()=>{}},flash:async progress=>{
        steps.push(plan.which);
        progress('校验',1);
        if(plan.which==='probe'){
          if(failProbe)throw Error('probe verification failed');
          probed=true;
        }
      }};
    };
    deps.FlashClient.connect=flashDevice;
    deps.ScreenLink={
      assertOnly:async()=>{if(ambiguous)throw Error('multiple devices');},
      reconnect:async plan=>{
        if(needsGrant&&requests++===0)return null;
        return plan?flashDevice(plan):app;
      },
    };
  }});
  page.get('confirm').checked=true;
  return {...page,steps};
}

test('stock 0.02: one action verifies the probe, reconnects and checks live capacity before 4367',async()=>{
  const p=installation();
  await p.click('auto');
  assert.deepEqual(p.steps,[14,15,'probe',13,14,15,'link-screen']);
  assert.deepEqual(p.calls.filter(c=>c[0]==='boot'),[['boot','ips'],['boot','ips']]);
  assert.equal(p.get('confirm').checked,false);
  assert.match(p.message(),/4367 已写入.*自动完成容量查询/);
  assert.ok(!p.calls.some(c=>c[0]==='asset'));
});

test('an existing capacity reader skips the probe and requires live confirmation',async()=>{
  const p=installation({factory:false});
  p.get('confirm').checked=false;
  await p.click('auto');
  assert.deepEqual(p.calls,[]);
  p.get('confirm').checked=true;
  await p.click('auto');
  assert.deepEqual(p.steps,[14,15,'link-screen']);
  assert.match(p.message(),/跳过/);
});

test('automatic installation never guesses on uncertain devices or uses a stale capacity record',async()=>{
  for(const options of [{factory:false,size:512},{factory:false,series:12},{stock:3},{partial:true},
                        {ambiguous:true},{readError:true},{stockError:8},{corrupt:'probe-screen'},
                        {corrupt:'link-screen'}]){
    const p=installation(options);
    await p.click('auto');
    assert.match(p.message(),/已停止/);
    assert.ok(!p.calls.some(c=>c[0]==='boot'),JSON.stringify(options));
    assert.ok(!p.steps.includes('link-screen'));
  }
});

test('no second flash after probe failure, unexpected renderer or incompatible chip',async()=>{
  for(const options of [{failProbe:true},{probeKind:0x4341},{size:512},{series:9}]){
    const p=installation(options);
    await p.click('auto');
    assert.equal(p.calls.filter(c=>c[0]==='boot').length,1);
    assert.ok(p.steps.includes('probe'));
    assert.ok(!p.steps.includes('link-screen'));
    assert.match(p.message(),/已停止/);
  }
});

test('a missing WebHID grant pauses the active step until a user click or cancellation',async()=>{
  for(const choice of ['grant','cancel-auto']){
    const p=installation({needsGrant:true});
    const pending=p.click('auto');
    for(let i=0;i<100&&!p.get('grant').onclick;i++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(p.get('target').disabled,true);
    assert.equal(p.get('grant').hidden,false);
    assert.deepEqual(p.steps,[14,15]);
    await p.click(choice);
    await pending;
    assert.equal(p.get('grant').hidden,true);
    assert.equal(p.get('target').disabled,false);
    if(choice==='grant')assert.match(p.message(),/4367 已写入/);
    else{
      assert.match(p.message(),/停止等待授权/);
      assert.deepEqual(p.steps,[14,15]);
    }
  }
});

test('only an answered but unsupported IPS request is eligible for the stock fallback',async()=>{
  let time=0;
  const client=new AppClient({send:async()=>{}},{now:()=>time,pause:async()=>{time+=8000;}});
  client.ack=async()=>({sub:13,status:255,value:0});
  await assert.rejects(client.queryIps(14),e=>e.cause.code==='IPS_NO_REPLY');
  client.ack=async()=>{throw Error('USB timeout');};
  await assert.rejects(client.queryIps(14),e=>e.cause.code!=='IPS_NO_REPLY');
  client.ack=async()=>({sub:13,status:5,value:14});
  await assert.rejects(client.queryIps(14),e=>e.status===5&&!e.cause.code);
});

test('reconnection requires a single expected display interface and excludes the controller bootloader',async()=>{
  const normal=device(0x3075),iap=device(),controller=device(0x3079);
  normal.collections[0].inputReports[0].items[0].reportCount=256;
  for(const d of [normal,iap])d.open=async()=>{d.opened=true;};
  const plan={target:'ips',pid:0x3078},quick={attempts:2,pause:async()=>{}};
  class MockLink extends ScreenLink{
    static async devices(){return this.list;}
  }
  MockLink.list=[controller];
  assert.equal(await MockLink.reconnect(plan,quick),null);
  await assert.rejects(MockLink.reconnect({target:'main',pid:0x3079},quick));
  MockLink.list=[normal,iap];
  await assert.rejects(MockLink.reconnect(plan,quick),/多个/);
  MockLink.list=[normal];
  assert.equal(await MockLink.reconnect(plan,quick),null);
  const app=await MockLink.reconnect(null,quick);
  assert.ok(app instanceof AppClient);
  await MockLink.assertOnly(app);
  MockLink.list=[iap];
  await assert.rejects(MockLink.assertOnly(app));
  const flash=await MockLink.reconnect(plan,quick);
  assert.ok(flash instanceof FlashClient);
  assert.equal(flash.plan,plan);
});
