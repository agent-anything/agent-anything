import Database from "better-sqlite3";
import {ATTEMPT_PROJECTION_SCHEMA,InspectionAttemptProjection} from "./InspectionAttemptProjection.js";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { inspectionSubjectKey, INSPECTION_FORMAT_VERSION, type InspectionRecord, type InspectionCoverage, type InspectionContentDescriptor } from "../records/index.js";
import { containedInspectionPath, validateOpaqueId, type InspectionDatasetManifest } from "../sources/index.js";
import { initialInspectionProgress, initialInspectionTimings, type InspectionTimingStage, type InspectionBatchReceipt, type InspectionIngressHealth, type InspectionRecordingProgress } from "../records/index.js";
import {validateInspectionInput} from "../records/InspectionValidation.js";
import {InspectionProcessIndex,INSPECTION_PROCESS_SCHEMA,INSPECTION_PROCESS_TABLES} from "./InspectionProcessIndex.js";
import {INSPECTION_RANGE_BYTES, inspectionContentHash, inspectionContentRanges, type InspectionContentRanges} from "./InspectionContentRanges.js";

export interface InspectionContentWrite { readonly descriptor: InspectionContentDescriptor; readonly text: string | null }
export interface InspectionNativeOffer { readonly record: InspectionRecord; readonly contents: readonly InspectionContentWrite[]; readonly bytes: number }
export interface InspectionTelemetryWrite {
  readonly id: string; readonly kind: "span" | "log"; readonly traceId: string | null;
  readonly spanId: string | null; readonly recordId: string; readonly subjectKey: string;
  readonly data: string;
}

const SCHEMA = `
${INSPECTION_PROCESS_SCHEMA}
${ATTEMPT_PROJECTION_SCHEMA}
CREATE TABLE dataset (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, manifest TEXT NOT NULL, watermark INTEGER NOT NULL, coverage TEXT NOT NULL);
CREATE TABLE records (id TEXT PRIMARY KEY, sequence INTEGER NOT NULL UNIQUE, capture_sequence INTEGER NOT NULL, subject_key TEXT NOT NULL, run_id TEXT, owner TEXT NOT NULL, subject_kind TEXT NOT NULL, kind TEXT NOT NULL, occurred_at TEXT, fingerprint TEXT NOT NULL, value TEXT NOT NULL);
CREATE INDEX records_subject ON records(subject_key, sequence);
CREATE INDEX records_run ON records(run_id, sequence);
CREATE INDEX records_kind ON records(kind, sequence);
CREATE INDEX records_native_category ON records(subject_key, json_extract(value,'$.payload.category'), sequence) WHERE kind='native_fact';
CREATE TABLE relations (id TEXT PRIMARY KEY, sequence INTEGER NOT NULL, from_key TEXT NOT NULL, to_key TEXT NOT NULL, kind TEXT NOT NULL, record_id TEXT NOT NULL, value TEXT NOT NULL);
CREATE INDEX relations_from ON relations(from_key, sequence);
CREATE INDEX relations_to ON relations(to_key, sequence);
CREATE TABLE contents (id TEXT PRIMARY KEY, sequence INTEGER NOT NULL, record_id TEXT NOT NULL, body_id INTEGER, value TEXT NOT NULL);
CREATE TABLE bodies (id INTEGER PRIMARY KEY, digest TEXT NOT NULL, byte_length INTEGER NOT NULL, bytes BLOB NOT NULL, ranges TEXT NOT NULL, UNIQUE(digest, byte_length));
CREATE TABLE batch_receipts (id TEXT PRIMARY KEY, digest TEXT NOT NULL, value TEXT NOT NULL);
CREATE TABLE definitions (subject_key TEXT NOT NULL, sequence INTEGER NOT NULL, record_id TEXT NOT NULL, PRIMARY KEY(subject_key, sequence));
CREATE TABLE lifecycle_definitions (subject_key TEXT NOT NULL, sequence INTEGER NOT NULL, record_id TEXT NOT NULL, PRIMARY KEY(subject_key, sequence));
CREATE TABLE subject_snapshots (subject_key TEXT NOT NULL, sequence INTEGER NOT NULL, record_id TEXT NOT NULL, PRIMARY KEY(subject_key, sequence));
CREATE TABLE telemetry_spans (id TEXT PRIMARY KEY, sequence INTEGER NOT NULL, trace_id TEXT, span_id TEXT, value TEXT NOT NULL);
CREATE TABLE telemetry_logs (id TEXT PRIMARY KEY, sequence INTEGER NOT NULL, trace_id TEXT, span_id TEXT, value TEXT NOT NULL);
CREATE TABLE telemetry_correlations (id TEXT PRIMARY KEY, sequence INTEGER NOT NULL, record_id TEXT NOT NULL, subject_key TEXT NOT NULL, kind TEXT NOT NULL);
CREATE INDEX telemetry_subject ON telemetry_correlations(subject_key, sequence);
CREATE TABLE capture_issues (sequence INTEGER PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE flow_definitions (definition_key TEXT PRIMARY KEY, digest TEXT NOT NULL, record_id TEXT NOT NULL, sequence INTEGER NOT NULL);
CREATE TABLE flow_records (sequence INTEGER PRIMARY KEY, definition_key TEXT NOT NULL, invocation_id TEXT NOT NULL, occurrence_id TEXT, step_id TEXT, event_kind TEXT NOT NULL, run_id TEXT NOT NULL);
CREATE INDEX flow_invocations ON flow_records(invocation_id, event_kind, sequence);
CREATE INDEX flow_occurrences ON flow_records(occurrence_id, sequence);
CREATE INDEX flow_runs ON flow_records(run_id, event_kind, sequence);
CREATE INDEX flow_steps ON flow_records(invocation_id, step_id, event_kind, sequence);
`;
const TABLES = [...INSPECTION_PROCESS_TABLES,"dataset", "records", "relations", "contents", "bodies", "batch_receipts", "definitions", "lifecycle_definitions", "subject_snapshots", "telemetry_spans", "telemetry_logs", "telemetry_correlations", "capture_issues", "flow_definitions", "flow_records"];
type Row = Record<string, string | number | null>;

export class InspectionDatabase {
  private readonly db: Database.Database;
  private readonly statements = new Map<string, Database.Statement>();
  private nativeBatch = false;
  private nativeTransactionMaxMs = 0;
  private timings = initialInspectionTimings();
  readonly readWork = {bodyReads: 0, loadedBodyBytes: 0, returnedBodyBytes: 0};
  readonly directory: string;
  readonly process:InspectionProcessIndex;
  readonly attempts:InspectionAttemptProjection;

  constructor(directory: string, manifest?: InspectionDatasetManifest, options:{writable?:boolean}={}) {
    this.directory = directory;
    if (manifest) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    }
    const file = containedInspectionPath(directory, "inspection.sqlite");
    this.db = new Database(file, { readonly: !manifest&&!options.writable, fileMustExist: !manifest, timeout: 250 });
    this.process=new InspectionProcessIndex(this.db);
    this.attempts=new InspectionAttemptProjection(this.db);
    try {
      this.db.pragma("trusted_schema = OFF");
      if (manifest) {
        this.db.pragma("journal_mode = WAL");
        this.db.pragma("synchronous = FULL");
        this.db.pragma("wal_autocheckpoint = 1000");
        this.db.exec(SCHEMA);
        const coverage: InspectionCoverage = { status: "open", watermark: 0, captured: 0, dropped: 0, rejected: 0, telemetryDropped: 0, heartbeat: manifest.createdAt, limitations: [], recording: initialInspectionProgress() };
        this.db.prepare("INSERT INTO dataset VALUES (1, ?, ?, 0, ?)").run(INSPECTION_FORMAT_VERSION, JSON.stringify(manifest), JSON.stringify(coverage));
      }
      this.validateSchema();
      this.process.progress();
    } catch (error) { this.db.close(); throw error; }
  }

  private statement(sql: string): Database.Statement {
    let statement = this.statements.get(sql);
    if (!statement) { statement = this.db.prepare(sql); this.statements.set(sql, statement); }
    return statement;
  }

  private validateSchema(): void {
    const objects = this.db.prepare("SELECT name, type, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all() as Row[];
    if (objects.some((row) => row.type === "view" || row.type === "trigger" || /CREATE\s+VIRTUAL/i.test(String(row.sql))) ||
      TABLES.some((table) => !objects.some((row) => row.name === table && row.type === "table"))) throw new Error("inspection_dataset_unsupported");
    const row = this.db.prepare("SELECT version FROM dataset WHERE id=1").get() as Row | undefined;
    if (row?.version !== INSPECTION_FORMAT_VERSION) throw new Error("inspection_dataset_unsupported");
  }

  engineVersion(): string { return (this.db.prepare("SELECT sqlite_version() AS version").get() as { version: string }).version; }
  /** These lookups deliberately do not load a record payload, graph, or dataset coverage. */
  scopedRecord(id:string, subject:string, watermark:number) {
    return this.statement("SELECT id,kind,sequence FROM records WHERE id=? AND subject_key=? AND sequence<=?")
      .get(id,subject,watermark) as {id:string;kind:string;sequence:number}|undefined;
  }
  scopedRelation(id:string, from:string, to:string, watermark:number) {
    return this.statement("SELECT id,kind FROM relations WHERE id=? AND from_key=? AND to_key=? AND sequence<=?")
      .get(id,from,to,watermark) as {id:string;kind:string}|undefined;
  }
  scopedContent(id:string, record:string, watermark:number) {
    return this.statement("SELECT value FROM contents WHERE id=? AND record_id=? AND sequence<=?")
      .get(id,record,watermark) as {value:string}|undefined;
  }
  recordedWatermark():number {
    return (this.statement("SELECT watermark FROM dataset WHERE id=1").get() as {watermark:number}).watermark;
  }
  /** Query-local WAL snapshot; released before returning a page, never across user navigation. */
  beginReadSnapshot():()=>void {this.db.exec("BEGIN");return ()=>{if(this.db.inTransaction)this.db.exec("ROLLBACK");};}
  snapshot(): InspectionCoverage {
    const row = this.statement("SELECT watermark, coverage FROM dataset WHERE id=1").get() as Row;
    return { ...JSON.parse(String(row.coverage)), watermark: Number(row.watermark),processProjection:this.process.progress() };
  }
  manifest(): InspectionDatasetManifest {
    return JSON.parse(String((this.db.prepare("SELECT manifest FROM dataset WHERE id=1").get() as Row).manifest));
  }
  snapshotAt(watermark: number): InspectionCoverage {
    const current = this.snapshot();
    if (!Number.isSafeInteger(watermark) || watermark < 0 || watermark > current.watermark) throw new Error("inspection_cursor_invalid");
    const issue = this.db.prepare("SELECT value FROM capture_issues WHERE sequence<=? ORDER BY sequence DESC LIMIT 1").get(watermark) as Row | undefined;
    const base: InspectionCoverage = issue ? JSON.parse(String(issue.value)) : { ...current, status: "open", dropped: 0, rejected: 0, telemetryDropped: 0, limitations: [], recording: initialInspectionProgress(), heartbeat: this.manifest().createdAt };
    const row = this.db.prepare("SELECT COUNT(*) AS total FROM records WHERE sequence<=?").get(watermark) as Row;
    return { ...base, watermark, captured: Number(row.total),processProjection:{...this.process.progress(),cursor:Math.min(watermark,this.process.progress().cursor)} };
  }

  write(record: InspectionRecord, contents: readonly InspectionContentWrite[]): { record: InspectionRecord; duplicate: boolean } {
    validateRecordStructure(record);
    const prepared = new Map(contents.filter(c => c.text !== null).map(c => {
      const bytes = Buffer.from(c.text!, "utf8"), digest = inspectionContentHash(bytes);
      if(bytes.length > 8 * 1024 * 1024 || bytes.length !== c.descriptor.retainedBytes || digest !== c.descriptor.digest)
        throw new Error("inspection_content_integrity_failed");
      const ranges = inspectionContentRanges(bytes, digest), rangeDigest = inspectionContentHash(ranges);
      if(c.descriptor.rangeDigest && c.descriptor.rangeDigest !== rangeDigest) throw new Error("inspection_content_integrity_failed");
      return [c.descriptor.id, {bytes, digest, ranges, rangeDigest}] as const;
    }));
    record = {...record, contents: record.contents.map(c => prepared.has(c.id) ? {...c, rangeDigest: prepared.get(c.id)!.rangeDigest} : c)};
    const fingerprint = recordFingerprint(record);
    const prior = this.statement("SELECT fingerprint, value FROM records WHERE id=?").get(record.id) as Row | undefined;
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new Error("inspection_record_conflict");
      return { record: JSON.parse(String(prior.value)), duplicate: true };
    }
    this.validateFlow(record);
    return this.db.transaction(() => {
      const bodies = new Map<string, number>();
      const descriptors = new Map<string, InspectionContentDescriptor>();
      for (const content of contents) {
        if (content.text === null) continue;
        validateOpaqueId(content.descriptor.id);
        const {bytes, digest, ranges, rangeDigest} = prepared.get(content.descriptor.id)!;
        descriptors.set(content.descriptor.id, {...content.descriptor, rangeDigest});
        const priorBody = this.statement("SELECT id, bytes, ranges FROM bodies WHERE digest=? AND byte_length=?").get(digest, bytes.length) as {id: number; bytes: Buffer; ranges: string} | undefined;
        if (priorBody && !Buffer.from(priorBody.bytes).equals(bytes)) throw new Error("inspection_content_digest_conflict");
        if (priorBody && priorBody.ranges !== ranges) throw new Error("inspection_content_integrity_failed");
        const id = priorBody?.id ?? Number(this.statement("INSERT INTO bodies(digest,byte_length,bytes,ranges) VALUES (?,?,?,?)").run(digest, bytes.length, bytes, ranges).lastInsertRowid);
        bodies.set(content.descriptor.id, id);
      }
      const previous = this.snapshot();
      const sequence = nextSequence(previous.watermark);
      const committed: InspectionRecord = { ...record, contents: record.contents.map(c => descriptors.get(c.id) ?? c), commitSequence: sequence };
      const key = inspectionSubjectKey(record.subject);
      this.statement("INSERT INTO records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(record.id, sequence, record.captureSequence, key, record.subject.runId, record.subject.owner, record.subject.kind, record.payload.kind, record.occurredAt, fingerprint, JSON.stringify(committed));
      const relationStatement = this.statement("INSERT INTO relations VALUES (?, ?, ?, ?, ?, ?, ?)");
      for (const link of record.links) relationStatement.run(link.id, sequence, inspectionSubjectKey(link.from), inspectionSubjectKey(link.to), link.kind, record.id, JSON.stringify(link));
      for (const descriptor of committed.contents) {
        const bodyId = bodies.get(descriptor.id) ?? null;
        if (descriptor.availability === "present" && bodyId === null) throw new Error("inspection_content_missing");
        this.statement("INSERT INTO contents VALUES (?, ?, ?, ?, ?)").run(descriptor.id, sequence, record.id, bodyId, JSON.stringify(descriptor));
      }
      this.statement("INSERT INTO subject_snapshots VALUES (?, ?, ?)").run(key, sequence, record.id);
      this.process.accept(committed);
      if (record.payload.kind === "definition") this.statement("INSERT INTO definitions VALUES (?, ?, ?)").run(key, sequence, record.id);
      if (record.payload.kind === "lifecycle") this.statement("INSERT INTO lifecycle_definitions VALUES (?, ?, ?)").run(key, sequence, record.id);
      if (record.payload.kind === "flow_definition") {
        const definition = record.payload.definition;
        this.db.prepare("INSERT INTO flow_definitions VALUES (?, ?, ?, ?)").run(flowDefinitionKey(definition), definition.contentDigest, record.id, sequence);
      } else if (isFlowRecord(record)) {
        const value = record.payload.observation;
        this.db.prepare("INSERT INTO flow_records VALUES (?, ?, ?, ?, ?, ?, ?)").run(sequence, flowDefinitionKey(value.definition), value.invocationId, "stepExecutionId" in value ? value.stepExecutionId : null, "stepId" in value ? value.stepId : null, value.kind, value.runId);
      }
      if (this.nativeBatch) this.statement("UPDATE dataset SET watermark=? WHERE id=1").run(sequence);
      else this.statement("UPDATE dataset SET watermark=?, coverage=? WHERE id=1").run(sequence, JSON.stringify({ ...previous, watermark: sequence, captured: previous.captured + 1, heartbeat: new Date().toISOString() }));
      return { record: committed, duplicate: false };
    })();
  }

  writeBatch<T>(write: () => T): T {
    return this.db.transaction(write)();
  }

  /** Rebuild only derived inspection indexes, without invoking a production owner. */
  resetProcessProjection():void {this.db.transaction(()=>this.process.reset(this.snapshot().watermark))();}
  rebuildProcessProjection(watermark:number,limit=100):ReturnType<InspectionProcessIndex["progress"]> {
    if(!Number.isSafeInteger(watermark)||watermark<0||watermark>this.snapshot().watermark||!Number.isSafeInteger(limit)||limit<1||limit>100)throw new Error("inspection_process_page_invalid");
    return this.db.transaction(()=>{
      const progress=this.process.progress(),cursor=progress.cursor;
      if(cursor>watermark||progress.status!=="rebuilding"||progress.target!==watermark)throw new Error("inspection_process_projection_boundary_invalid");
      const rows=this.sqlRecordsForRebuild(cursor,watermark,limit);
      for(const row of rows){const record=JSON.parse(row.value) as InspectionRecord;
        if(record.commitSequence!==row.sequence||record.id!==row.id||recordFingerprint(record)!==row.fingerprint)throw new Error("inspection_process_source_corrupt");
        validateRecordStructure(record);this.process.accept(record,true);}
      if(rows.length<limit)this.statement("UPDATE process_projection SET cursor=?,status='live',target=NULL WHERE id=1").run(watermark);
      return this.process.progress();
    })();
  }
  private sqlRecordsForRebuild(after:number,watermark:number,limit:number):{id:string;sequence:number;value:string;fingerprint:string}[] {
    return this.statement("SELECT id,sequence,value,fingerprint FROM records WHERE sequence>? AND sequence<=? ORDER BY sequence LIMIT ?").all(after,watermark,limit) as {id:string;sequence:number;value:string;fingerprint:string}[];
  }

  receipt(id: string): InspectionBatchReceipt | null {
    const row = this.statement("SELECT value FROM batch_receipts WHERE id=?").get(id) as Row | undefined;
    return row ? JSON.parse(String(row.value)) : null;
  }

  writeNativeBatch(id: string, digest: string, offers: readonly InspectionNativeOffer[], health: InspectionIngressHealth): InspectionBatchReceipt {
    const started = performance.now();
    if (!offers.length || offers.length > 100 || createHash("sha256").update(JSON.stringify(offers)).digest("hex") !== digest)
      throw new Error("inspection_batch_invalid");
    const prior = this.receipt(id);
    if (prior) { if (prior.digest !== digest) throw new Error("inspection_batch_conflict"); return prior; }
    const transactionStarted = performance.now();
    const receipt = this.db.transaction(() => {
      const started = performance.now();
      const before = this.snapshot();
      const progress = before.recording!;
      let persisted = 0, duplicates = 0, rejected = 0;
      const rejectedOffers: {sequence: number; recordId: string; code: string}[] = [];
      const limitations = new Set(before.limitations);
      this.nativeBatch = true;
      try {
        for (const offer of offers) {
          try { if (this.write(offer.record, offer.contents).duplicate) duplicates++; else persisted++; }
          catch (error) {
            if (!(error instanceof Error) || !(error.message === "inspection_record_conflict" || error.message.startsWith("inspection_flow_"))) throw error;
            rejected++; limitations.add(error.message === "inspection_record_conflict" ? "conflicting_record_identity" : error.message);
            rejectedOffers.push({sequence: offer.record.captureSequence, recordId: offer.record.id, code: error.message});
          }
        }
      } finally { this.nativeBatch = false; }
      const nativeWatermark = this.snapshot().watermark;
      const receipt: InspectionBatchReceipt = {id, digest, firstSequence: offers[0]!.record.captureSequence,
        lastSequence: offers.at(-1)!.record.captureSequence, persisted, duplicates, rejected,
        watermark: nativeWatermark + 1, nativeWatermark, precommitMs: performance.now() - started, rejectedOffers};
      this.statement("INSERT INTO batch_receipts VALUES (?,?,?)").run(id, digest, JSON.stringify(receipt));
      this.updateCoverage({captured: before.captured + persisted, dropped: health.dropped, rejected: health.rejected + progress.native.rejected + rejected,
        limitations: [...limitations], recording: {...progress, ingress: health, native: {
          persisted: progress.native.persisted + persisted, duplicates: progress.native.duplicates + duplicates,
          rejected: progress.native.rejected + rejected, lastReceipt: receipt, target: nativeWatermark,
          transactionMaxMs: Math.max(progress.native.transactionMaxMs, this.nativeTransactionMaxMs)}}});
      return receipt;
    })();
    this.nativeTransactionMaxMs = Math.max(this.nativeTransactionMaxMs, performance.now() - transactionStarted);
    this.recordTiming("nativeBatch", performance.now() - started);
    return receipt;
  }

  updateIngress(health: InspectionIngressHealth): void {
    const progress = this.snapshot().recording!;
    if (health.revision < progress.ingress.revision) return;
    if (health.revision === progress.ingress.revision &&
        JSON.stringify(health) === JSON.stringify(progress.ingress) &&
        progress.native.transactionMaxMs === this.nativeTransactionMaxMs &&
        JSON.stringify(progress.timings) === JSON.stringify(this.timings)) return;
    this.updateCoverage({dropped: health.dropped, rejected: health.rejected + progress.native.rejected,
      recording: {...progress, ingress: health, native: {...progress.native, transactionMaxMs: this.nativeTransactionMaxMs}}});
  }

  writeProjection(records: readonly InspectionTelemetryWrite[], projection: InspectionRecordingProgress["projection"], dropped: number): void {
    const started = performance.now();
    try {
      this.writeBatch(() => {
        for (const record of records) this.writeTelemetry(record);
        this.updateCoverage({recording: {...this.snapshot().recording!, projection}, telemetryDropped: dropped});
      });
    } finally { this.recordTiming("projectionWrite", performance.now() - started); }
  }

  recordTiming(stage: InspectionTimingStage, ms: number): void {
    const previous = this.timings[stage];
    this.timings = {...this.timings, [stage]: {count: previous.count + 1, totalMs: previous.totalMs + ms, maxMs: Math.max(previous.maxMs, ms)}};
  }

  private validateFlow(record: InspectionRecord): void {
    if (record.payload.kind === "flow_definition") {
      const definition = record.payload.definition;
      const row = this.db.prepare("SELECT digest, record_id FROM flow_definitions WHERE definition_key=?").get(flowDefinitionKey(definition)) as Row | undefined;
      if (row && (row.digest !== definition.contentDigest || row.record_id !== record.id)) throw new Error("inspection_flow_definition_conflict");
      return;
    }
    if (!isFlowRecord(record)) return;
    const observation = record.payload.observation;
    const watermark = this.snapshot().watermark;
    const invocation = this.flowRecords({watermark,invocationId:observation.invocationId,eventKind:"invocation_entered",limit:1})[0];
    if (invocation?.payload.kind === "flow_invocation") {
      const original = invocation.payload.observation;
      if (original.runId !== observation.runId || flowDefinitionKey(original.definition) !== flowDefinitionKey(observation.definition) || original.definition.contentDigest !== observation.definition.contentDigest || observation.kind === "invocation_entered") throw new Error("inspection_flow_invocation_conflict");
    }
    if ("stepExecutionId" in observation) {
      const entries = this.flowRecords({watermark,occurrenceId:observation.stepExecutionId,eventKind:"step_entered",limit:1});
      const original = entries[0]?.payload;
      if (original?.kind === "flow_step" && (observation.kind === "step_entered" || original.observation.invocationId !== observation.invocationId || original.observation.stepId !== observation.stepId)) throw new Error("inspection_flow_occurrence_conflict");
      if (observation.kind === "step_exited" && this.flowRecords({watermark,occurrenceId:observation.stepExecutionId,eventKind:"step_exited",limit:1}).length) throw new Error("inspection_flow_occurrence_conflict");
    }
    if (observation.kind === "invocation_exited" && this.flowRecords({watermark,invocationId:observation.invocationId,eventKind:"invocation_exited",limit:1}).length) throw new Error("inspection_flow_invocation_conflict");
    const definitionRecord = this.flowDefinition(observation.definition, watermark);
    if (!definitionRecord || definitionRecord.payload.kind !== "flow_definition") return;
    const definition = definitionRecord.payload.definition;
    if (definition.contentDigest !== observation.definition.contentDigest) throw new Error("inspection_flow_definition_mismatch");
    if ("stepId" in observation) {
      const step = definition.steps.find(step => step.id === observation.stepId);
      if (!step || (observation.kind === "constraint" && !step.checks.includes(observation.checkId))) throw new Error("inspection_flow_step_invalid");
    }
    if (observation.kind === "link" && observation.relation === "next") {
      const edge = definition.transitions.find(edge => edge.id === observation.transitionId);
      if (!edge || [observation.from,observation.to].some(ref => ref.invocationId !== observation.invocationId || ref.runId !== observation.runId || ref.owner !== definition.owner || ref.stepExecutionId === null)) throw new Error("inspection_flow_edge_invalid");
      for (const [ref,stepId] of [[observation.from,edge.from],[observation.to,edge.to]] as const) {
        const endpoint = this.flowRecords({watermark,occurrenceId:ref.stepExecutionId!,eventKind:"step_entered",limit:1})[0]?.payload;
        if (endpoint?.kind === "flow_step" && endpoint.observation.stepId !== stepId) throw new Error("inspection_flow_edge_invalid");
      }
    }
  }

  flowDefinition(ref: {owner: string; id: string; revision: string}, watermark: number): InspectionRecord | null {
    const row = this.db.prepare("SELECT record_id FROM flow_definitions WHERE definition_key=? AND sequence<=?").get(flowDefinitionKey(ref), watermark) as Row | undefined;
    return row ? this.record(String(row.record_id), watermark) : null;
  }

  flowRecords(input: {watermark: number; runId?: string; invocationId?: string; occurrenceId?: string; stepId?: string; eventKind?: string; after?: number; limit?: number}): InspectionRecord[] {
    const clauses = ["f.sequence<=?", "f.sequence>?"];
    const args: (number | string)[] = [input.watermark, input.after ?? 0];
    for (const [column,value] of [["run_id",input.runId],["invocation_id",input.invocationId],["occurrence_id",input.occurrenceId],["step_id",input.stepId],["event_kind",input.eventKind]]) {
      if (value !== undefined) { clauses.push(`f.${column}=?`); args.push(value); }
    }
    return (this.db.prepare(`SELECT r.value FROM flow_records f JOIN records r ON r.sequence=f.sequence WHERE ${clauses.join(" AND ")} ORDER BY f.sequence LIMIT ?`).all(...args, Math.min(input.limit ?? 101, 501)) as Row[]).map(row => JSON.parse(String(row.value)));
  }

  flowStatistics(invocationId: string, watermark: number): {stepId: string; visits: number; exits: number; failed: number}[] {
    return (this.db.prepare("SELECT step_id, SUM(event_kind='step_entered') visits, SUM(event_kind='step_exited') exits, SUM(event_kind='step_exited' AND json_extract(r.value,'$.payload.observation.disposition')='failed') failed FROM flow_records f JOIN records r ON r.sequence=f.sequence WHERE f.invocation_id=? AND f.sequence<=? AND f.step_id IS NOT NULL GROUP BY f.step_id LIMIT 128").all(invocationId, watermark) as Row[])
      .map(row => ({stepId: String(row.step_id), visits: Number(row.visits), exits: Number(row.exits), failed: Number(row.failed)}));
  }

  flowTransitions(invocationId: string, watermark: number): {transitionId: string; traversals: number}[] {
    return (this.db.prepare("SELECT json_extract(r.value,'$.payload.observation.transitionId') transition_id, COUNT(*) traversals FROM flow_records f JOIN records r ON r.sequence=f.sequence WHERE f.invocation_id=? AND f.sequence<=? AND f.event_kind='link' AND json_extract(r.value,'$.payload.observation.relation')='next' GROUP BY transition_id LIMIT 512").all(invocationId, watermark) as Row[])
      .map(row => ({transitionId: String(row.transition_id), traversals: Number(row.traversals)}));
  }

  writeTelemetry(input: InspectionTelemetryWrite): void {
    this.db.transaction(() => {
      const table = input.kind === "span" ? "telemetry_spans" : "telemetry_logs";
      if (this.db.prepare(`SELECT id FROM ${table} WHERE id=?`).get(input.id)) return;
      const sequence = nextSequence(this.snapshot().watermark);
      this.db.prepare(`INSERT INTO ${table} VALUES (?, ?, ?, ?, ?)`).run(input.id, sequence, input.traceId, input.spanId, input.data);
      this.db.prepare("INSERT INTO telemetry_correlations VALUES (?, ?, ?, ?, ?)").run(input.id, sequence, input.recordId, input.subjectKey, input.kind);
      this.db.prepare("UPDATE dataset SET watermark=? WHERE id=1").run(sequence);
    })();
  }

  updateCoverage(change: Partial<InspectionCoverage>): void {
    this.db.transaction(() => {
      const previous = this.snapshot();
      const next = { ...previous, ...change, watermark: nextSequence(previous.watermark), heartbeat: new Date().toISOString() };
      if (next.recording) next.recording = {...next.recording, timings: this.timings,
        native: {...next.recording.native, transactionMaxMs: Math.max(next.recording.native.transactionMaxMs, this.nativeTransactionMaxMs)},
        projection: {...next.recording.projection, sliceMaxMs: Math.max(next.recording.projection.sliceMaxMs, this.timings.projectionSlice.maxMs)}};
      this.db.prepare("INSERT INTO capture_issues VALUES (?, ?)").run(next.watermark, JSON.stringify(next));
      this.db.prepare("UPDATE dataset SET watermark=?, coverage=? WHERE id=1").run(next.watermark, JSON.stringify(next));
    })();
  }

  records(input: { watermark: number; after?: number; limit?: number; runId?: string; runIds?: readonly string[]; owner?: string; kind?: string; subjectKey?: string; subjectKind?: string; intervalStarts?: boolean; nativeCategories?: readonly string[] }): InspectionRecord[] {
    const clauses = ["sequence <= ?", "sequence > ?"];
    const values: (string | number)[] = [input.watermark, input.after ?? 0];
    for (const [column, value] of [["run_id", input.runId], ["owner", input.owner], ["kind", input.kind], ["subject_key", input.subjectKey], ["subject_kind", input.subjectKind]]) {
      if (value !== undefined) { clauses.push(`${column} = ?`); values.push(value); }
    }
    if (input.runIds) { clauses.push(`run_id IN (${input.runIds.map(() => "?").join(",") || "NULL"})`); values.push(...input.runIds); }
    if (input.intervalStarts) clauses.push("kind='interval' AND json_extract(value,'$.payload.phase')='started'");
    if (input.nativeCategories) {
      clauses.push(`kind='native_fact' AND json_extract(value,'$.payload.category') IN (${input.nativeCategories.map(()=>"?").join(",") || "NULL"})`);
      values.push(...input.nativeCategories);
    }
    return (this.db.prepare(`SELECT value FROM records WHERE ${clauses.join(" AND ")} ORDER BY sequence LIMIT ?`).all(...values, Math.min(input.limit ?? 100, 501)) as Row[]).map((row) => JSON.parse(String(row.value)));
  }

  measurementRecords(watermark:number,after:number,runIds:readonly string[],limit:number):InspectionRecord[] {
    if(!runIds.length||runIds.length>64||limit<1||limit>101)throw new Error("inspection_query_invalid");
    // Indexed bounded branches; no private payload traversal and no full-history materialization.
    const rows=["work_measurement","work_timing"].flatMap(kind=>this.statement(`SELECT value FROM records WHERE kind=? AND sequence>? AND sequence<=? AND run_id IN (${runIds.map(()=>"?").join(",")}) ORDER BY sequence LIMIT ?`)
      .all(kind,after,watermark,...runIds,limit) as {value:string}[]).map(row=>JSON.parse(row.value) as InspectionRecord);
    return rows.sort((a,b)=>a.commitSequence-b.commitSequence).slice(0,limit);
  }

  conversationDeliveries(requestKey: string, watermark: number, after: number, limit: number): InspectionRecord[] {
    const rows = this.statement(`SELECT DISTINCT r.sequence, r.value FROM relations l JOIN records r ON r.id=l.record_id
      WHERE l.to_key=? AND l.kind='includes' AND l.sequence<=? AND r.sequence>? AND r.sequence<=?
        AND r.kind='conversation' AND json_extract(r.value,'$.payload.stage')='included'
      ORDER BY r.sequence LIMIT ?`).all(requestKey, watermark, after, watermark, Math.min(limit, 501)) as Row[];
    return rows.map(row => JSON.parse(String(row.value)));
  }

  contextEvidence(requestKey: string, watermark: number, after: number, limit: number): InspectionRecord[] {
    const rows = this.statement(`SELECT DISTINCT r.sequence, r.value FROM relations l JOIN records r ON r.id=l.record_id
      WHERE (l.to_key=? OR l.from_key=?) AND l.sequence<=? AND r.sequence>? AND r.sequence<=?
        AND (r.kind IN ('context_planning','working_view','working_selection','native_group')
          OR r.kind='event' AND json_extract(r.value,'$.payload.name') IN
            ('context_generation.basis_bound','context_assessment.basis_bound','context_assessment.generation_bound'))
      ORDER BY r.sequence LIMIT ?`).all(requestKey, requestKey, watermark, after, watermark, Math.min(limit, 501)) as Row[];
    return rows.map(row => JSON.parse(String(row.value)));
  }

  subjectFacts(keys: readonly string[], watermark: number): InspectionRecord[] {
    if (!keys.length) return [];
    if (keys.length > 500) throw new Error("inspection_query_invalid");
    const rows = this.db.prepare(`WITH snapshots AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY subject_key,kind ORDER BY sequence) first_kind,
        ROW_NUMBER() OVER (PARTITION BY subject_key,kind ORDER BY sequence DESC) last_kind
      FROM records WHERE sequence<=? AND subject_key IN (${keys.map(() => "?").join(",")})
    ), ranked AS (
      SELECT value, sequence, ROW_NUMBER() OVER (PARTITION BY subject_key ORDER BY sequence) n,
        COUNT(*) OVER (PARTITION BY subject_key) total
      FROM snapshots WHERE subject_kind<>'run' OR kind<>'snapshot' OR first_kind=1 OR last_kind=1
    ) SELECT value FROM ranked WHERE n<=32 OR n>total-33 ORDER BY sequence`).all(watermark, ...keys) as Row[];
    return rows.map(row => JSON.parse(String(row.value)));
  }

  intervalEnds(start: InspectionRecord, watermark: number): InspectionRecord[] {
    if (start.payload.kind !== "interval") return [];
    const rows = this.db.prepare(`SELECT value FROM records WHERE subject_key=? AND sequence>? AND sequence<=? AND kind='interval'
      AND json_extract(value,'$.payload.activity')=? AND json_extract(value,'$.payload.clock')=? ORDER BY sequence LIMIT 2`)
      .all(inspectionSubjectKey(start.subject), start.commitSequence, watermark, start.payload.activity, start.payload.clock) as Row[];
    return rows.map(row => JSON.parse(String(row.value)));
  }

  hasUnpairedIntervalEnd(watermark: number, runIds?: readonly string[], subjectKey?: string): boolean {
    const clauses=["sequence<=?","kind='interval'"];const args:(string|number)[]=[watermark];
    if(runIds) {clauses.push(`run_id IN (${runIds.map(()=>"?").join(",") || "NULL"})`);args.push(...runIds);}
    if(subjectKey) {clauses.push("subject_key=?");args.push(subjectKey);}
    const row=this.db.prepare(`WITH intervals AS (
      SELECT json_extract(value,'$.payload.phase') phase,
        LAG(json_extract(value,'$.payload.phase')) OVER (PARTITION BY subject_key,json_extract(value,'$.payload.activity'),json_extract(value,'$.payload.clock') ORDER BY sequence) previous
      FROM records WHERE ${clauses.join(" AND ")}
    ) SELECT 1 FROM intervals WHERE phase='settled' AND (previous IS NULL OR previous<>'started') LIMIT 1`).get(...args);
    return row!==undefined;
  }

  clockHorizon(clock: string, watermark: number): string | null {
    const row = this.db.prepare("SELECT MAX(occurred_at) time FROM records WHERE sequence<=? AND kind='interval' AND json_extract(value,'$.payload.clock')=?")
      .get(watermark, clock) as Row;
    return row.time === null ? null : String(row.time);
  }

  record(id: string, watermark: number): InspectionRecord | null {
    const row = this.db.prepare("SELECT value FROM records WHERE id=? AND sequence<=?").get(id, watermark) as Row | undefined;
    return row ? JSON.parse(String(row.value)) : null;
  }
  verifiedRecord(id:string,watermark:number):InspectionRecord|null {
    const row=this.statement("SELECT sequence,fingerprint,value FROM records WHERE id=? AND sequence<=?").get(id,watermark) as Row|undefined;
    if(!row)return null;
    try {const record=JSON.parse(String(row.value)) as InspectionRecord;validateRecordStructure(record);
      if(record.id!==id||record.commitSequence!==row.sequence||recordFingerprint(record)!==row.fingerprint)throw new Error();return record;
    } catch {throw new Error("inspection_dataset_corrupt");}
  }
  contentRecord(id:string,watermark:number):string|null {
    const row=this.statement("SELECT record_id FROM contents WHERE id=? AND sequence<=?").get(id,watermark) as Row|undefined;
    return row?String(row.record_id):null;
  }

  latest(subjectKey: string, watermark: number, kind?: string): InspectionRecord | null {
    const row = (kind
      ? this.db.prepare("SELECT value FROM records WHERE subject_key=? AND sequence<=? AND kind=? ORDER BY sequence DESC LIMIT 1").get(subjectKey, watermark, kind)
      : this.db.prepare("SELECT value FROM records WHERE subject_key=? AND sequence<=? ORDER BY (subject_kind='run' AND kind='snapshot') DESC, (kind='definition') DESC, sequence DESC LIMIT 1").get(subjectKey, watermark)) as Row | undefined;
    return row ? JSON.parse(String(row.value)) : null;
  }

  material(subjectKey: string, watermark: number): InspectionRecord | null {
    const row = this.db.prepare("SELECT value FROM records WHERE subject_key=? AND sequence<=? AND json_array_length(value,'$.contents')>0 ORDER BY sequence DESC LIMIT 1")
      .get(subjectKey, watermark) as Row | undefined;
    return row ? JSON.parse(String(row.value)) : null;
  }

  subjects(watermark: number, kind?: string, after = 0, limit = 100, runIds?: readonly string[]): InspectionRecord[] {
    const payload = kind === "run" ? "AND kind='snapshot'" : kind === "definition" ? "AND kind='definition'" : kind === "request" ? "AND kind='request'" : kind === "model-activity" ? "AND kind='native_interaction'" : "";
    const filter = runIds ? `AND run_id IN (${runIds.map(() => "?").join(",") || "NULL"})` : "";
    return (this.db.prepare(`SELECT r.value FROM records r JOIN (SELECT subject_key, MAX(sequence) sequence FROM records WHERE sequence<=? ${kind ? "AND subject_kind=?" : ""} ${payload} ${filter} GROUP BY subject_key) latest ON r.sequence=latest.sequence WHERE r.sequence>? ORDER BY r.sequence LIMIT ?`).all(watermark, ...(kind ? [kind] : []), ...(runIds ?? []), after, Math.min(limit, 501)) as Row[]).map((row) => JSON.parse(String(row.value)));
  }

  relations(watermark: number, subjectKey: string | null, kinds: readonly string[] = [], after = 0, limit = 500, runIds?: readonly string[]): import("../records/index.js").InspectionLink[] {
    const clauses = ["sequence<=?", "sequence>?"];
    const args: (string | number)[] = [watermark, after];
    if (subjectKey !== null) { clauses.push("(from_key=? OR to_key=?)"); args.push(subjectKey, subjectKey); }
    if (kinds.length > 0) { clauses.push(`kind IN (${kinds.map(() => "?").join(",")})`); args.push(...kinds); }
    if (runIds) {
      const placeholders = runIds.map(() => "?").join(",") || "NULL";
      clauses.push(`(json_extract(value,'$.from.runId') IN (${placeholders}) OR json_extract(value,'$.to.runId') IN (${placeholders}))`);
      args.push(...runIds,...runIds);
    }
    return (this.db.prepare(`SELECT value FROM relations WHERE ${clauses.join(" AND ")} ORDER BY sequence, id LIMIT ?`).all(...args, limit) as Row[]).map((row) => JSON.parse(String(row.value)));
  }

  content(id: string, watermark: number): InspectionContentDescriptor | null {
    validateOpaqueId(id);
    const row = this.db.prepare("SELECT value FROM contents WHERE id=? AND sequence<=?").get(id, watermark) as Row | undefined;
    return row ? JSON.parse(String(row.value)) : null;
  }

  readContent(id: string, watermark: number, offset: number, length: number): { descriptor: InspectionContentDescriptor; text: string; offset: number; nextOffset: number | null } | null {
    const descriptor = this.content(id, watermark);
    if (!descriptor) return null;
    if (descriptor.availability !== "present") return { descriptor, text: "", offset, nextOffset: null };
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 4 || length > 256 * 1024) throw new Error("inspection_query_invalid");
    const body = this.statement("SELECT b.id, b.digest, b.byte_length, b.ranges, length(b.bytes) AS actual_length FROM contents c JOIN bodies b ON b.id=c.body_id WHERE c.id=? AND c.sequence<=?").get(id, watermark) as {id:number;digest:string;byte_length:number;ranges:string;actual_length:number} | undefined;
    if (!body) return { descriptor: { ...descriptor, availability: "unavailable", unavailableReason: "content_missing" }, text: "", offset, nextOffset: null };
    const corrupt = () => ({descriptor: {...descriptor, availability: "unavailable" as const, unavailableReason: "content_integrity_failed"}, text: "", offset, nextOffset: null});
    if (body.byte_length < 0 || body.byte_length > 8 * 1024 * 1024 || body.byte_length !== descriptor.retainedBytes || body.actual_length !== body.byte_length || body.digest !== descriptor.digest || body.ranges.length > 16384 || inspectionContentHash(body.ranges) !== descriptor.rangeDigest) return corrupt();
    let ranges: InspectionContentRanges;
    try { ranges = JSON.parse(body.ranges) as InspectionContentRanges; } catch { return corrupt(); }
    if (ranges.digest !== descriptor.digest || ranges.bytes !== body.byte_length || ranges.chunkBytes !== INSPECTION_RANGE_BYTES || !Array.isArray(ranges.chunks) || ranges.chunks.length !== Math.ceil(body.byte_length / INSPECTION_RANGE_BYTES)) return corrupt();
    if (offset > body.byte_length) throw new Error("inspection_query_invalid");
    const first = Math.floor(offset / INSPECTION_RANGE_BYTES);
    const start = first * INSPECTION_RANGE_BYTES;
    const wantedEnd = Math.min(body.byte_length, offset + length);
    // One lookahead byte establishes the UTF-8 boundary; verify its whole range too.
    const stop = Math.min(body.byte_length, Math.ceil(Math.min(body.byte_length, wantedEnd + 1) / INSPECTION_RANGE_BYTES) * INSPECTION_RANGE_BYTES);
    const bytes = this.statement("SELECT substr(bytes,?,?) AS bytes FROM bodies WHERE id=?").get(start + 1, stop - start, body.id) as {bytes:Buffer};
    this.readWork.bodyReads++; this.readWork.loadedBodyBytes += bytes.bytes.length;
    if (bytes.bytes.length !== stop - start) return corrupt();
    for (let at = start; at < stop; at += INSPECTION_RANGE_BYTES)
      if (inspectionContentHash(bytes.bytes.subarray(at - start, Math.min(at + INSPECTION_RANGE_BYTES, stop) - start)) !== ranges.chunks[at / INSPECTION_RANGE_BYTES]) return corrupt();
    const local = offset - start;
    if (offset < body.byte_length && (bytes.bytes[local]! & 0xc0) === 0x80) throw new Error("inspection_query_invalid");
    let end = wantedEnd - start;
    while (end > local && end + start < body.byte_length && (bytes.bytes[end]! & 0xc0) === 0x80) end--;
    this.readWork.returnedBodyBytes += end - local;
    return { descriptor, text: bytes.bytes.subarray(local, end).toString("utf8"), offset, nextOffset: end + start < body.byte_length ? end + start : null };
  }

  telemetry(watermark: number, subjectKey: string | null, limit = 100, after = 0, runIds?: readonly string[]): { kind: string; sequence: number; recordId: unknown; subjectKey: unknown; value: unknown }[] {
    const values: { kind: string; sequence: number; recordId: unknown; subjectKey: unknown; value: unknown }[] = [];
    for (const kind of ["span", "log"] as const) {
      const table = kind === "span" ? "telemetry_spans" : "telemetry_logs";
      const runFilter = runIds ? `AND EXISTS (SELECT 1 FROM records r WHERE r.sequence<=? AND r.subject_key=c.subject_key AND r.run_id IN (${runIds.map(()=>"?").join(",") || "NULL"}))` : "";
      const rows = this.db.prepare(`SELECT t.value, c.record_id, c.subject_key, t.sequence FROM ${table} t JOIN telemetry_correlations c ON c.id=t.id WHERE t.sequence<=? AND t.sequence>? ${subjectKey ? "AND c.subject_key=?" : ""} ${runFilter} ORDER BY t.sequence LIMIT ?`).all(watermark, after, ...(subjectKey ? [subjectKey] : []), ...(runIds ? [watermark,...runIds] : []), limit) as Row[];
      values.push(...rows.map((row) => ({ kind, sequence: Number(row.sequence), recordId: row.record_id, subjectKey: row.subject_key, value: JSON.parse(String(row.value)) })));
    }
    return values.sort((left, right) => left.sequence - right.sequence).slice(0, limit);
  }

  size(): number {
    return ["inspection.sqlite", "inspection.sqlite-wal", "inspection.sqlite-shm"].reduce((total, name) => {
      const file = join(this.directory, name);
      return total + (existsSync(file) ? statSync(file).size : 0);
    }, 0);
  }
  checkpoint(): void { this.db.pragma("wal_checkpoint(PASSIVE)"); }
  close(): void { this.db.close(); }
}

function nextSequence(value: number): number {
  if (!Number.isSafeInteger(value) || value >= Number.MAX_SAFE_INTEGER) throw new Error("inspection_sequence_exhausted");
  return value + 1;
}

function recordFingerprint(record:InspectionRecord):string {
  return createHash("sha256").update(JSON.stringify({subject:record.subject,payload:record.payload,links:record.links,contents:record.contents,occurredAt:record.occurredAt,ownerSequence:record.ownerSequence})).digest("hex");
}
function validateRecordStructure(record:InspectionRecord):void {
  validateInspectionInput({...record,contents:record.contents.map(content=>{
    const mediaType=content.mediaType;if(mediaType!=="application/json"&&mediaType!=="text/plain")throw new TypeError("inspection_content_media_type_invalid");
    return {name:content.name,class:content.class,stage:content.stage,mediaType,value:null};
  })});
}

function flowDefinitionKey(ref: {owner: string; id: string; revision: string}): string { return JSON.stringify([ref.owner, ref.id, ref.revision]); }
function isFlowRecord(record: InspectionRecord): record is InspectionRecord & {payload: Extract<InspectionRecord["payload"], {kind: "flow_invocation" | "flow_step" | "flow_constraint" | "flow_link"}>} {
  return ["flow_invocation", "flow_step", "flow_constraint", "flow_link"].includes(record.payload.kind);
}
