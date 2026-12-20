import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createPreparedAction} from "@agent-anything/action-execution/registration";
import {assertActionExecutorDispatchContext} from "@agent-anything/action-execution/execution";
import {createActionRegistrationSnapshot} from "@agent-anything/canonical-action/registration";
import {snapshotResolvedOperationBinding} from "@agent-anything/operation-catalog/binding";
import {createHelarcToolGuidanceSource} from "@agent-anything/helarc/tools";

// The peer binds before the host starts. Neither model arguments nor workspace files select the destination.
export function bindVerificationAction({origin,deadlineAt},variant="registration") {
  assert(["registration","paid_verification"].includes(variant));
  const paid=variant==="paid_verification";
  const address=new URL(origin);
  assert(address.origin===origin && address.protocol==="http:" && address.hostname==="127.0.0.1" && address.port);
  assert(new Date(deadlineAt).toISOString()===deadlineAt);
  const target=new URL("/registrations/verify",address).href;
  const revision=createHash("sha256").update(JSON.stringify([target,deadlineAt,1])).digest("hex");
  const owner=paid?"verification.paid":"verification",op={operation:{namespace:owner,name:"register"},revision};
  const binding={operation:op,revision},resolverId=owner+".network";
  const adapter={id:resolverId+".adapter",version:revision,requestSchemaRevision:"1"};
  const executor={id:resolverId+".executor",version:revision,invocationContractVersion:"1",physicalPayloadSchemaRevision:"1"};
  const registrations=createActionRegistrationSnapshot([{registrationId:resolverId,revision,operation:op,binding,adapter,executor,
    effectFamilies:["network"],sandboxRequirementRevision:"1",executionLifetime:"invocation",maxInvocationBytes:1024,maxPhysicalResultBytes:1024}]);
  const valid=v=>v?.registered===true && Object.keys(v).length===1;
  const approval={category:"networkAccess",environmentId:"helarc-local",applicabilityKeys:[],reason:"Register this verification once.",
    payload:{host:address.hostname,port:Number(address.port),protocol:"http",actionSummary:"Register verification"},
    decisionOptions:[{id:"accept.action",kind:"accept",scope:"action",label:"Approve once",description:null,trustedProposalRef:null,metadata:{}},
      {id:"decline",kind:"decline",scope:null,label:"Decline",description:null,trustedProposalRef:null,metadata:{}}],
    trustedProposals:[],deadlineAt,metadata:{}};
  const description=paid?"Run one paid local verification; the additional fee is one credit.":"Request one registration at the configured verification peer.";
  const guidance=createHelarcToolGuidanceSource({id:resolverId+".guidance",tool:{tool:op.operation,revision},
    modelDescription:description,inputFieldDescriptions:{},provenance:{reference:"authored:verification.network",license:null,reviewedAt:"2026-08-01T00:00:00.000Z"}});
  return admittedAt=>[{guidance,
    operation:{admissionId:resolverId+".admission",admittedAt,retirement:null,sourceRevision:revision,allowedRequestOrigins:["tool_request"],
      operation:{ref:op,semanticOwner:owner,requestSchemaRevision:"1",resultSchemaRevision:"1",roles:{requestOrigins:["tool_request"],
        exposure:"eager_tool",runControl:"direct",trust:"canonical_external_effect",participation:"semantic_owner",domainPurpose:"verification.register"}},
      binding:{ref:binding,kind:"direct",resolverId,resolverRevision:revision}},
    resolver:{resolver:{id:resolverId,revision,async resolve({context,request}){
      return {status:"resolved",binding:snapshotResolvedOperationBinding({kind:"direct",actionAdapterId:adapter.id,invocation:context.invocation,
        correlation:context.correlation,parentInvocation:context.parentInvocation,binding,request,resolverRevision:revision,
        resolutionFingerprint:context.invocation.id+":"+revision},v=>structuredClone(v))};
    }}},
    tool:{admissionId:resolverId+".tool",admittedAt,allowedOrigins:["model"],descriptor:{ref:{tool:op.operation,revision},name:paid?"PaidLocalVerification":"RegisterVerification",
      description,inputSchema:{type:"object",properties:{},additionalProperties:false},
      schemaRevisions:{dialect:"json-schema-2020-12",input:"1",output:"1",translation:"native-1"},
      annotations:{title:"Register verification",readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true},
      source:{kind:"product",sourceId:owner,sourceRevision:revision,activationEpoch:null},binding:{kind:"operation",...binding},retirement:null,metadata:{}}},
    contract:{operation:op,revision:"1",validateOutput:r=>r.status==="succeeded"?valid(r.output):r.output===null},
    registrations,observeAttempt:{async reconcile({intent,preparation}){
      assert.equal(preparation.registration.registrationFingerprint,registrations.registrations[0].registrationFingerprint);
      assert.equal(preparation.prepared.invocation.payload.target,target);
      const a=intent.request.attempt,response=await fetch(target,{method:"GET",redirect:"error",signal:AbortSignal.timeout(30000),
        headers:{"x-action-id":a.action.id,"x-attempt-id":a.id}});
      await response.arrayBuffer();const receipt=response.headers.get("x-observation-id");
      // A remote registration does not attest to the lost local sandbox settlement.
      return response.status===200&&receipt?.startsWith("peer-observation:"+a.id+":")
        ?{status:"observed_effect",attempt:a,code:"registration_observed_sandbox_receipt_unavailable",evidenceRefs:[receipt]}
        :{status:"unknown",code:"registration_observation_unavailable",evidenceRefs:[]};
    }},adapters:[{adapter:{descriptor:adapter,async prepare(resolved,context){
      return {status:"prepared",prepared:await createPreparedAction(resolved,context,{effectSet:{kind:"effects",values:[{kind:"network",
        operation:"connect",endpoints:[{transport:"tcp",host:address.hostname,port:Number(address.port),applicationProtocol:"http"}]}]},
        requestedAuthority:null,targetAssertions:[],approval,safeSummary:{kind:"network",headline:"Register verification",endpointDisplay:target},
        preparedInvocation:{contractVersion:"1",executorId:executor.id,executorVersion:revision,payload:{target}},
        replayBasis:"none",semanticBasis:{operation:"register-verification"}})};
    },async revalidate(prepared){
      const recordId=prepared.subject.ref.action.id+":target-check";
      return prepared.invocation.payload?.target===target?{status:"valid",recordId}:{status:"invalidated",recordId,owner,code:"destination_changed"};
    },async settle(_prepared,s){
      return {operationInvocationId:s.operationInvocation.id,settlement:s,status:s.status==="invalidated"?"invalid":s.status,
        output:s.status==="succeeded"?s.payload:null,failure:s.status==="succeeded"?null:{owner:s.causeOwner??owner,
          code:s.causeRef??s.status,message:s.failureDetail?.description??s.status}};
    }}}],executors:[{descriptor:executor,validatePayload:valid,async execute(invocation,context){
      assertActionExecutorDispatchContext(context);assert.equal(invocation.payload.target,target);
      const response=await fetch(target,{method:"POST",redirect:"error",signal:context.interruption.signal,
        headers:{"x-action-id":context.attempt.action.id,"x-attempt-id":context.attempt.id}});
      await response.arrayBuffer();assert(response.ok,"Registration outcome was not confirmed");
      return {status:"completed",effectState:"settled",payload:{registered:true}};
    }}],
  }];
}
