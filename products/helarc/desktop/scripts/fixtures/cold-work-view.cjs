const assert=require("node:assert/strict");
const {readFile,writeFile}=require("node:fs/promises");
const {join}=require("node:path");
const {setTimeout:delay}=require("node:timers/promises");
const {BrowserWindow}=require("electron");

exports.access=async ({viewMode,directory,load,store})=>{
  assert(["frozen","other","owner"].includes(viewMode));
  const {openHelarcLocalReplyIdentity}=await load("run/HelarcLocalReplyIdentity.js");
  const {ElectronSafeStorageCredentialCipher}=await load("provider/ElectronSafeStorageCredentialCipher.js");
  const actorId=await openHelarcLocalReplyIdentity(viewMode==="other"?join(directory,"another-profile"):directory,new ElectronSafeStorageCredentialCipher());
  return {actorId,permits:viewMode==="frozen"?async()=>false:store.permitsOriginalReply.bind(store)};
};
exports.observe=async ({viewMode,directory,load,store,services,viewAccess})=>{
  const read=async name=>JSON.parse(await readFile(join(directory,name),"utf8"));
  const seed=await read("original-process.json"),original=await read("cold-original-item.json");
  const before=await store.readRunControl(seed.root),prior=seed.admissions;
  assert.equal(before.commitId,seed.durableHead);assert(prior.includes(seed.root));assert.notEqual(process.pid,seed.host);
  const {controller}=services;assert((await controller.openThread(seed.threadId)).ok);
  const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,
    preload:join(__dirname,"../../dist/preload/preload.cjs")}});
  try{
    (await load("ipc.js")).registerHelarcIpc({...services,window:win});
    await win.loadFile(join(__dirname,"../../dist/renderer/index.html"));
    const wc=win.webContents,end=performance.now()+10000;
    const snapshot=await wc.executeJavaScript("window.helarc.getSnapshot()");
    assert.equal(snapshot.activeThread?.id,seed.threadId);assert.equal(snapshot.execution,"idle");
    let dom;
    do{
      dom=await wc.executeJavaScript(`(()=>{const thread=document.querySelector(".wb-title-line strong");
        if(thread?.textContent!==${JSON.stringify(snapshot.activeThread.title)})return null;
        const forms=[...document.querySelectorAll(".permission-panel,.wb-request form")].filter(e=>!e.closest("[hidden]"));
        return {threadTitle:thread.textContent,buttons:forms.flatMap(f=>[...f.querySelectorAll("button")].map(b=>({label:b.textContent,enabled:!b.disabled}))),
          badgeCount:document.querySelectorAll(".project-conversation [aria-label='Needs your input']").length,formCount:forms.length};
      })()`);if(dom)break;await delay(15);
    }while(performance.now()<end);
    assert(dom,"Renderer did not display the selected conversation");
    const scope={actorId:viewAccess.actorId,threadId:seed.threadId},target={runId:seed.root,request:original.request,submissionId:"read-only-qualification"};
    const entitled=await store.permitsOriginalReply(scope,target);assert.equal(entitled,viewMode!=="other");
    assert.equal(await viewAccess.permits(scope,target),viewMode==="owner");
    const after=await store.readRunControl(seed.root);assert.deepEqual(after,before);
    await writeFile(join(directory,"cold-view-"+viewMode+".json"),JSON.stringify({dom,reader:scope.actorId,entitled,
      pending:(snapshot.run?.host.pendingInteractions??[]).map(r=>r.request),scope,prior,
      runs:(await store.listProductRuns()).map(r=>r.admission.rootRunId),commit:after.commitId,pid:process.pid,generation:store.generation}),{flag:"wx"});
  }finally{win.destroy();}
};
