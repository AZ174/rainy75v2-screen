// SPDX-License-Identifier: MIT
import {AppClient,FlashClient,ScreenLink} from './hid.mjs';
import {crc16,sha256,sum16,validateBuild,validateGif} from './protocol.mjs';

const $=id=>document.getElementById(id);
const screenRevision=0x4367;
const defaultFolder='link-screen';
const files={
  [defaultFolder]:[defaultFolder,'rainy75v2-ips-cat.bin','打字猫雨青中文屏幕 4367（WOBHub 兼容测试版）'],
  custom:['custom','rainy75v2-ips-cat.bin','自定义素材屏幕'],
  probe:['probe-screen','rainy75v2-ips-probe.bin','容量查询兼容版'],
  'restore-screen':['restore-screen','rainy75v2-ips-restore.bin','原厂屏幕'],
};
let plan=null,flash=null,operation=false;
const resumeKey='rainy75-screen-install-v1';
function savePlan(){
  try{sessionStorage.setItem(resumeKey,JSON.stringify({sha256:plan.sha256,
    hardwareChecked:plan.hardwareChecked,bootRequested:true,time:Date.now()}));}catch{}
}
function restorePlan(next){
  try{
    const saved=JSON.parse(sessionStorage.getItem(resumeKey));
    if(saved?.sha256===next.sha256&&saved.bootRequested===true&&
        saved.hardwareChecked===true&&Date.now()-saved.time>=0&&Date.now()-saved.time<1800000)
      return {...next,hardwareChecked:true,bootRequested:true};
  }catch{}
  return next;
}
function clearSavedPlan(){try{sessionStorage.removeItem(resumeKey);}catch{}}
const update=()=>{
  $('auto').hidden=$('target').value!==defaultFolder||operation;
  $('auto').disabled=operation||!!flash;
  $('confirm').disabled=operation;
  $('prepare').disabled=operation||!!flash;
  $('inspect').disabled=operation||!!flash;
  $('check-stock').disabled=operation||!!flash;
  $('target').disabled=operation||!!flash;
  $('enter').disabled=operation||!plan||!!flash;
  $('iap').disabled=operation||!plan||!!flash;
  $('exit-iap').disabled=operation||!!flash;
  $('flash').disabled=operation||!flash;
  $('upload').disabled=operation||!!flash;
};
function say(text){$('result').textContent=text;}
async function run(fn){
  if(operation)return;
  operation=true;update();
  try{await fn();}catch(error){say(error.message);}
  finally{operation=false;update();}
}
async function read(relative){
  const response=await fetch('../images/'+relative,{cache:'no-store'});
  if(!response.ok)throw Error('缺少安装包中的文件 '+relative);
  return response;
}
async function bytes(relative){return new Uint8Array(await (await read(relative)).arrayBuffer());}
async function manifest(folder){return (await read(folder+'/manifest.json')).json();}
async function readRegister(io,register,length){
  // WOB read-only device version request.
  const packet=Uint8Array.of(0xbe,0xe4,10,register,length,0,0,0,0,0xed);
  const checksum=sum16(packet.subarray(0,7));
  packet[7]=checksum&255;packet[8]=checksum>>>8;
  const end=length+7;
  const reply=await io.exchange(packet,p=>p[0]===0xbe&&p[1]===0xe4&&p[2]===length+10&&
    p[3]===register&&p[4]===length&&p[5]===0&&p[6]===0&&p[end+2]===0xed,2500);
  const actual=reply[end]|reply[end+1]<<8;
  if(actual!==sum16(reply.subarray(0,end))&&actual!==sum16(packet))
    throw Error('设备版本回复校验失败。');
  return Array.from(reply.subarray(7,end));
}
const baseline=io=>readRegister(io,0x44,4);

async function stockScreenVersion(io){
  // WOBHub returns [status, version low, version high] from register 0x86.
  const [status,low,high]=await readRegister(io,0x86,3);
  return status===1 ? low|(high<<8) : null;
}

const assetErrors={
  1:'屏幕无法分配文件句柄',
  2:'素材文件大小与固件不匹配',
  3:'屏幕没有剩余的 4 KiB 素材缓存空间',
  4:'读取素材文件失败',
  5:'素材校验未通过',
  6:'读取素材页面失败',
  20:'找不到 CAT.BIN',
};

async function readThemeId(app){
  let low;
  try{low=await app.queryIps(25);}
  catch(error){
    // Default screens leave the custom theme registers unimplemented (RANGE).
    if(error.status===5)return 0;
    throw error;
  }
  return (low+(await app.queryIps(26))*65536)>>>0;
}

async function selectedTheme(app,m){
  const revision=await app.queryIps(18);
  // These screens use identical default assets. Custom builds still require
  // their own revision and theme identifier.
  const compatibleDefault=[0x4365,0x4366].includes(revision) && m.themeId===undefined;
  if((revision!==screenRevision&&!compatibleDefault)||m.screenRevision!==screenRevision)
    throw Error('请先安装配套的 4367 屏幕固件。');
  const id=await readThemeId(app);
  if(id!==(m.themeId??0))
    throw Error('屏幕固件与所选素材不配套。请先安装对应的默认或自定义屏幕固件。');
}

// Stay on the native read path. In particular do not pause the cat, so
// this exercises the same routing as WOBHub on an active S1.
$('check-stock').onclick=()=>run(async()=>{
  const app=await AppClient.connect();
  let stage='原厂槽位列表';
  try{
    say('正在读取原厂屏幕信息，不会修改素材…');
    const files=await app.listFiles({diagnostic:true});
    stage='原厂查询';
    try{await app.stock(0);}
    catch(error){if(error.status!==7)throw error;} // No current file is valid.
    const slots=files.filter(f=>/^S[1-4]\.(GIF|BIN)$/i.test(f.name)).map(f=>f.name);
    say('原厂查询和文件列表读取通过。已用槽位文件 '+(slots.join('、')||'无')+
      '。未测试写入。请关闭工作台，再打开 WOBHub 测试空闲槽位。');
  }catch(error){
    say(stage+'失败。'+error.message+'。请关闭其他驱动，用数据线重新连接后重试。');
  }finally{await app.close().catch(()=>{});}
});

async function screenKind(app){
  try{
    const id=await app.queryIps(13);
    if(id===0x4341)return 'cat';
    if(id===0)return 'capacity';
  }catch(error){
    // Original L6 reports RANGE for field 13 and 0x5536 for field 0.
    // Never infer L6 from a timeout or from the 0.02 version alone.
    if(error.status===5&&await app.queryIps(0)===0x5536)return 'legacy';
    throw error;
  }
  return 'unknown';
}

$('inspect').onclick=()=>run(async()=>{
  const app=await AppClient.connect();
  try{
    const version=await baseline(app.io).catch(()=>null);
    let text=version?'设备报告的主控版本 0.'+version[2]+(version[3]?'.'+version[3]:'')+'。':'未读取到主控版本。';
    let readable=false;
    try{
      const size=await app.queryIps(14),series=await app.queryIps(15);
      readable=true;
      text+='\n屏幕 '+size+' KiB，系列 '+series+'。';
      if(size!==1024||series!==13)text+=' 此屏幕不能刷打字猫版。';
    }catch{
      text+='\n当前屏幕固件没有返回容量。';
      const stock=await stockScreenVersion(app.io).catch(()=>null);
      text+=stock===2?' 版本寄存器返回 0.02，打字猫固件也可能返回此值。请唤醒屏幕后重读。确认原厂 0.02 后可直接使用「自动安装 4367」。':
        ' 未确认屏幕版本。请检查 USB 连接并唤醒小屏。已进入升级模式时请展开「手动安装与恢复」。';
    }
    try{
      const kind=readable?await screenKind(app):'unknown';
      if(kind==='legacy')text+='\n检测到旧版 L6。要保留原厂画面并测试官网，请只刷「容量查询兼容版」。';
      if(kind==='capacity')text+='\n已装容量查询兼容版。请点「原厂通信自检（只读）」，关闭工作台后重新连接官网。';
      if(kind==='cat'){
        const state=await app.queryIps(9);
        const active=await app.queryIps(7);
        const total=await app.queryIps(10);
        text+='\n动画接管'+(active?'已启用':'等待 S1')+'，素材'+(state&1?'已校验':'待校验')+'，按键计数 '+total+'。';
        const revision=await app.queryIps(18);
        text+='\n屏幕修订 '+revision.toString(16).toUpperCase()+'。';
        if([0x4365,0x4366,screenRevision].includes(revision)){
          if(revision!==screenRevision)text+=' 安装 4367 可测试官网屏幕设置，无需重刷容量查询版。';
          else text+=' 已安装 WOBHub 兼容测试版，保留自动状态栏。';
          const error=await app.queryIps(16),pages=await app.queryIps(17);
          text+=' 素材错误码 '+error+'，素材缓存 '+pages+' 页。';
          if(error&&assetErrors[error])text+=' '+assetErrors[error]+'。';
          const free=await app.queryIps(31).catch(()=>0xffff);
          if(free!==0xffff)text+='\n素材存储剩余 '+free*4+' KiB。';
          const caps=await app.queryIps(27),mode=await app.queryIps(33);
          text+='\nCAPS '+(caps===2?'ON':caps===1?'OFF':'--')+'。';
          text+=' 键盘模式 '+(mode===1?'WIN':mode===2?'Mac':'等待配套主控')+'。';
          const transport=await app.queryIps(3);
          text+=' 连接模式 '+(['2.4G','USB','蓝牙 1','蓝牙 2','蓝牙 3'][transport]??'待读取')+'。';
          text+='\nFn＋→ 菜单指令 '+await app.queryIps(28)+' 次，菜单'+(await app.queryIps(29)?'已打开':'已关闭')+'。';
          text+=' 状态栏'+(await app.queryIps(32)?'显示':'隐藏')+'。';
          const id=await readThemeId(app);
          if(id)text+='\n自定义素材编号 '+id.toString(16).toUpperCase().padStart(8,'0')+'。';
          if(active&&(state&1)){
            const render=await app.queryIps(19),press=await app.queryIps(20);
            text+='\n最近一次画面合成 '+render+' ms。';
            if(press!==65535){
              const pixels=await app.queryIps(21),transfer=await app.queryIps(22);
              text+=' 上次按键到提交画面 '+press+' ms，首次更新 '+pixels+' 像素。';
              if(transfer!==65535)text+=' 画面传输 '+transfer+' ms。';
            }
          }
          const received=await app.queryIps(23),replaced=await app.queryIps(24);
          text+='\n按键状态消息 '+received+' 条，接收队列溢出 '+replaced+' 条。';
        }
      }
    }catch{}
    say(text);
  }finally{await app.close().catch(()=>{});}
});

$('target').onchange=()=>{
  plan=null;$('confirm').checked=false;
  const target=$('target').value;
  $('manual').open=target!==defaultFolder;
  if(target===defaultFolder||target==='custom')$('asset-profile').value=target;
  update();
};
async function loadPlan(which){
  if(!Object.hasOwn(files,which))throw Error('仅刷屏幕版不允许写入或恢复键盘主控。');
  const [folder,file,label]=files[which];
  const [bin,m]=await Promise.all([bytes(folder+'/'+file),manifest(folder)]);
  const next=await validateBuild(bin,m);
  const cat=which===defaultFolder||which==='custom';
  if(next.target!=='ips'||cat!==(next.variant==='cat-v1'))
    throw Error('固件目标与所选步骤不一致。');
  if(which===defaultFolder&&(m.screenRevision!==screenRevision||m.themeId!==undefined||
      !Number.isInteger(m.assetBytes)||m.assetBytes<=0||
      !/^[a-f0-9]{64}$/.test(m.assetSha256)||!/^[a-f0-9]{64}$/.test(m.s1Sha256)))
    throw Error('4367 屏幕镜像缺少配套素材信息，请重新解压。');
  if(which==='custom'&&!validTheme(m))
    throw Error('自定义主题缺少配套编号。请重新运行素材生成工具。');
  if(which==='probe'&&(m.protocol!=='CAT-capacity'||m.stockVersion!=='0x0002'||
      next.sha256!=='512a29905ef26364a920f043437306fa71d1a047a5f99574b49a4c889121f61d'))
    throw Error('容量查询镜像版本不符，请使用完整的 4367 安装包。');
  return {...next,label,which,bootRequested:false};
}

$('prepare').onclick=()=>run(async()=>{
  plan=null;
  plan=restorePlan(await loadPlan($('target').value));
  $('confirm').checked=false;
  say('校验通过。'+plan.label+'，'+plan.bytes.length+' 字节。'+
    (plan.bootRequested?' 已恢复本次屏幕容量核对记录，可直接连接升级设备。':
    '正常状态请进入升级模式；已经在升级模式可直接连接屏幕升级设备。'));
});

// Keep the attempt local to this tab and never infer capacity from a saved
// manual plan. Every transition is driven by a verified write or a live read.
function authorizeMode(next){
  const name=next?'屏幕升级设备 0x3078':'正常键盘 0x3075';
  const grant=$('grant'),cancel=$('cancel-auto');
  say('等待授权。请连接'+name+'，选好后将自动继续。请勿更换键盘。');
  grant.textContent='连接'+name+'并继续';
  grant.hidden=cancel.hidden=false;
  grant.disabled=cancel.disabled=false;
  let timer;
  return new Promise((resolve,reject)=>{
    cancel.onclick=()=>reject(Error('已停止等待授权。'));
    timer=setTimeout(cancel.onclick,120000);
    grant.onclick=()=>{
      clearTimeout(timer);
      grant.disabled=cancel.disabled=true;
      (next?FlashClient.connect(next):AppClient.connect()).then(resolve,reject);
    };
  }).finally(()=>{
    clearTimeout(timer);
    grant.onclick=cancel.onclick=null;
    grant.hidden=cancel.hidden=true;
  });
}

async function afterRestart(next){
  say('等待'+(next?'屏幕升级设备 0x3078':'键盘 0x3075')+'重新连接…');
  const client=await ScreenLink.reconnect(next)??await authorizeMode(next);
  try{
    await ScreenLink.assertOnly(client);
    return client;
  }catch(error){
    await client.io.close().catch(()=>{});
    throw error;
  }
}

async function readChip(app,allowProbe){
  const read=async field=>{
    try{return await app.queryIps(field);}
    catch(error){
      // A failed HID exchange, malformed ACK or explicit refusal is NOT
      // evidence of stock firmware. Only a responsive but silent IPS qualifies.
      if(error.cause?.code==='IPS_NO_REPLY')return null;
      throw error;
    }
  };
  const size=await read(14);
  if(size===null&&allowProbe){
    say('未收到容量数据，正在复核原厂版本和屏幕通信…');
    if(await stockScreenVersion(app.io)!==2)throw Error('无法确认原厂屏幕 0.02，未进入升级模式。');
    // Verify that native file commands actually reach the panel. Use two
    // different subcommands to exclude a cached response left by the driver.
    for(const sub of [10,0]){
      try{await app.stock(sub);}
      catch(error){if(error.status!==7)throw error;}
    }
    if(await read(15)===null&&await stockScreenVersion(app.io)===2)return false;
    throw Error('仅收到部分芯片信息，请唤醒屏幕后重试。');
  }
  if(size===null)throw Error('查询版重启后未返回容量。请唤醒屏幕，再点自动安装。');
  const series=await read(15);
  if(size!==1024||series!==13)
    throw Error('芯片信息不符或不完整。需要 1024 KiB、系列 13，已停止安装 4367。');
  return true;
}

$('auto').onclick=()=>run(async()=>{
  if($('target').value!==defaultFolder||flash)throw Error('自动安装仅支持默认 4367 屏幕。');
  if(!$('confirm').checked)throw Error('请先核对原装屏幕并勾选确认。');
  plan=null;
  clearSavedPlan();
  $('progress').value=0;
  let app=null,inBoot=false,writing=false,probeDone=false;
  try{
    // Start the chooser directly from the click. Load and check both images
    // before any boot request on the factory path.
    app=await AppClient.connect();
    await ScreenLink.assertOnly(app);
    say('正在校验 4367 固件并读取芯片信息，请保持 USB 连接…');
    const target=await loadPlan(defaultFolder);
    const direct=await readChip(app,true);
    async function writeScreen(next,title){
      await ScreenLink.assertOnly(app);
      say(title+' · 正在进入升级模式…');
      await app.enterIap('ips');
      app=null;
      inBoot=true;
      const client=await afterRestart(next);
      try{
        writing=true;
        await client.flash((stage,amount)=>{
          $('progress').value=amount;
          say(title+' · '+stage+' '+Math.floor(amount*100)+'% · 请勿断开 USB');
        });
        writing=inBoot=false;
      }finally{await client.io.close().catch(()=>{});}
    }
    if(!direct){
      const probe=await loadPlan('probe');
      await writeScreen(probe,'1/2 · 容量查询兼容版');
      probeDone=true;
      app=await afterRestart(null);
      say('查询版已校验，正在读取芯片容量和系列号…');
      if(await screenKind(app)!=='capacity')throw Error('未识别到刚安装的容量查询兼容版。');
      await readChip(app,false);
    }
    target.hardwareChecked=true;
    await writeScreen(target,(direct?'1/1':'2/2')+' · 4367 屏幕');
    say('4367 已写入并逐字节校验通过。'+(direct?'已跳过容量查询版。':'已自动完成容量查询。')+
      '等待重启。首次使用打字猫请在下方上传默认素材，已有配套素材可直接使用。');
  }catch(error){
    const hint=writing?'请保留 USB 连接，使用「手动安装与恢复」检查升级状态，写入未完成时请恢复原厂屏幕。':
      inBoot?'本轮尚未擦写，可在「手动安装与恢复」中退出升级模式后重试。':
      probeDone?'查询版已写入，未继续刷写 4367。':'';
    say('自动安装已停止。'+error.message+hint);
  }finally{
    if(app)await app.close().catch(()=>{});
    $('confirm').checked=false;
  }
});

$('enter').onclick=()=>run(async()=>{
  if(!plan)return;
  if(!$('confirm').checked)throw Error('请勾选已核对机型、版本和恢复包。');
  const app=await AppClient.connect();
  try{
    if(plan.target!=='ips')throw Error('仅刷屏幕版不允许写入键盘主控。');
    if(plan.which==='probe'){
      const capacity=await app.queryIps(14).catch(()=>null);
      if(capacity!==null){
        const kind=await screenKind(app);
        if(kind==='capacity')throw Error('已装容量查询兼容版，无需重刷。');
        if(kind!=='legacy')throw Error('屏幕已能报告容量，不能用查询版覆盖打字猫或未知固件。');
      }
      if(await stockScreenVersion(app.io).catch(()=>null)!==2)
        throw Error('未读取到原厂屏幕 0.02，不能安装容量查询版。');
    }
    if(plan.variant==='cat-v1'){
      let capacity,series;
      try{capacity=await app.queryIps(14);series=await app.queryIps(15);}
      catch{throw Error('无法读取屏幕容量。原厂 0.02 屏幕可先装容量查询版，再重新读取。');}
      if(capacity!==1024||series!==13)
        throw Error('屏幕信息与 Rainy75 V2 原装屏幕不匹配，无法继续安装。');
      plan.hardwareChecked=true;
    }
    clearSavedPlan();
    savePlan();
    await app.enterIap(plan.target);
    say('已请求进入'+plan.label+'的升级模式。设备重新识别后，选择升级设备。');
  }finally{await app.close().catch(()=>{});}
});

$('iap').onclick=()=>run(async()=>{
  if(!plan||!$('confirm').checked)throw Error('请先核对固件并勾选确认。');
  if(plan.variant&&!plan.hardwareChecked)
    throw Error('当前没有本次屏幕容量核对记录，尚未擦除。若屏幕已在升级模式，请先选择「容量查询兼容版」，校验、勾选后直接连接 PID 0x3078 并烧录；重启后读取容量，再安装打字猫屏幕。');
  flash=await FlashClient.connect(plan);
  say('已选中'+plan.label+'的升级设备。请保持 USB 连接，准备好后点烧录。');
});

$('exit-iap').onclick=()=>run(async()=>{
  const client=await FlashClient.connect({target:'ips',pid:0x3078});
  try{
    await client.reboot();
    clearSavedPlan();plan=null;$('confirm').checked=false;
    say('已发送屏幕重启指令。若此前仅进入升级模式、未擦除或写入，等待重启后再读取设备；若已擦写失败，请安装原厂屏幕恢复固件。');
  }finally{await client.io.close().catch(()=>{});}
});

$('flash').onclick=()=>run(async()=>{
  if(!flash||!$('confirm').checked)throw Error('请勾选确认。');
  const client=flash;
  flash=null;
  try{
    await client.flash((stage,amount)=>{
      $('progress').value=amount;
      say(plan.label+' · '+stage+' '+Math.floor(amount*100)+'%');
    });
    say(plan.label+'写入和逐字节校验通过。'+(plan.which==='probe'?
      '重启后先读取设备，再做原厂通信自检。仅使用官网可在此停止，关闭工作台并重新连接键盘。':
      '等待设备重启，然后继续下一步。'));
    plan=null;$('confirm').checked=false;
    clearSavedPlan();
  }finally{await client.io.close().catch(()=>{});}
});

async function writeAsset(app,name,data,progress){
  const crc=crc16(data),start=new Uint8Array(17);
  start.set(new TextEncoder().encode(name));
  const view=new DataView(start.buffer);
  view.setUint32(11,data.length,true);
  view.setUint16(15,crc,true);
  let paused=false,complete=false,error;
  try{
    await app.control(2);paused=true;
    await app.stock(1,0,0,0,start);
    for(let offset=0,seq=0;offset<data.length;offset+=232,seq++){
      await app.stock(2,seq&255,seq>>>8,0,data.subarray(offset,offset+232));
      progress(Math.min(1,(offset+232)/data.length));
    }
    await app.stock(3,0,0,0,[crc&255,crc>>>8]);
    complete=true;
  }catch(cause){error=cause;throw cause;}
  finally{
    if(paused){
      if(!complete)await app.stock(4).catch(()=>{});
      try{await app.control(5);}catch(cause){if(!error)throw cause;}
    }
  }
}

$('upload').onclick=()=>run(async()=>{
  if(!$('overwrite').checked)throw Error('请先确认写入打字猫素材。');
  const app=await AppClient.connect();
  try{
    if(await app.queryIps(13)!==0x4341)throw Error('屏幕尚未运行打字猫固件。');
    const folder=$('asset-profile').value==='custom'?'custom':defaultFolder;
    const [m,cat,gif]=await Promise.all([manifest(folder),bytes(folder+'/CAT.BIN'),bytes(folder+'/S1.GIF')]);
    if((folder==='custom'&&!validTheme(m))||(folder===defaultFolder&&m.themeId!==undefined)||
        cat.length!==m.assetBytes||await sha256(cat)!==m.assetSha256||await sha256(gif)!==m.s1Sha256)
      throw Error('素材校验失败，请检查所选的配套素材。');
    validateGif(gif);
    await selectedTheme(app,m);
    await writeAsset(app,'CAT     BIN',cat,amount=>{$('progress').value=amount/2;say('正在写入猫和键盘素材。');});
    await writeAsset(app,'S1      GIF',gif,amount=>{$('progress').value=.5+amount/2;say('正在写入 S1 启动画面。');});
    $('overwrite').checked=false;
    let listed;
    try{listed=await app.listFiles();}
    catch{throw Error('素材已传完，文件列表未读回。切回 S1 后点「读取设备」，检查素材校验状态。');}
    const sizes=new Map(listed.map(file=>[file.name.toUpperCase(),file.bytes]));
    if(sizes.get('CAT.BIN')!==cat.length||sizes.get('S1.GIF')!==gif.length)
      throw Error('素材已传完，设备文件大小不符。请检查存储空间和 USB 连接后重传。');
    say('素材传输完成。切到 GIF 槽位 1；如果已在 S1，切走再切回来。按几次键，再点「读取设备」核对状态。');
  }finally{await app.close().catch(()=>{});}
});

function validTheme(m){
  return m.screenRevision===screenRevision&&Number.isInteger(m.themeId)&&m.themeId>0&&m.themeId<=0xffffffff;
}
update();
manifest('custom').then(m=>{
  if(!validTheme(m))return;
  $('custom-firmware').disabled=false;
  $('custom-assets').disabled=false;
  $('custom-preview').hidden=false;
}).catch(()=>{});
