// SPDX-License-Identifier: MIT
import {APP_PID,sha256,sum16} from './protocol.mjs';
import {HidIO,flashWch,validDevice} from './hid.mjs';

export const MAIN_PID=0x3079, BASE=0x2000;
const STOCK_BYTES=293008, PADDED_BYTES=293376;
const STOCK_SHA='c9ecade81300d083e3a067498e67401dd323668b76c26450ad23f758394ccbd4';
const connectionImage={
  dir:'main-071-link',file:'rainy75v2-main-071-link.bin',
  format:'rainy75v2-main/071-link-v1',revision:0x4365,bytes:0x48000,
};

export async function verifyImage(bytes,manifest){
  const checksum=await sha256(bytes);
  if(manifest===null){
    if(bytes.length!==STOCK_BYTES||checksum!==STOCK_SHA)throw Error('原厂 0.71 镜像校验失败。');
    const padded=new Uint8Array(PADDED_BYTES);padded.fill(0xff);padded.set(bytes);
    return {kind:'stock',base:BASE,bytes:padded};
  }
  const profile=connectionImage;
  if(manifest?.format!==profile.format||manifest.target!=='main'||
     manifest.stockVersion!=='0.71'||manifest.stockSha256!==STOCK_SHA||
     manifest.appPid!==APP_PID||manifest.iapPid!==MAIN_PID||manifest.applicationBase!==BASE||
     manifest.applicationEnd!==BASE+profile.bytes||manifest.screenRevision!==profile.revision||
     bytes.length!==profile.bytes||manifest.bytes!==profile.bytes||manifest.sha256!==checksum)
    throw Error('主控 0.71 镜像和清单不匹配。');
  return {kind:'link',base:BASE,bytes};
}

export async function read071(io){
  const head=Uint8Array.of(0xbe,0xe4,10,0x44,4,0,0);
  const request=Uint8Array.of(...head,sum16(head)&255,sum16(head)>>>8,0xed);
  const p=await io.exchange(request,data=>
    data[0]===0xbe&&data[1]===0xe4&&data[2]===14&&data[3]===0x44&&data[4]===4&&
    data[5]===0&&data[6]===0&&data[13]===0xed);
  const checksum=p[11]|p[12]<<8;
  if(checksum!==sum16(p.subarray(0,11))&&checksum!==sum16(request))throw Error('主控版本回复校验失败。');
  if(p[7]!==0||p[8]!==0||p[9]!==71||p[10]!==0)throw Error('此工作台需要原厂 0.71 版本的 Rainy75 V2 主控。');
}

export async function flashMain(io,plan,options){
  const kind=plan?.kind;
  const expected=kind==='stock'?PADDED_BYTES:kind==='link'?connectionImage.bytes:0;
  if(!expected||!validDevice(io.device,MAIN_PID,64)||plan.base!==BASE||plan.bytes?.length!==expected)
    throw Error('设备或镜像不匹配，未发送擦除指令。');
  return flashWch(io,plan,options);
}

async function load(path){
  const response=await fetch(path,{cache:'no-store'});
  if(!response.ok)throw Error('便携包内缺少 '+path);
  return response;
}

function page(){
  const $=id=>document.getElementById(id);
  let current=null,boot=null,entered=false,busy=false;
  const note=message=>{$('message').textContent=message;};
  function render(){
    $('image').disabled=busy||!!boot;
    $('prepare').disabled=busy||!!boot;
    $('read-version').disabled=busy||!!boot;
    $('enter').disabled=busy||!current||!!boot||entered||!$('confirm').checked;
    $('boot').disabled=busy||!current||!!boot||!$('confirm').checked||!(entered||current.kind==='stock');
    $('flash').disabled=busy||!boot||!$('confirm').checked;
  }
  async function run(action){
    if(busy)return;
    busy=true;render();
    try{await action();}catch(e){note(e.message);}
    finally{busy=false;render();}
  }
  $('confirm').onchange=render;
  $('image').onchange=()=>{current=null;$('confirm').checked=false;render();};
  $('prepare').onclick=()=>run(async()=>{
    current=null;
    const kind=$('image').value;
    if(kind!=='stock'&&kind!=='link')throw Error('请选择主控镜像。');
    const profile=kind==='link'?connectionImage:null;
    const folder=profile?'../images/'+profile.dir+'/':null;
    const path=profile?folder+profile.file:'../factory/main-0.71.bin';
    const [file,manifest]=await Promise.all([
      load(path).then(r=>r.arrayBuffer()),
      profile?load(folder+'manifest.json').then(r=>r.json()):null,
    ]);
    current=await verifyImage(new Uint8Array(file),manifest);
    note('镜像校验通过。核对设备后单独连接主控升级设备。');
  });
  $('read-version').onclick=()=>run(async()=>{
    const io=await HidIO.choose(APP_PID,256);
    try{await read071(io);note('有线键盘主控报告版本 0.71。');}
    finally{await io.close().catch(()=>{});}
  });
  $('enter').onclick=()=>run(async()=>{
    if(!current||!$('confirm').checked||entered||boot)return;
    const io=await HidIO.choose(APP_PID,256);
    try{
      await read071(io);
      await io.send(Uint8Array.of(0xbe,0xfc,4,0xed));
      entered=true;
      note('已请求进入主控升级模式。请连接 PID 0x3079。');
    }finally{await io.close().catch(()=>{});}
  });
  $('boot').onclick=()=>run(async()=>{
    if(!current||!$('confirm').checked||boot||!(entered||current.kind==='stock'))return;
    boot=await HidIO.choose(MAIN_PID,64);
    entered=true;
    note('已连接主控升级设备。请保持数据线连接。');
  });
  $('flash').onclick=()=>run(async()=>{
    if(!current||!boot||!$('confirm').checked)return;
    const io=boot;boot=null;
    const plan=current;
    try{
      await flashMain(io,plan,{progress:(stage,fraction)=>{
        $('progress').value=stage==='擦除'?0:stage==='写入'?.05+.75*fraction:stage==='校验'?.8+.2*fraction:1;
        note(stage+' '+Math.round(fraction*100)+'%');
      }});
      entered=false;$('confirm').checked=false;
      note('主控镜像已写入并读回校验。请等待键盘重新连接。');
    }catch(e){
      throw Error(e.message+'。保持连接，若设备仍在升级模式，可选择原厂 0.71 恢复。');
    }finally{await io.close().catch(()=>{});}
  });
  render();
}

if(typeof document!=='undefined')page();
