const assert=require("node:assert/strict");
// Hold before the entire selection transaction. Never hold a SQLite transaction open.
exports.bind=(store,run,purpose)=>{
  const port=store.sharedAcceptance,original=port.accept,leases=new Map();
  let hit=null;
  port.accept=async function(proposal){
    if(leases.size){
      for(const p of proposal.parts){
        if(p.owner!=="context_selection"||p.kind!=="selection_input"||p.proposal.input.exactInput?.kind!=="helarc_native_input")continue;
        const scope=proposal.parts.find(x=>x.owner==="context_selection"&&x.kind==="scope"&&x.proposal.id===p.proposal.scopeId)?.proposal;
        if(scope?.runId!==run||scope.purpose!==purpose)continue;
        hit={run,purpose,input:p.proposal.input.id,activity:p.proposal.input.activityId,acceptanceId:proposal.id};
        while(leases.size)await Promise.all([...leases.values()].map(l=>l.wait));
        break;
      }
    }
    return original.call(this,proposal);
  };
  return {arm(id){assert(typeof id==="string"&&!leases.has(id));let release;
    const wait=new Promise(ok=>{release=ok;});leases.set(id,{wait,release});return {run,purpose,id};},
    peek(){return {hit,holds:[...leases.keys()]};},
    release(id){assert(leases.has(id));const gate=leases.get(id);leases.delete(id);gate.release();return {run,purpose,id,hit};},
    close(){for(const gate of leases.values())gate.release();leases.clear();port.accept=original;}
  };
};
