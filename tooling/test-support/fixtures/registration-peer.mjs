import {createServer} from "node:http";

// The registrations table is the business state. Arrivals are deliberately not unique by attempt.
export async function openRegistrationPeer(databasePath, controls = {}) {
  const port=controls.port??0;
  if(!Number.isInteger(port)||port<0||port>65535)throw new RangeError("invalid registration peer port");
  const {DatabaseSync} = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(databasePath);
  let server;
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS exchanges (
        seq INTEGER PRIMARY KEY, work TEXT NOT NULL, action TEXT NOT NULL,
        attempt TEXT NOT NULL, method TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS registrations (
        work TEXT PRIMARY KEY, action TEXT NOT NULL, attempt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS unattributed (seq INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS observations (exchange_seq INTEGER PRIMARY KEY REFERENCES exchanges(seq), receipt TEXT NOT NULL UNIQUE);
    `);
    const log = db.prepare("INSERT INTO exchanges(work, action, attempt, method) VALUES (?, ?, ?, ?)");
    const insert = db.prepare("INSERT INTO registrations VALUES (?, ?, ?) ON CONFLICT(work) DO NOTHING");
    const lookup = db.prepare("SELECT action, attempt FROM registrations WHERE work = ?");
    const arrival=db.prepare("SELECT work,action,attempt,method FROM exchanges WHERE work=? AND method='POST' ORDER BY seq LIMIT 1");
    const registration=db.prepare("SELECT work,action,attempt FROM registrations WHERE work=?");
    const receiptModes=new Map(), observationModes=new Map(), observationBarriers=new Map(), listeners=new Set();
    let closed=false;
    const workId = value => {
      if(typeof value!=="string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(value))throw new TypeError("invalid peer work identity");
      return value;
    };
    function notify(work){for(const f of [...listeners])f(work);}
    function waitFor(work,query,signal){
      workId(work);
      if(!(signal instanceof AbortSignal))throw new TypeError("peer observation requires a cancellation signal");
      return new Promise((resolve,reject)=>{
        const finish=(f,v)=>{listeners.delete(onWrite);signal.removeEventListener("abort",onAbort);f(v);};
        const onAbort=()=>finish(reject,signal.reason);
        const onWrite=changed=>{
          if(closed)return finish(reject,new Error("registration peer closed"));
          if(changed!==work)return;
          try{const row=query.get(work);if(row)finish(resolve,{...row});}
          catch(error){finish(reject,error);}
        };
        if(signal.aborted)return onAbort();
        signal.addEventListener("abort",onAbort,{once:true});listeners.add(onWrite);
        onWrite(work);
      });
    }
    const id = /^[a-zA-Z0-9:._-]{1,256}$/;
    server = createServer((req, res) => {
      const match = /^\/registrations\/([a-zA-Z0-9_-]{1,128})$/.exec(req.url ?? "");
      const action = req.headers["x-action-id"], attempt = req.headers["x-attempt-id"];
      if (!match || typeof action !== "string" || !id.test(action) ||
          typeof attempt !== "string" || !id.test(attempt) || !["GET", "POST"].includes(req.method)) {
        db.prepare("INSERT INTO unattributed DEFAULT VALUES").run();
        res.writeHead(400).end(); return;
      }
      const work = match[1];
      const seq=log.run(work, action, attempt, req.method).lastInsertRowid;
      if (req.method === "GET") {
        const respond=()=>{
          if(closed||res.destroyed)return;
          if (!(observationModes.get(work) ?? !controls.withholdObservation?.(work))) { res.writeHead(503).end(); return; }
          const original=lookup.get(work);
          if(original?.action!==action||original.attempt!==attempt){res.writeHead(404).end();return;}
          const receipt="peer-observation:"+attempt+":"+seq;
          db.prepare("INSERT INTO observations VALUES (?,?)").run(seq,receipt);
          res.writeHead(200,{"x-observation-id":receipt}).end();
        };
        const held=observationBarriers.get(work);
        if(held){held.add(respond);res.once("close",()=>held.delete(respond));}else respond();
        return;
      }
      // A conflicting business precondition can reject an arrival without creating an effect.
      if (req.headers["if-match"] === "*" && !lookup.get(work)) {
        notify(work);
        res.writeHead(412).end(); return;
      }
      const result = insert.run(work, action, attempt);
      notify(work);
      const mode=receiptModes.get(work)??(controls.loseFirstReceiptFor===work?"lose_first":"normal");
      if(mode==="withhold")return;
      if (result.changes && mode==="lose_first") { res.destroy(); return; }
      res.writeHead(result.changes ? 201 : 200).end();
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject).listen(port, "127.0.0.1", resolve);
    });
    return {
      origin: `http://127.0.0.1:${server.address().port}`,
      holdObservation(work){workId(work);if(observationBarriers.has(work))throw Error("observation already held");observationBarriers.set(work,new Set());},
      releaseObservation(work){const held=observationBarriers.get(workId(work));if(!held)throw Error("no observation barrier");observationBarriers.delete(work);for(const send of held)send();},
      setWriteReceipt(work,mode){
        if(!["normal","lose_first","withhold"].includes(mode))throw new TypeError("unknown write-receipt mode");
        receiptModes.set(workId(work),mode);
      },
      setObservationAvailable(work,available){
        if(typeof available!=="boolean")throw new TypeError("invalid observation mode");
        observationModes.set(workId(work),available);
      },
      waitForArrival:(work,signal)=>waitFor(work,arrival,signal),
      waitForRegistration:(work,signal)=>waitFor(work,registration,signal),
      // Private test-side inspection: no requests sent and no bookkeeping writes.
      inspect() {
        return {
          exchanges: db.prepare("SELECT work, action, attempt, method FROM exchanges ORDER BY seq").all(),
          registrations: db.prepare("SELECT work, action, attempt FROM registrations ORDER BY work").all(),
          unattributed: db.prepare("SELECT count(*) AS n FROM unattributed").get().n,
        };
      },
      inspectObservations(){return db.prepare("SELECT e.work,e.action,e.attempt,o.receipt FROM exchanges e JOIN observations o ON o.exchange_seq=e.seq ORDER BY e.seq").all();},
      async close() {
        if(closed)return;
        closed=true;notify(null);
        try { await new Promise((resolve, reject) => {
          server.close(err => err ? reject(err) : resolve());server.closeAllConnections();
        }); }
        finally { db.close(); }
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
