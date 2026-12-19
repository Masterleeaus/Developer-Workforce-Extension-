const clone=value=>value==null?value:JSON.parse(JSON.stringify(value));
const now=()=>Date.now();

export const SMARTFLOW_PRIMITIVES=Object.freeze([
 "task","discovery","quality","adversarial","trust","continuity","recovery"
]);
export const SMARTFLOW_EVIDENCE_KINDS=Object.freeze([
 "requested","attempted","observed","verified"
]);
export const SMARTFLOW_ROLES=Object.freeze(["person","companion","adversary","judge"]);
export const SMARTFLOW_ROLE_SYMBOLS=Object.freeze({person:"+1",companion:"0",adversary:"-1",judge:"J"});
export const SMARTFLOW_STATES=Object.freeze([
 "queued","processing","processed","approved","continuation",
 "uncertain","needs-person","blocked","complete","verified","cancelled","superseded"
]);
export const OUTCOME_UNCERTAIN="OUTCOME_UNCERTAIN";

const EVIDENCE_RANK=Object.fromEntries(SMARTFLOW_EVIDENCE_KINDS.map((kind,index)=>[kind,index]));
const TERMINAL=new Set(["complete","verified","cancelled","superseded"]);

export function smartFlowStateForMissionStatus(status){
 const value=String(status||"queued").toLowerCase();
 if(SMARTFLOW_STATES.includes(value))return value;
 if(["research","building","verification","runtime-verification","repair"].includes(value))return "processing";
 if(["ready-for-codex","approved","implementation-approved"].includes(value))return "approved";
 if(["redirected","continue","continuation"].includes(value))return "continuation";
 if(["blocked","needs-person","attention"].includes(value))return value;
 if(["complete","verified","cancelled","superseded"].includes(value))return value;
 return "processing";
}

export function createSmartFlow(input={},status="queued"){
 const raw=input&&typeof input==="object"?input:{};
 const state=SMARTFLOW_STATES.includes(raw.state)?raw.state:smartFlowStateForMissionStatus(status);
 const evidence=Array.isArray(raw.evidence)?raw.evidence.map(clone):[];
 const suppliedRoles=raw.roles&&typeof raw.roles==="object"&&!Array.isArray(raw.roles)?raw.roles:{};
 return {
  primitive:SMARTFLOW_PRIMITIVES.includes(raw.primitive)?raw.primitive:"task",
  state,
  uncertainty:raw.uncertainty?clone(raw.uncertainty):null,
  continuation:raw.continuation?clone(raw.continuation):null,
  checkpointId:raw.checkpointId||null,
  roles:Object.fromEntries(SMARTFLOW_ROLES.map(role=>[role,clone(suppliedRoles[role]||null)])),
  evidence,
  updatedAt:Number(raw.updatedAt)||now()
 };
}

export function setSmartFlowRole(mission,role,binding){
 const flow=requireMission(mission),key=String(role||"").toLowerCase();
 if(!SMARTFLOW_ROLES.includes(key))throw new Error("Unsupported SmartFlow role: "+key);
 flow.roles[key]=binding==null?null:clone(binding);flow.updatedAt=now();return clone(flow.roles[key]);
}

function requireMission(mission){
 if(!mission||typeof mission!=="object")throw new Error("Mission is required");
 if(!mission.id)throw new Error("Mission id is required");
 mission.smartFlow=createSmartFlow(mission.smartFlow,mission.status);
 return mission.smartFlow;
}

export function recordSmartFlowEvidence(mission,input={}){
 const flow=requireMission(mission);
 const kind=String(input.kind||"").toLowerCase();
 if(!SMARTFLOW_EVIDENCE_KINDS.includes(kind))throw new Error("Unsupported SmartFlow evidence kind: "+kind);
 const id=String(input.id||input.evidenceId||"").trim();
 if(!id)throw new Error("SmartFlow evidence id is required");
 const prior=flow.evidence.filter(x=>x?.id===id).sort((a,b)=>(EVIDENCE_RANK[a.kind]??-1)-(EVIDENCE_RANK[b.kind]??-1)).at(-1)||null;
 if(prior&&EVIDENCE_RANK[kind]<EVIDENCE_RANK[prior.kind]){
  const error=new Error(`Evidence cannot move from ${prior.kind} to ${kind}`);error.code="EVIDENCE_REGRESSION";throw error;
 }
 const record={
  id,kind,summary:String(input.summary||"").slice(0,2000),source:String(input.source||"runtime").slice(0,200),
  at:Number(input.at)||now(),details:input.details&&typeof input.details==="object"?clone(input.details):null
 };
 flow.evidence.push(record);
 flow.evidence=flow.evidence.slice(-500);
 flow.updatedAt=record.at;
 return clone(record);
}

export function setSmartFlowState(mission,state,{reason=null,uncertainty=null,continuation=null,at=now()}={}){
 const flow=requireMission(mission);
 if(!SMARTFLOW_STATES.includes(state))throw new Error("Unsupported SmartFlow state: "+state);
 if(TERMINAL.has(flow.state)&&flow.state!==state){
  const error=new Error(`Terminal SmartFlow state ${flow.state} cannot transition to ${state}`);error.code="SMARTFLOW_TERMINAL";throw error;
 }
 flow.state=state;flow.updatedAt=Number(at)||now();
 if(reason!=null)flow.stateReason=String(reason).slice(0,2000);
 if(uncertainty!==null)flow.uncertainty=uncertainty?clone(uncertainty):null;
 if(continuation!==null)flow.continuation=continuation?clone(continuation):null;
 return clone(flow);
}

export function markSmartFlowUncertain(mission,{actionId,reason,details={},at=now()}={}){
 const id=String(actionId||"").trim();
 if(!id)throw new Error("Uncertain action id is required");
 const uncertainty={code:OUTCOME_UNCERTAIN,actionId:id,reason:String(reason||"External outcome cannot be established").slice(0,2000),details:clone(details),at:Number(at)||now()};
 setSmartFlowState(mission,"uncertain",{reason:uncertainty.reason,uncertainty,at:uncertainty.at});
 return clone(uncertainty);
}

export function createMissionCheckpoint(mission,{continuation=null,evidenceIds=[],summary="",at=now()}={}){
 const flow=requireMission(mission);
 const checkpoint={
  id:`mission-checkpoint:${mission.id}:${Number(at)||now()}`,
  missionId:mission.id,at:Number(at)||now(),status:mission.status||null,
  smartFlowState:flow.state,summary:String(summary||"").slice(0,2000),
  continuation:clone(continuation||flow.continuation||null),
  evidenceIds:[...new Set((evidenceIds||[]).map(String).filter(Boolean))].slice(-100)
 };
 flow.checkpointId=checkpoint.id;flow.updatedAt=checkpoint.at;
 return checkpoint;
}

export function buildMissionResume(mission,checkpoint=null){
 const flow=requireMission(mission);
 return {
  missionId:mission.id,status:mission.status||null,smartFlowState:flow.state,
  uncertain:flow.state==="uncertain"?clone(flow.uncertainty):null,
  continuation:clone(flow.continuation),checkpoint:clone(checkpoint),
  evidence:clone(flow.evidence.slice(-20)),requiresPerson:flow.state==="needs-person"||flow.state==="uncertain"
 };
}

