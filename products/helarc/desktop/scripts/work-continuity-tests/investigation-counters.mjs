import {readdir} from "node:fs/promises";
import {join} from "node:path";
import {MissingEvidence} from "./case-kit.mjs";

// Read only the original isolated site's commit and counters, without opening a
// product host or incrementing a scheduler/acceptance counter by observing it.
export async function readInvestigationCounters({exec,peer,root,dir}){
  const row=(sql,...params)=>exec.prepare(sql).get(...params);
  const head=row("SELECT record_id FROM run_tree_commits WHERE root_run_id=? ORDER BY revision DESC LIMIT 1",root)?.record_id;
  if(!head)throw new MissingEvidence("Missing original root head");
  const last=table=>row("SELECT max(rowid) n FROM "+table).n??0;
  return {head,wakes:[last("activity_schedule_rounds"),last("activity_schedule_dispatches")],
    acceptances:[last("shared_acceptances"),last("protocol_acceptances")],version:row("PRAGMA data_version").data_version,
    requests:(await readdir(dir)).filter(f=>/^generation-\d+\.request$/.test(f)).length,
    exchanges:peer.prepare("SELECT count(*) n FROM exchanges").get().n};
}

export function openCounterReader(directory,root){
  const {DatabaseSync}=process.getBuiltinModule("node:sqlite");
  const exec=new DatabaseSync(join(directory,"execution","execution.sqlite"),{readOnly:true});
  let peer;
  try{
    peer=new DatabaseSync(join(directory,"effects.sqlite"),{readOnly:true});
    return {read:()=>readInvestigationCounters({exec,peer,root,dir:directory}),close(){try{peer.close();}finally{exec.close();}}};
  }catch(e){try{peer?.close();}finally{exec.close();}throw e;}
}
