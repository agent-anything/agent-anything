const assert=require("node:assert/strict");
const {join}=require("node:path");
const {setTimeout:delay}=require("node:timers/promises");
const {BrowserWindow}=require("electron");

// Observe the real renderer and the reply to its own IPC. Holding an old window's
// push notifications does not hold or grant submission authority in the main process.
exports.open=async function({services,load,stale,withholdReply=false,allowReceived=false}){
  const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,
    preload:join(__dirname,"../../dist/preload/preload.cjs")}});
  const {registerHelarcIpc,HELARC_IPC_CHANNELS:k}=await load("ipc.js");
  const wc=win.webContents,handle=wc.ipc.handle.bind(wc.ipc),send=wc.send.bind(wc);
  let submitted,current,holding=false,releaseAck;
  const calls=[],ack=withholdReply?new Promise(done=>{releaseAck=done;}):null;
  wc.ipc.handle=(channel,fn)=>handle(channel,channel!==k.submitInteraction?fn:async(event,command)=>{
    const r=await fn(event,command);submitted={target:{request:command.payload.request,submissionId:command.payload.submissionId},receipt:r.receipt};
    calls.push(submitted);if(ack)await ack;return r;
  });
  wc.send=(channel,...args)=>{
    if(holding&&channel===k.snapshotUpdated){current=args;return;}
    return send(channel,...args);
  };
  async function until(label,read){
    const end=performance.now()+10000;
    do{const r=await read();if(r)return r;await delay(20);}while(performance.now()<end);
    throw Error("No rendered approval evidence: "+label);
  }
  const panel=()=>wc.executeJavaScript(`(()=>{const e=document.querySelector(".wb-request:not([hidden]) .permission-panel")
    ??document.querySelector(".permission-panel");return {header:e?.closest(".wb-request")?.querySelector("header span")?.textContent??null,
    error:e?.querySelector(".error-text")?.textContent??null,busy:e?.closest("[aria-busy]")?.getAttribute("aria-busy")??null,
    buttons:Array.from(e?.querySelectorAll(".permission-actions button")??[],
    b=>({label:b.textContent,disabled:b.disabled})),title:document.querySelector(".wb-attention-heading h2")?.textContent??null};})()`);
  try{
    registerHelarcIpc({...services,window:win});
    await win.loadFile(join(__dirname,"../../dist/renderer/index.html"));
    const original=await until("initial approval form",async()=>{const p=await panel();return (allowReceived?p.buttons.length:p.buttons.some(b=>!b.disabled))?p:null;});
    holding=stale;
    return {original,id:wc.id,panel,revealReply(){releaseAck?.();},async press(label,double=false){
      assert(!submitted);const before=await panel();assert(before.buttons.some(b=>b.label===label&&!b.disabled));
      assert(await wc.executeJavaScript(`(()=>{const b=Array.from(document.querySelectorAll(".permission-actions button"))
        .filter(b=>b.textContent===${JSON.stringify(label)}&&!b.disabled&&!b.closest("[hidden]"));if(b.length!==1)return false;b[0].click();${double?"b[0].click();":""}return true;})()`));
      await until("original renderer's submission receipt",()=>submitted);
      const after=await until("visible response or removal of original form",async()=>{
        const p=await panel();return p.error||p.header!==before.header||!p.buttons.length||ack&&p.buttons.every(b=>b.disabled)?p:null;
      });
      return {windowId:wc.id,...submitted,calls:[...calls],before,after};
    },release(){holding=false;if(current){send(k.snapshotUpdated,...current);current=null;}},close(){win.destroy();}};
  }catch(e){win.destroy();throw e;}
};
