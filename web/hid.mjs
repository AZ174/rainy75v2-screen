// SPDX-License-Identifier: MIT
import {VID,APP_PID,ACK_READ,parseAck,command,frame,TARGETS} from './protocol.mjs';
export const wait=ms=>new Promise(r=>setTimeout(r,ms));
function abortIfRequested(signal){if(signal?.aborted){const error=new Error('显示传输已取消');error.name='AbortError';throw error;}}
export function reportLength(reports,length){return reports?.some(r=>r.reportId===0&&r.items.reduce((n,i)=>n+i.reportSize*i.reportCount,0)/8===length);}
export function validDevice(device,pid,length){return device?.vendorId===VID&&device.productId===pid&&device.collections?.some(c=>c.usagePage===0xff60&&c.usage===0x61&&reportLength(c.outputReports,length)&&reportLength(c.inputReports,length));}
export class HidIO{
 constructor(device,length){this.device=device;this.length=length;this.pending=false;}
 static async choose(pid,length){
  if(!globalThis.navigator?.hid)throw Error('请用支持 WebHID 的桌面 Chrome / Edge，并通过 localhost 或 HTTPS 打开');
  const list=await navigator.hid.requestDevice({filters:[{vendorId:VID,productId:pid,usagePage:0xff60,usage:0x61}]});const d=list.find(d=>validDevice(d,pid,length));if(!d)throw Error('设备型号或 HID 描述符不匹配');
  if(!d.opened)await d.open();return new HidIO(d,length);
 }
 async send(bytes){if(bytes.length>this.length)throw Error('Report too large');const p=new Uint8Array(this.length);p.set(bytes);await this.device.sendReport(0,p);}
 async exchange(bytes,match,timeout=2500,minLength=this.length,{signal}={}){
  if(this.pending)throw Error('Another exchange is pending');this.pending=true;let handler,timer,onAbort,sending;
  try{
   abortIfRequested(signal);
   const reply=new Promise((resolve,reject)=>{
    handler=e=>{if(e.reportId!==0||e.data.byteLength<minLength||e.data.byteLength>this.length)return;const p=new Uint8Array(e.data.buffer,e.data.byteOffset,e.data.byteLength);if(match(p))resolve(new Uint8Array(p));};
    this.device.addEventListener('inputreport',handler);timer=setTimeout(()=>reject(Error('设备应答超时')),timeout);
    if(signal){onAbort=()=>{try{abortIfRequested(signal);}catch(e){reject(e);}};signal.addEventListener('abort',onAbort,{once:true});}
   });
   sending=this.send(bytes);const [,result]=await Promise.all([sending,reply]);return result;
  }finally{clearTimeout(timer);if(onAbort)signal.removeEventListener('abort',onAbort);if(handler)this.device.removeEventListener('inputreport',handler);if(sending)await sending.catch(()=>{});this.pending=false;}
 }
 async close(){if(this.device.opened)await this.device.close();}
}
export class AppClient{
 constructor(io,{pause=wait,now=Date.now}={}){this.io=io;this.pause=pause;this.now=now;this.seq=Date.now()&65535;}
 static async connect(){return new AppClient(await HidIO.choose(APP_PID,256));}
 async close(){await this.io.close();}
 async ack({signal}={}){return parseAck(await this.io.exchange(ACK_READ,p=>p[0]===0xbe&&p[1]===0xe4&&p[3]===0x84,2500,undefined,{signal}));}
 async sendAwait(packet,accept,timeout=8000,pollMs=15,{signal,retryMs=0}={}){
  abortIfRequested(signal);
  await this.io.send(packet);const start=this.now();let last,lastSent=start;
  while(this.now()-start<timeout){abortIfRequested(signal);last=await this.ack({signal});abortIfRequested(signal);if(accept(last))return last;if(retryMs&&this.now()-lastSent>=retryMs){await this.io.send(packet);lastSent=this.now();}await this.pause(pollMs);}
  throw Error('指令应答超时：'+JSON.stringify(last));
 }
 async request(op,id=0,payload=[],test=a=>a.status===1&&a.value===id,{pollMs=15,signal,retryMs=0}={}){
  if(!Number.isInteger(pollMs)||pollMs<2||pollMs>100)throw Error('无效查询间隔');
  if(retryMs&&(![22,23,26,29].includes(op)||!Number.isInteger(retryMs)||retryMs<100||retryMs>1000))throw Error('仅允许显示查询或幂等界面设置重试');
  const pending={op,id,startedAt:Date.now()};this.currentRequest=pending;let outcome='done';
  return this.sendAwait(command(op,id,payload),a=>{
   if(a.sub!==13)return false;if(test(a))return true;
   if(a.value===id&&a.status>=2&&a.status<=7)throw Object.assign(Error('设备拒绝指令，状态 '+a.status),{status:a.status});return false;
  },8000,pollMs,{signal,retryMs}).catch(e=>{outcome=e.name==='AbortError'?'cancelled':'error';if(e.name==='AbortError')throw e;throw Object.assign(new Error('OP'+op+' / ID'+id+'：'+e.message),{status:e.status,cause:e});}).finally(()=>{const elapsedMs=Date.now()-pending.startedAt;if(elapsedMs>=200)this.lastSlowRequest={...pending,elapsedMs,outcome};if(this.currentRequest===pending)this.currentRequest=null;});
 }
 async queryIps(f){return (await this.request(11,f,[],a=>a.status===0xb0+f)).value;}
 async listFiles(){
  const word=async(sub,offset=0)=>{
   await this.io.send(frame(sub,offset));await this.pause(40);
   const start=this.now();
   while(this.now()-start<4000){const a=await this.ack();if(a.sub===sub&&a.status!==255){if(a.status!==0)throw Object.assign(Error('素材列表读取失败，状态 '+a.status),{status:a.status});return a.value;}await this.pause(20);}
   throw Error('素材列表读取超时，请退出其他驱动和后台后重新连接');
  };
  const header=await word(10),length=header&255,count=header>>>8,bytes=[];
  for(let at=0;at<length;at+=2){const v=await word(11,at);bytes.push(v&255);if(at+1<length)bytes.push(v>>>8);}
  const text=new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(bytes)).trim();
  const rows=text?text.split(/\r?\n/).map(row=>{const m=/^([A-Za-z0-9_.-]+)\s+(\d+)$/.exec(row);if(!m)throw Error('素材列表格式不完整，未写入文件');return{name:m[1],bytes:Number(m[2])};}):[];
  if(rows.length!==count||new Set(rows.map(row=>row.name.toUpperCase())).size!==count)throw Error('素材列表不完整，未写入文件');
  return rows;
 }
 async control(op){const id=++this.seq&65535;for(let i=0;;i++)try{return await this.request(op,id);}catch(e){if(e.status!==2||i>=30)throw e;await this.pause(50);}}
 async stock(sub,a=0,b=0,c=0,payload=[],{pollMs=15}={}){
  return this.sendAwait(frame(sub,a,b,c,payload),ack=>{
   if(ack.sub!==sub||ack.status===255)return false;if(sub===2&&ack.value!==(a|b<<8))return false;
   if(ack.status!==0&&!(sub===1&&ack.status===6)){
    const error=Object.assign(Error(ack.status===4?'素材存储空间不足（状态 4）':'素材指令返回状态 '+ack.status),{status:ack.status,assetCommand:sub});
    // The native begin-upload space error includes available KiB.
    if(sub===1&&ack.status===4)error.freeBytes=ack.value*1024;
    throw error;
   }
   return true;
  },8000,pollMs);
 }
 async enterIap(target){const t=TARGETS[target];if(!t)throw Error('Unknown target');await this.io.send(new Uint8Array(t.boot));await this.close().catch(()=>{});}
}
// WCH IAP transaction protocol shared by the supplied flasher and both workbenches.
// Each caller validates its own firmware target and bootloader before invoking it.
export async function flashWch(io,{bytes,base},{pause=wait,progress=()=>{}}={}){
  const ok=async(p,timeout=5000)=>{
    const reply=await io.exchange(p,()=>true,timeout,2);
    if(reply.length<2||reply[0]||reply[1])throw Error('烧录应答失败：'+reply[0]+','+reply[1]);
  };
  const erase=new Uint8Array(6);erase[0]=0x81;new DataView(erase.buffer).setUint32(2,base,true);
  progress('擦除',0);
  try{await ok(erase,20000);}catch(e){throw Error('擦除阶段：'+e.message+'；设备可能仍在升级模式，未确认擦除结果。');}
  await pause(1200);
  for(let off=0;off<bytes.length;off+=62){
    const n=Math.min(62,bytes.length-off),p=new Uint8Array(n+2);
    p.set([0x80,n]);p.set(bytes.subarray(off,off+n),2);
    await ok(p);progress('写入',(off+n)/bytes.length);
  }
  await ok(new Uint8Array([0x80,0]));
  const verify=async off=>{
    const p=new Uint8Array(62);p.set([0x82,56]);
    new DataView(p.buffer).setUint32(2,base+off,true);
    p.set(bytes.subarray(off,off+56),6);
    await ok(p);
  };
  let off=0;
  for(;off+56<=bytes.length;off+=56){await verify(off);progress('校验',(off+56)/bytes.length);}
  if(off<bytes.length)await verify(bytes.length-56);
  await io.send(new Uint8Array([0x83,0]));
  await io.close().catch(()=>{});progress('完成',1);
}

export class FlashClient{
 constructor(io,plan,{pause=wait}={}){this.io=io;this.plan=plan;this.pause=pause;}
 static async connect(plan){
  if(plan?.target!=='ips'||plan.pid!==TARGETS.ips.pid)throw Error('仅刷屏幕版不允许连接键盘主控升级设备');
  return new FlashClient(await HidIO.choose(plan.pid,64),plan);
 }
 async reboot(){
  if(!validDevice(this.io.device,TARGETS.ips.pid,64))throw Error('屏幕升级设备不匹配');
  await this.io.send(new Uint8Array([0x83,0]));
 }
 async flash(progress=()=>{}){
  const {base,pid}=this.plan;if(!validDevice(this.io.device,pid,64))throw Error('目标错误，未擦除');
  if(this.plan.target!=='ips'||pid!==TARGETS.ips.pid||base!==TARGETS.ips.base)throw Error('仅刷屏幕版目标错误，未擦除');
  if(this.plan.variant&&!this.plan.hardwareChecked)throw Error('请先读取并核对屏幕芯片信息，未擦除');
  await flashWch(this.io,this.plan,{pause:this.pause,progress});
 }
}
