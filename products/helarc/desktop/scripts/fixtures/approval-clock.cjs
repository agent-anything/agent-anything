const assert = require("node:assert/strict");

exports.createClock = function (initial, id) {
  let at = Date.parse(initial);
  const deadlines = new Map(), interpretations = new Map();
  const key = ({runId,request:{protocol:p,id,requestVersion,subject:s}}) =>
    JSON.stringify([runId,p.owner,p.kind,p.revision,id,requestVersion,s.owner,s.kind,s.id,s.revision]);
  return {
    facility: {id, selectForNewWork:true, now:()=>new Date(at).toISOString(), scheduling:{
      armDeadline(target, expiresAt, run) {
        const k=key(target); assert(!deadlines.has(k)); const notice={expiresAt,run};deadlines.set(k,notice);
        return ()=>{if(deadlines.get(k)===notice)deadlines.delete(k);};
      },
      enqueueInterpretation(target,run) {
        const k=key(target);assert(!interpretations.has(k));interpretations.set(k,run);
      },
    }},
    advance(instant) {const next=Date.parse(instant);assert(next>=at);at=next;},
    pending(target){const k=key(target);return {interpretation:interpretations.has(k),deadline:deadlines.get(k)?.expiresAt??null};},
    async interpret(target) {
      const k=key(target),run=interpretations.get(k);if(!run)return false;
      interpretations.delete(k);await run();return true;
    },
    async expire(target) {
      const k=key(target),notice=deadlines.get(k);if(!notice)return false;
      assert(Date.parse(notice.expiresAt)<=at);deadlines.delete(k);await notice.run();return true;
    }
  };
};
