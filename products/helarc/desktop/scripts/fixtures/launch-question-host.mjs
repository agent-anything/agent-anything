import {spawn} from "node:child_process";
import {mkdir,readFile} from "node:fs/promises";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import electron from "electron";
import {nativeVerificationEnvironment} from "./native-verification-environment.mjs";
const fixture=fileURLToPath(new URL("./native-application-run.cjs",import.meta.url));

export async function launchQuestionHost(dir,stage,expected,endpoint,protocol,{producerMain}={}) {
  await mkdir(dir,{recursive:true});
  const env=nativeVerificationEnvironment({HELARC_VERIFICATION_PROTOCOL:protocol});
  delete env.HELARC_QUESTION_PRODUCER_MAIN;
  if(producerMain){
    if(stage!=="question-capture")throw Error("A retained producer may only create the original question");
    env.HELARC_QUESTION_PRODUCER_MAIN=producerMain;
  }
  for(const key of Object.keys(env)) if (/^HELARC_(?:WORK_ATTRIBUTION|REJECT_PLAN_REPAIR)$/.test(key)) delete env[key];
  const child=spawn(electron,[fixture,dir,stage,endpoint],{env,windowsHide:true,stdio:["ignore","pipe","pipe"]});
  let log="",expired=false,termination=Promise.resolve();
  for(const stream of [child.stdout,child.stderr])stream.on("data",b=>{log=(log+b).slice(-6000);});
  const timer=setTimeout(()=>{
    expired=true;
    if(process.platform==="win32"&&child.pid) termination=new Promise(done=>{
      const kill=spawn("taskkill",["/PID",String(child.pid),"/T","/F"],{windowsHide:true,stdio:"ignore"});
      kill.once("close",done);kill.once("error",()=>{child.kill();done();});
    });else child.kill("SIGKILL");
  },90_000);
  try {
    const code=await new Promise((done,fail)=>{child.once("error",fail);child.once("close",done);});
    await termination;
    if(expired||code!==expected)throw Error(stage+" exit="+code+" "+await readFile(join(dir,"failure-"+stage+".txt"),"utf8").catch(()=>log));
  } finally {clearTimeout(timer);}
}
