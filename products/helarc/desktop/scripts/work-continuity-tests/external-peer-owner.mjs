// Work names below address isolated test resources. The effect's action and attempt
// identities come only from the headers actually received by the peer.
export function bindExternalPeer(peer,resourceFor,signal){
  const resolve=alias=>{
    const work=resourceFor(alias);
    if(typeof work!=="string"||!work.length)throw new Error("unbound external work resource: "+alias);
    return work;
  };
  return {
    control(operation){
      const work=resolve(operation==="withhold-B-result"?"B":"A");
      switch(operation){
        case "lose-first-write-receipt": peer.setWriteReceipt(work,"lose_first");break;
        case "withhold-B-result": peer.setWriteReceipt(work,"withhold");break;
        case "withhold-observation": peer.setObservationAvailable(work,false);break;
        case "allow-observation": peer.setObservationAvailable(work,true);break;
        default: throw new Error("unknown external peer control: "+operation);
      }
      return {work,operation};
    },
    awaitArrival:alias=>peer.waitForArrival(resolve(alias.replace(/^\$/,"")),signal),
    awaitRegistration:alias=>peer.waitForRegistration(resolve(alias.replace(/^\$/,"")),signal),
  };
}
