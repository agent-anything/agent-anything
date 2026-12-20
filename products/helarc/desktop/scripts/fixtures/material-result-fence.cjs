// Process-local fixture, never a persisted read, permission, or execution outcome.
let current;
exports.arm=material=>{
  if(current||!["manifest","independent-manifest","child-detail"].includes(material))throw Error("Invalid material result fence");
  let release;const wait=new Promise(resolve=>{release=resolve;});
  current={material,release,wait,hit:null};return {armed:material,pid:process.pid};
};
exports.afterRead=async evidence=>{
  const gate=current;
  if(!gate||gate.hit||evidence.material!==gate.material)return;
  gate.hit=evidence;await gate.wait;
};
exports.peek=()=>current?.hit??null;
exports.release=()=>{
  const gate=current;current=null;gate?.release();return {released:gate?.hit??null};
};
