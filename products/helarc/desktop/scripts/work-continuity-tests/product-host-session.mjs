import {readFile,writeFile,rename} from "node:fs/promises";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {launchQuestionHost} from "../fixtures/launch-question-host.mjs";
import {MissingEvidence} from "./case-kit.mjs";

// One serial test-owner channel. A restart changes the host, not the command
// sequence or the evidence directory. A read barrier never creates a checkpoint.
export function productHost(directory,endpoint,protocol,peerFailure=()=>null){
  let sequence=0,host=null,ended=true,failure=null;
  function launch(stage){
    if(!ended)throw Error("A test host still owns this site");
    ended=false;failure=null;
    host=launchQuestionHost(directory,stage,0,endpoint,protocol)
      .catch(e=>{failure=e;}).finally(()=>{ended=true;});
  }
  async function until(label,lookup){
    const end=performance.now()+30000;
    do{
      const error=failure??(label==="close"?null:peerFailure());if(error)throw error;
      const value=await lookup();if(value)return value;
      if(ended)throw new MissingEvidence("Host stopped before "+label);
      await delay(12);
    }while(performance.now()<end);
    throw new MissingEvidence("No acknowledgement from owner: "+label);
  }
  async function command(action,fields={}){
    const path=join(directory,"test-command-"+(++sequence));
    await writeFile(path+".sending",JSON.stringify({...fields,action}),{flag:"wx"});
    await rename(path+".sending",path+".json");
    return until(action,async()=>{try{return JSON.parse(await readFile(path+".result","utf8"));}
      catch(e){if(e.code!=="ENOENT")throw e;return null;}});
  }
  async function joinHost(){if(host)await host;if(failure)throw failure;}
  return {launch,until,command,join:joinHost,async interrupt(fields){
    const receipt=await command("interrupt",fields);await joinHost();return receipt;
  },async close(){try{if(!ended)await command("close");}finally{await joinHost();}}};
}
