import {normalizeMissionContract,validateMissionContract} from "./mission-contract.js";
import {buildMissionResume,createMissionCheckpoint,markSmartFlowUncertain,recordSmartFlowEvidence,setSmartFlowRole,setSmartFlowState,smartFlowStateForMissionStatus} from "./smartflow.js";

const TERMINAL=new Set(["complete","verified","cancelled","superseded"]);
const clone=value=>value==null?value:JSON.parse(JSON.stringify(value));
function assignmentError(message){const e=new Error(message);e.code="MISSION_ASSIGNMENT_CONTROLLER_REQUIRED";return e}

export class TitanMissionControl{
 constructor(state,{assignmentHandler=null,audit=()=>{}}={}){
  this.state=state;this.state.missions=this.state.missions||{};this.assignmentHandler=assignmentHandler;this.audit=audit;
 }
 setAssignmentHandler(handler){
  if(handler!=null&&typeof handler!=="function")throw new TypeError("assignment handler must be a function");
  this.assignmentHandler=handler;return this;
 }
 upsert(raw){
  const m=normalizeMissionContract(raw),v=validateMissionContract(m);if(!v.ok)throw new Error(v.errors.join("; "));
  const current=this.state.missions[m.id]||null;
  const assignedAgent=current?.assignedAgent||m.assignedAgent||null;
  const assignmentHistory=current?.assignmentHistory||m.assignmentHistory||[];
  const statusHistory=current?.statusHistory||m.statusHistory||[];
  const smartFlow=current?.smartFlow&&!raw?.smartFlow&&!raw?.smart_flow
   ?clone(current.smartFlow)
   :m.smartFlow;
  this.state.missions[m.id]={...current,...m,assignedAgent,assignmentHistory,statusHistory,smartFlow};
  this.state.updatedAt=Date.now();
  this.audit(current?"mission-updated":"mission-created",{missionId:m.id,status:this.state.missions[m.id].status,repository:m.repository||m.repo||null,priority:m.priority||null});
  return this.state.missions[m.id];
 }
 get(id){return this.state.missions[id]||null}
 list(){return Object.values(this.state.missions)}
 assign(id,agentId,options={}){
  if(!this.assignmentHandler)throw assignmentError("Mission assignment must use the Workforce Controller transaction");
  return this.assignmentHandler(id,agentId,options);
 }
 clearAssignment(id,reason="released"){
  const m=this.get(id);if(!m)return null;
  const agentId=m.assignedAgent,slot=agentId?this.state.agents?.[agentId]:null,at=Date.now();
  if(slot?.missionId===id){slot.missionId=null;slot.profileIds=[];slot.status="idle";slot.updatedAt=at}
  m.assignedAgent=null;m.updatedAt=at;
  m.assignmentHistory=[...(m.assignmentHistory||[]),{id:`release:${id}:${at}`,type:"released",from:agentId,to:null,at,source:"mission-control",reason}].slice(-100);
  this.state.updatedAt=at;this.audit("mission-assignment-cleared",{missionId:id,agentId,reason});return m;
 }
 transition(id,status,reason=null){
  const m=this.get(id);if(!m)throw new Error("Unknown mission "+id);
  const previous=m.status,at=Date.now();
  m.status=status;m.statusReason=reason;m.updatedAt=at;
  setSmartFlowState(m,smartFlowStateForMissionStatus(status),{reason,at});
  m.statusHistory=[...(m.statusHistory||[]),{from:previous,to:status,reason,at}].slice(-100);
  this.audit("mission-transition:"+status,{missionId:id,from:previous,to:status,reason});
  if(TERMINAL.has(status))this.clearAssignment(id,"terminal:"+status);
  this.state.updatedAt=at;return m;
 }
 recordEvidence(id,input={}){
  const m=this.get(id);if(!m)throw new Error("Unknown mission "+id);
  const evidence=recordSmartFlowEvidence(m,input);m.updatedAt=evidence.at;this.state.updatedAt=evidence.at;
  this.audit("mission-evidence-recorded",{missionId:id,evidenceId:evidence.id,kind:evidence.kind});return clone(evidence);
 }
 markOutcomeUncertain(id,input={}){
  const m=this.get(id);if(!m)throw new Error("Unknown mission "+id);
  const uncertainty=markSmartFlowUncertain(m,input);m.updatedAt=uncertainty.at;this.state.updatedAt=uncertainty.at;
  this.state.controls=this.state.controls||{};this.state.controls.armed=false;this.state.controls.requiresReconciliation=true;
  this.audit("mission-outcome-uncertain",{missionId:id,actionId:uncertainty.actionId,reason:uncertainty.reason});return clone(uncertainty);
 }
 setRole(id,role,binding){
  const m=this.get(id);if(!m)throw new Error("Unknown mission "+id);
  const value=setSmartFlowRole(m,role,binding);m.updatedAt=Date.now();this.state.updatedAt=m.updatedAt;
  this.audit("mission-smartflow-role",{missionId:id,role});return clone(value);
 }
 setSmartFlowState(id,state,options={}){
  const m=this.get(id);if(!m)throw new Error("Unknown mission "+id);
  const flow=setSmartFlowState(m,state,options);m.updatedAt=flow.updatedAt;this.state.updatedAt=flow.updatedAt;
  this.audit("mission-smartflow-state",{missionId:id,state,reason:options.reason||null});return clone(flow);
 }
 checkpoint(id,options={}){
  const m=this.get(id);if(!m)throw new Error("Unknown mission "+id);
  const checkpoint=createMissionCheckpoint(m,{
   ...options,
   evidenceIds:options.evidenceIds||m.smartFlow?.evidence?.map(x=>x.id)||[]
  });
  this.state.missionCheckpoints=this.state.missionCheckpoints&&typeof this.state.missionCheckpoints==="object"?this.state.missionCheckpoints:{};
  this.state.missionCheckpoints[checkpoint.id]=checkpoint;
  const ids=Object.keys(this.state.missionCheckpoints);if(ids.length>500)for(const old of ids.slice(0,ids.length-500))delete this.state.missionCheckpoints[old];
  m.updatedAt=checkpoint.at;this.state.updatedAt=checkpoint.at;
  this.audit("mission-checkpoint-created",{missionId:id,checkpointId:checkpoint.id});return clone(checkpoint);
 }
 resume(id){
  const m=this.get(id);if(!m)throw new Error("Unknown mission "+id);
  const checkpointId=m.smartFlow?.checkpointId||null;
  const checkpoint=checkpointId?this.state.missionCheckpoints?.[checkpointId]||null:null;
  return buildMissionResume(m,checkpoint);
 }
 cancel(id,reason="cancelled"){return this.transition(id,"cancelled",reason)}
 supersede(id,replacementId){const m=this.transition(id,"superseded","superseded by "+replacementId);m.supersededBy=replacementId;return m}
 complete(id,reason="complete"){return this.transition(id,"complete",reason)}
 verify(id,reason="verified"){return this.transition(id,"verified",reason)}
}

