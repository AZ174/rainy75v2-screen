// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {BASE,MAIN_PID,flashMain,read090,verifyImage} from '../web/main-090.mjs';
import {sha256,sum16} from '../web/protocol.mjs';

const read=path=>readFile(new URL('../'+path,import.meta.url));
const factory=new Uint8Array(await read('factory/main-0.90.bin'));
const linkManifest=JSON.parse(await read('images/main-090-link/manifest.json'));
const linkBinary=new Uint8Array(await read('images/main-090-link/rainy75v2-main-090-link.bin'));

test('the 0.90 connection menu image preserves the vendor payload outside four known hooks',async()=>{
  const bytes=linkBinary,meta=linkManifest;
  const original=await verifyImage(factory,null);
  assert.equal(original.bytes.length,0x4b400);
  assert.equal(meta.screenRevision,JSON.parse(await read('images/link-screen/manifest.json')).screenRevision);
  const end=0x4d800;
  const patchedOffsets=meta.patches.map(({fileOffset,bytes})=>[fileOffset,bytes]);
  assert.deepEqual(patchedOffsets,[[0x1ac,4],[0x3940,8],[0xc18e,8],[0x2530c,8]]);
  const plan=await verifyImage(bytes,meta);
  assert.equal(plan.kind,'link');
  assert.equal(plan.base+plan.bytes.length,end);
  for(let i=0;i<factory.length;++i){
    if(patchedOffsets.some(([offset,size])=>i>=offset&&i<offset+size))continue;
    if(factory[i]!==plan.bytes[i])assert.fail('unexpected modification at '+i.toString(16));
  }
  const codeEnd=factory.length+meta.codeBytes;
  assert.ok(codeEnd<plan.bytes.length);
  assert.ok(plan.bytes.subarray(codeEnd).every(value=>value===0xff));
  const broken=bytes.slice();broken[0]^=1;
  await assert.rejects(verifyImage(broken,meta),/不匹配/);
  await assert.rejects(verifyImage(broken,{...meta,sha256:await sha256(broken)}),/不匹配/);
  await assert.rejects(verifyImage(bytes,{...meta,codeStart:0x4d1ac}),/不匹配/);
  await assert.rejects(verifyImage(bytes,{...meta,iapPid:0x3078}),/不匹配/);
  await assert.rejects(verifyImage(bytes,{...meta,format:'rainy75v2-main/090-obsolete'}),/不匹配/);
  await assert.rejects(verifyImage(bytes,{...meta,screenRevision:0x4363}),/不匹配/);
  await assert.rejects(verifyImage(bytes,{...meta,stockRelease:'20261124-1'}),/不匹配/);
  await assert.rejects(verifyImage(bytes,{...meta,stockVersion:'0.71'}),/不匹配/);
  await assert.rejects(verifyImage(factory.subarray(1),null),/校验失败/);
});

test('the keyboard application version check only accepts 0.90',async()=>{
  const device=version=>({exchange:async(request,match)=>{
    assert.equal(request[3],0x44);
    const response=new Uint8Array(256);
    response.set([0xbe,0xe4,14,0x44,4,0,0,0,0,version,0,0,0,0xed]);
    const checksum=sum16(response.subarray(0,11));
    response.set([checksum&255,checksum>>>8],11);
    assert.ok(match(response));
    return response;
  }});
  await read090(device(90));
  for(const revision of [71,89,91]){
    await assert.rejects(read090(device(revision)),/需要.*0\.90/);
  }
});

for(const kind of ['stock','link'])test(kind+' IAP isolates the main controller and verifies every byte',async()=>{
  const plan=kind==='stock'?await verifyImage(factory,null):await verifyImage(linkBinary.slice(),linkManifest);
  assert.equal(plan.kind,kind);
  assert.equal(plan.bytes.length%512,0);
  if(kind==='stock'){
    assert.deepEqual(plan.bytes.subarray(0,factory.length),factory);
    assert.ok(plan.bytes.subarray(factory.length).every(x=>x===255));
  }
  const report={reportId:0,items:[{reportCount:64,reportSize:8}]};
  const device=pid=>({vendorId:0x36b0,productId:pid,collections:[
    {usagePage:0xff60,usage:0x61,inputReports:[report],outputReports:[report]},
  ]});
  const events=[],writes=[],verification=[];
  const io={device:device(MAIN_PID),exchange:async packet=>{
    events.push(packet[0]);
    if(packet[0]===0x81)assert.equal(new DataView(packet.buffer).getUint32(2,true),BASE);
    if(packet[0]===0x80&&packet[1])writes.push(Buffer.from(packet.subarray(2)));
    if(packet[0]===0x82)verification.push(Uint8Array.from(packet));
    return new Uint8Array(64);
  },send:async packet=>events.push(packet[0]),close:async()=>{}};
  for(const pid of [0x3078,0x3070,0x3075]){
    await assert.rejects(flashMain({...io,device:device(pid)},plan),/未发送擦除/);
  }
  await assert.rejects(flashMain(io,{...plan}),/未发送擦除/);
  plan.bytes[0]^=1;
  await assert.rejects(flashMain(io,plan),/未发送擦除/);
  plan.bytes[0]^=1;
  assert.equal(events.length,0);
  await flashMain(io,plan,{pause:async()=>{}});
  assert.deepEqual(Buffer.concat(writes),Buffer.from(plan.bytes));
  assert.equal(events[0],0x81);
  assert.equal(events.at(-1),0x83);
  for(const packet of verification){
    const offset=new DataView(packet.buffer).getUint32(2,true)-BASE;
    assert.deepEqual(packet.subarray(6),plan.bytes.subarray(offset,offset+56));
  }
  const last=verification.at(-1);
  assert.equal(new DataView(last.buffer).getUint32(2,true)+56,BASE+plan.bytes.length);
});
