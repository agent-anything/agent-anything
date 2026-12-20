const assert=require("node:assert/strict");
const {readFile,writeFile,rename}=require("node:fs/promises");
const {join}=require("node:path");
const {randomUUID}=require("node:crypto");
const {setTimeout:delay}=require("node:timers/promises");

// Commands are strictly serial in an isolated test directory. Each reply comes from a
// completed product operation. The channel cannot write a checkpoint or an Inspector row.
exports.run=async({directory,protocol,endpoint,services,store,inspection,delegatedWork,ownerPorts,restrictOriginalReply,clock,defaultProviderDraft,load,resuming,legacy})=>{
  const api=services.providerConfigurations,c=services.controller,base=defaultProviderDraft(protocol);
  const draft={...base,name:"Controlled protocol",model:"controlled",baseUrl:endpoint,native:protocol==="openai.responses"
    ?{...base.native,stream:false,background:false,continuity:"replay",store:false}:base.native};
  async function previousCut(){
    const read=async name=>JSON.parse(await readFile(join(directory,name),"utf8"));
    const first=await read("original-process.json");let cursor;
    try{cursor=await read("process-cut-head.json");}catch(e){if(e.code!=="ENOENT")throw e;return first;}
    assert(Number.isSafeInteger(cursor.next)&&cursor.next>first.next);
    const cut=await read("process-cut-"+cursor.next+".json");
    assert.equal(cut.root,first.root);assert.equal(cut.threadId,first.threadId);assert.deepEqual(cut.binding,first.binding);
    assert.equal(cut.next,cursor.next);assert.equal(cut.durableHead,cursor.durableHead);
    return cut;
  }
  let checkpoint=resuming?await previousCut():null;
  if(legacy){
    const original=JSON.parse(await readFile(join(directory,"question-cut.json"),"utf8"));
    const admission=await store.readProductRun(original.root),head=await store.readRunControl(original.root);
    assert(admission&&head&&!head.terminal);assert.deepEqual(admission.model,original.binding);
    assert.equal(admission.executionBindings?.humanReplyPrincipal,original.replyOwner.actorId);
    assert.equal(admission.sessionId,original.replyOwner.threadId);
    assert(await store.permitsOriginalReply(original.replyOwner,{runId:original.root,request:original.ref}));
    assert.equal(original.endpoint,endpoint);
    checkpoint={root:original.root,threadId:admission.sessionId,binding:admission.model.configuration,durableHead:head.commitId,next:1};
  }
  let config=checkpoint?.binding;
  if(!config){
    const saved=await api.save({configurationId:"provider-"+randomUUID(),updateId:randomUUID(),expectedRevision:null,draft,
      credential:protocol==="ollama.chat"?{kind:"none"}:{kind:"set",storage:"safe-storage",secret:"synthetic"}});
    assert(saved.ok);const {id,revision}=saved.value.configuration;config={id,revision};assert((await api.activate(config)).ok);
  }
  const {id,revision}=config,windows=new Map(),forms=new Map();
  const formOwnerResults=new Map();
  let taskBoundary,selectionFence;
  let restoreFormOwner;
  let root=checkpoint?.root,threadId=checkpoint?.threadId,dispatchRelease,preparationReached,restoreOffer,damaged;
  function fenceDispatch(){
    assert(!dispatchRelease);const original=store.recordDispatchIntent.bind(store);
    const gate=new Promise(ok=>{dispatchRelease=ok;});
    store.recordDispatchIntent=async request=>{await gate;return original(request);};
  }
  for(let n=checkpoint?.next??1;;n++){
    const prefix=join(directory,"test-command-"+n);let cmd;
    const deadline=Date.now()+65000;
    while(!cmd){
      try{cmd=JSON.parse(await readFile(prefix+".json","utf8"));}catch(e){if(e.code!=="ENOENT")throw e;}
      if(!cmd){assert(Date.now()<deadline,"Timed out waiting for test owner");await delay(10);}
    }
    let value,finish=false,interrupt=false;
    switch(cmd.action){
      case "original-owner":value=await ownerPorts.operate(root,cmd);break;
      case "arm-input-selection":{
        assert(root);
        const {HELARC_CONTROLLER_CAPABILITY}=await import("@agent-anything/helarc/controller");
        selectionFence??=require("./input-selection-fence.cjs").bind(store,root,HELARC_CONTROLLER_CAPABILITY);
        value=selectionFence.arm(cmd.hold);break;
      }
      case "input-selection-cut":value=selectionFence.peek();break;
      case "release-input-selection":value=selectionFence.release(cmd.hold);break;
      case "restrict-original-reply":assert(restrictOriginalReply&&root&&!resuming);value=restrictOriginalReply(root,cmd.kind);break;
      case "hold-file-result":value=require("./material-result-fence.cjs").arm(cmd.material);break;
      case "file-result-cut":value={reached:require("./material-result-fence.cjs").peek()};break;
      case "release-file-result":value=require("./material-result-fence.cjs").release();break;
      case "arm-verification":value=delegatedWork.arm(root);break;
      case "native-task-fence":{
        taskBoundary??=require("./native-task-boundary.cjs").bind(store);
        value=taskBoundary.arm(root??null,cmd.point,cmd.withDelivery);break;
      }
      case "native-task-cut":value=taskBoundary.peek();break;
      case "release-native-task":value=taskBoundary.release();break;
      case "original-native-input":{
        taskBoundary??=require("./native-task-boundary.cjs").bind(store);
        value=await taskBoundary.input(root,cmd.activityId,cmd.includeDisposition===true);break;
      }
      case "original-native-inputs":{
        taskBoundary??=require("./native-task-boundary.cjs").bind(store);
        value=await taskBoundary.taskInputs(root);break;
      }
      case "steer-original":{
        const projection=c.getSnapshot().run?.host;assert.equal(projection?.runTree.rootRunId,root);assert(root);
        value=await c.dispatchHostCommand({version:1,commandId:cmd.id,runId:root,kind:"run.steer",
          payload:{expectedRunRevision:projection.runRevision,instruction:cmd.instruction}},"run.steer");break;
      }
      case "release-parent-input":value=delegatedWork.release();break;
      case "suspend-verification":value=await delegatedWork.suspend(root);break;
      case "resume-verification":value=await delegatedWork.resume(c);break;
      case "request-work-withdrawal":value=await delegatedWork.requestWithdrawal(root,cmd.ref);break;
      case "observe-original-attempt":value=await delegatedWork.observeOriginal(root,cmd.ref,cmd.withdrawal,cmd.claim);break;
      case "hold-send-right":value=await delegatedWork.holdSendRight(root,cmd.runId,cmd.actionId);break;
      case "return-send-right":value=await delegatedWork.reclaim(root,cmd.withdrawal,cmd.claim);break;
      case "release-send-transfer":assert(delegatedWork.releaseRight);delegatedWork.releaseRight();value={root,released:true};break;
      case "damage-dispatch-diagnostic":{
        assert(!restoreOffer&&cmd.runId===root&&typeof cmd.actionId==="string");
        const r=inspection.recorder,offer=r.offer.bind(r);restoreOffer=()=>{r.offer=offer;};
        r.offer=(input,detail)=>{
          if(damaged||input.subject?.runId!==root||input.subject?.owner!=="action-execution"||input.subject?.kind!=="attempt"||
            input.payload?.executionKind!=="dispatch_claim"||!input.links?.some(l=>l.kind==="contains"&&l.from.id===cmd.actionId))
            return offer(input,detail);
          damaged={subject:input.subject,original:input.payload};
          const accepted=offer({...input,occurredAt:"not-an-instant"},detail);damaged.accepted=accepted;return accepted;
        };
        value={root,actionId:cmd.actionId,field:"occurredAt"};break;
      }
      case "inspect-attempt-coverage":{
        const r=inspection.recorder,flush=await inspection.flushRecording(false),subject=r.ref("action-execution","attempt",cmd.actionId+":"+cmd.attempt,root);
        const {InspectionQueryService}=await import("@agent-anything/inspection/query"),q=new InspectionQueryService(join(directory,"inspection"));
        try{
          const scope={sourceId:r.source.sourceId,datasetId:r.manifest.datasetId},s=await q.query({...scope,kind:"get_snapshot"});
          const read=await q.query({...s.selection,kind:"list_records",subject,limit:100});
          assert(!read.next,"Original attempt query did not cover its whole page");
          value={subject,selection:s.selection,flush,coverage:s.coverage,limits:read.limitations,
            records:read.records.filter(v=>v.subject.id===subject.id),fault:damaged??null};
        }finally{await q.close();}break;
      }
      case "schedule-attempt-projection":{
        assert.equal(typeof cmd.enabled,"boolean");
        await inspection.recorder.scheduleAttemptProjection(cmd.enabled);
        value={dataset:inspection.recorder.manifest.datasetId,enabled:cmd.enabled};break;
      }
      case "read-attempt-projection":{
        const r=inspection.recorder,selection=cmd.selection;
        assert(selection.sourceId===r.source.sourceId && selection.datasetId===r.manifest.datasetId);
        assert(typeof cmd.actionId==="string" && typeof cmd.attempt==="string");
        const subject=r.ref("action-execution","attempt",cmd.actionId+":"+cmd.attempt,root);
        const {InspectionQueryService}=await import("@agent-anything/inspection/query");
        const reader=new InspectionQueryService(join(directory,"inspection"));
        try{
          const read=await reader.query({...selection,kind:"get_attempt_projection",subject,limit:100});
          assert(!read.next,"Attempt projection exceeded single-attempt observation budget");
          value={subject,selection:read.selection,projection:read.attemptProjection,limitations:read.limitations};
        }finally{await reader.close();}break;
      }
      case "recording-cut":{
        const head=await store.readRunControl(root);assert(head);
        const flush=await inspection.flushRecording(false);
        const r=inspection.recorder,{InspectionQueryService}=await import("@agent-anything/inspection/query");
        const reader=new InspectionQueryService(join(directory,"inspection"));
        try{
          const snap=await reader.query({kind:"get_snapshot",sourceId:r.source.sourceId,datasetId:r.manifest.datasetId});
          value={root,head:head.commitId,selection:snap.selection,coverage:snap.coverage,flush,process:process.pid,generation:store.generation};
        }finally{await reader.close();}
        break;
      }
      case "inspect-work":{
        const tree=await store.readRunTree(root),flush=await inspection.flushRecording(false);
        const {InspectionQueryService}=await import("@agent-anything/inspection/query"),q=new InspectionQueryService(join(directory,"inspection"));
        try{
          const r=inspection.recorder,scope={sourceId:r.source.sourceId,datasetId:r.manifest.datasetId};
          const selection=(await q.query({kind:"get_snapshot",...scope})).selection;
          const changes=tree.commit.checkpoint.workArrangements??[],links=[];
          for(const change of changes.filter(e=>e.kind==="proposal")){
            const p=change.input.ref,subject=r.ref(p.owner,"control",p.id,root,p.revision),data=await q.query({...selection,kind:"get_data_flow",subject});
            const sources=[];
            for(const edge of data.graph.links.filter(l=>l.kind==="observes"&&l.from.id===subject.id)){
              const origin=await q.query({...selection,kind:"get_data_flow",subject:edge.to});
              sources.push({subject:edge.to,producers:origin.graph.links.filter(l=>l.kind==="produces"&&l.to.id===edge.to.id)});
            }
            links.push({subject,links:data.graph.links,sources,records:data.records.map(rec=>({payload:rec.payload,links:rec.links}))});
          }
          value={root,changes,links,selection,flush,head:tree.commit.id};
        }finally{await q.close();}
        break;
      }
      case "begin":{
        assert(!root);const start=await services.startProtocolRun({taskText:cmd.task,target:{kind:"new_thread"}},{id,revision});
        assert(start.ok);root=c.getSnapshot().run.host.runTree.rootRunId;threadId=start.threadId;value={root,threadId,configuration:{id,revision}};break;
      }
      case "window-submit":{
        assert(["window-one","window-two"].includes(cmd.window));let win=windows.get(cmd.window);
        if(!win){
          const {BrowserWindow}=require("electron");
          win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,
            preload:join(__dirname,"../../dist/preload/preload.cjs")}});
          windows.set(cmd.window,win);
          (await load("ipc.js")).registerHelarcIpc({...services,window:win});
          await win.loadURL("about:blank");
        }
        const data=JSON.stringify(cmd.input).replaceAll("<","\\u003c");
        const result=await win.webContents.executeJavaScript("window.helarc.submitInteraction("+data+")");
        value={contents:win.webContents.id,pid:win.webContents.getOSProcessId(),receipt:result.receipt};break;
      }
      case "open-approval-forms":{
        assert.equal(forms.size,0);
        if(cmd.observeOwner===true && !restoreFormOwner){
          const receive=c.submitOriginalInteraction.bind(c);
          restoreFormOwner=()=>{c.submitOriginalInteraction=receive;};
          c.submitOriginalInteraction=async v=>{
            const receipt=await receive(v);
            formOwnerResults.set(v.payload.submissionId,{runId:v.runId,request:v.payload.request,submissionId:v.payload.submissionId,receipt});
            return receipt;
          };
        }
        // The driver owns the process lifetime, including cleanup after both renderers close.
        require("electron").app.once("window-all-closed",()=>{});
        for(const name of ["first","old-window"]){
          forms.set(name,await require("./rendered-approval.cjs").open({services,load,stale:name==="old-window"}));
        }
        value=[...forms].map(([name,f])=>({name,id:f.id,form:f.original}));break;
      }
      case "open-uncertain-form":{
        assert.equal(forms.size,0);require("electron").app.on("window-all-closed",()=>{});
        const f=await require("./rendered-approval.cjs").open({services,load,stale:true,withholdReply:true});
        forms.set("unconfirmed",f);value={id:f.id,form:f.original};break;
      }
      case "reconnect-form":{
        forms.get("unconfirmed").close();
        const next=await require("./rendered-approval.cjs").open({services,load,stale:false,allowReceived:true});
        forms.set("reconnected",next);value={id:next.id,form:next.original};break;
      }
      case "release-client-ack":{
        const f=forms.get("unconfirmed");f.revealReply();forms.delete("unconfirmed");
        const next=forms.get("reconnected");value={id:next.id,form:await next.panel()};break;
      }
      case "press-approval":{
        const form=forms.get(cmd.window);assert(form);
        value=await form.press(cmd.label,cmd.double===true);if(cmd.window!=="unconfirmed"&&!cmd.keepNotificationsHeld)form.release();break;
      }
      case "release-form-notifications":{
        const form=forms.get(cmd.window);assert(form);form.release();value={contents:form.id};break;
      }
      case "form-owner-result":value={original:formOwnerResults.get(cmd.submissionId)??null};break;
      case "interrupt":{
        const head=await store.readRunControl(root);assert(!head.terminal);
        value={root,threadId,binding:config,host:process.pid,worker:[process.pid,store.generation],durableHead:head.commitId,next:n+1,
          ...(cmd.captureAdmissions?{admissions:(await store.listProductRuns()).map(r=>r.admission.rootRunId)}:{})};
        if(!checkpoint)await writeFile(join(directory,"original-process.json"),JSON.stringify(value),{flag:"wx"});
        else{
          assert(checkpoint.next<value.next);
          await writeFile(join(directory,"process-cut-"+value.next+".json"),JSON.stringify({...value,previous:checkpoint.durableHead}),{flag:"wx"});
          const pending=join(directory,"process-cut-"+value.next+".head");
          await writeFile(pending,JSON.stringify({next:value.next,durableHead:value.durableHead}),{flag:"wx"});
          await rename(pending,join(directory,"process-cut-head.json"));
        }
        interrupt=true;break;
      }
      case "resume-original":{
        assert(checkpoint);const head=await store.readRunControl(root);assert.equal(head.commitId,checkpoint.durableHead);
        const entry=(await c.listRecoverableWork()).find(e=>e.id===root);assert(entry);
        if(cmd.holdDispatch)fenceDispatch();
        const restored=await c.recoverWork({id:root,revision:entry.revision,intent:"continue"});
        if(!cmd.observeRejection)assert(restored.ok,JSON.stringify(restored));
        const original=await store.readProductRun(root);
        assert.equal(original.sessionId,threadId);assert.equal(original.version,4);
        const {id,revision}=original.model.configuration;assert.deepEqual({id,revision},config);
        value={root,binding:{id,revision},host:process.pid,worker:[process.pid,store.generation],restoredFrom:head.commitId,
          ...(cmd.observeRejection?{entry,result:restored}:{})};break;
      }
      case "snapshot":{const s=c.getSnapshot();value={execution:s.execution,pending:s.run?.host.pendingInteractions??[],error:s.error};break;}
      case "delivery-state":{
        const product=(await store.listProductRuns()).find(r=>r.admission.rootRunId===root);
        const head=await store.readRunControl(root);assert(product&&head);
        value={root,head:head.commitId,terminal:head.terminal,delivered:product.delivered};break;
      }
      case "reply-eligibility":{
        const admission=await store.readProductRun(root),actorId=admission.executionBindings?.humanReplyPrincipal;
        assert(typeof actorId==="string"&&actorId&&admission.sessionId===threadId);
        const reader={actorId,threadId},items=[];
        for(const item of c.getSnapshot().run?.host.pendingInteractions??[]){
          const target={runId:item.runId,request:item.request};
          items.push({target,allows:await store.permitsOriginalReply(reader,target)});
        }
        value={reader,items};break;
      }
      case "other-default":{
        const address=new URL(cmd.origin);assert(address.origin===cmd.origin && address.hostname==="127.0.0.1"&&address.protocol==="http:");
        assert.equal(protocol,"ollama.chat");
        const saved=await api.save({configurationId:"provider-"+randomUUID(),updateId:randomUUID(),expectedRevision:null,draft:{
          ...draft,name:"Other local default",baseUrl:address.origin},credential:{kind:"none"}});
        assert(saved.ok);const {id,revision}=saved.value.configuration;const active=await api.activate({id,revision});assert(active.ok,JSON.stringify(active));
        value={id,revision,baseUrl:saved.value.configuration.baseUrl};break;
      }
      case "submit":value=await c.submitOriginalInteraction(cmd.command);break;
      case "remind":value=await c.remindOfInteraction(cmd.target);break;
      case "receive-original":{
        const result=await c.openInteractionReplyIngress().submit(cmd.command);
        const observation={commandId:cmd.command.commandId,target:{request:cmd.command.payload.request,submissionId:cmd.command.payload.submissionId},...result};
        if(cmd.loseAck){
          // The server retains its own result. No receipt is returned across the simulated client disconnect.
          await writeFile(join(directory,"lost-ack-"+cmd.command.commandId+".json"),JSON.stringify(observation),{flag:"wx"});
          value={connection:"closed_without_reply"};
        }else value=observation;
        break;
      }
      case "clock":assert(clock);clock.advance(cmd.at);value={at:clock.facility.now(),clock:clock.facility.id};break;
      case "schedule":{
        assert(clock&&(cmd.target.runId===root||delegatedWork&&
          (await store.readRunTree(root)).members.some(m=>m.head.state.run.id===cmd.target.runId)));
        if(cmd.operation==="inspect")value=clock.pending(cmd.target);
        else{assert(["expire","interpret"].includes(cmd.operation));value={ran:await clock[cmd.operation](cmd.target)};}
        break;
      }
      case "hold-dispatch":{
        fenceDispatch();
        value={boundary:"before_durable_dispatch_intent",root};break;
      }
      case "hold-before-preparation":{
        assert(!dispatchRelease && cmd.runId===root);
        const write=store.recordPreEffect.bind(store),gate=new Promise(ok=>{dispatchRelease=ok;});
        store.recordPreEffect=async input=>{
          if(input.runId===root && input.prepared.subject.ref.action.id===cmd.actionId){
            preparationReached={root,actionId:cmd.actionId};await gate;
          }
          return write(input);
        };
        value={root,actionId:cmd.actionId};break;
      }
      case "hold-attempt-result":{
        assert(!dispatchRelease&&typeof cmd.actionId==="string"&&
          (cmd.runId===root||delegatedWork&&(await store.readRunTree(root)).members.some(m=>m.head.state.run.id===cmd.runId)));
        const persist=store.recordAttemptResult.bind(store),gate=new Promise(ok=>{dispatchRelease=ok;});
        store.recordAttemptResult=async v=>{
          if(v.result.attempt.runId===cmd.runId&&v.result.attempt.action.id===cmd.actionId)await gate;
          return persist(v);
        };
        value={root,runId:cmd.runId,actionId:cmd.actionId,boundary:"before_attempt_result_commit"};break;
      }
      case "action-evidence":{
        assert(cmd.runId===root && typeof cmd.actionId==="string");
        const records=await store.readAction({runId:root,action:{id:cmd.actionId}});
        value={preparationReached:preparationReached??null,attempts:records.attempts.map(a=>a.intent.request.attempt),
          ...(cmd.includeOriginalBinding?{registration:records.preparedAction?.registration??records.preparations[0]?.value.registration??null}:{}),
          ...(cmd.includeReconciliation?{outcomes:records.attempts.map(a=>({attempt:a.intent.request.attempt.id,result:a.result?.result??null,
            observation:a.result?.reconciliation??null})),reconciliation:records.settlement?.reconciliation??null}:{}),
          settlement:records.settlement?.settlement??null};break;
      }
      case "release-dispatch":assert(dispatchRelease);dispatchRelease();value={released:true,root};break;
      case "tree":{
        const tree=await store.readRunTree(root);assert(tree);value={commit:tree.commit.id,root,
          members:tree.members.map(m=>({run:m.head.state.run.id,commit:m.head.id,records:m.head.control.interactions.records,
            ...(cmd.includeAssignments?{lineage:m.admission.lineage,delegation:m.admission.delegationRequest?{
              ref:m.admission.delegationRequest.ref,objective:m.admission.delegationRequest.objective.text}:null,
              state:m.head.state.status,terminal:m.head.terminal,pending:m.head.state.pending}:{}),
            ...(cmd.includeQuestionEvents?{settlementCause:m.head.state.settlementCause,decision:m.head.control.decision?{status:m.head.control.decision.status,turn:m.head.control.decision.turn,
              source:m.head.control.decision.value.completionSource??null,calls:m.head.control.decision.calls}:null,
              endings:m.head.state.items.flatMap(i=>i.payload.kind==="completion_acceptance"?[i.payload]:[]),
              calls:m.head.state.items.flatMap(i=>i.payload.kind==="controller_turn"?
              i.payload.modelItems.filter(mi=>mi.kind==="model_tool_call").map(mi=>mi.call):[]),
              notifications:m.head.state.items.flatMap(i=>i.payload.kind==="input_notification"?[i.payload.notification]:[]),
              deliveries:m.head.state.items.flatMap(i=>i.payload.kind==="input_delivery"?[i.payload]:[])}:{}),
            ...(cmd.includeAuthority?{coverage:m.head.state.permission.actionCoverage}:{}),
            ...(cmd.includeOperationResults?{settlements:m.head.state.items.filter(i=>i.payload.kind==="model_call_settlement").map(i=>i.payload.result),
              observations:m.head.state.items.filter(i=>i.payload.kind==="observation"&&i.payload.observation.kind==="operation")
                .map(i=>i.payload.observation)}:{})})),
          workerGeneration:store.generation,hostPid:process.pid};break;
      }
      case "close":{
        selectionFence?.close();
        require("./material-result-fence.cjs").release();
        taskBoundary?.close();
        restoreOffer?.();
        restoreFormOwner?.();
        for(const f of forms.values()){f.revealReply();f.close();}forms.clear();
        delegatedWork?.release();delegatedWork?.releaseRight?.();
        if(root && c.getSnapshot().execution!=="idle"){
          const receipt=await c.dispatchHostCommand({version:1,commandId:randomUUID(),kind:"run.cancel",runId:root,
            payload:{reason:"Controlled test owner closed its work"}},"run.cancel");
          assert.equal(receipt.status,"handled");
          dispatchRelease?.();
          while(c.getSnapshot().execution!=="idle"){assert(Date.now()<deadline,"Test work did not settle");await delay(20);}
        }
        value={execution:c.getSnapshot().execution};finish=true;break;
      }
      default:throw Error("Unsupported host action");
    }
    await writeFile(prefix+".tmp",JSON.stringify(value),{flag:"wx"});await rename(prefix+".tmp",prefix+".result");
    if(interrupt){require("electron").app.exit(0);return;}
    if(finish)return;
  }
};
