import assert from "node:assert/strict";
import {createWorkforceState} from "./state.js";
import {TitanMissionControl} from "./mission-control.js";
import {OUTCOME_UNCERTAIN,SMARTFLOW_EVIDENCE_KINDS,SMARTFLOW_PRIMITIVES,SMARTFLOW_ROLE_SYMBOLS,SMARTFLOW_ROLES,SMARTFLOW_STATES,recordSmartFlowEvidence} from "./smartflow.js";

const state=createWorkforceState();
const audits=[];
const missions=new TitanMissionControl(state,{audit:(type,data)=>audits.push({type,data})});
const mission=missions.upsert({id:"smartflow-1",title:"Foundation proof",goal:"prove resume",primitive:"recovery"});

assert.deepEqual(SMARTFLOW_PRIMITIVES,["task","discovery","quality","adversarial","trust","continuity","recovery"]);
assert(SMARTFLOW_STATES.includes("uncertain"));
assert.deepEqual(SMARTFLOW_EVIDENCE_KINDS,["requested","attempted","observed","verified"]);
assert.deepEqual(SMARTFLOW_ROLES,["person","companion","adversary","judge"]);
assert.equal(SMARTFLOW_ROLE_SYMBOLS.judge,"J");
assert.equal(mission.smartFlow.primitive,"recovery");
assert.equal(mission.smartFlow.state,"queued");
assert.equal(mission.objective,"prove resume");
assert.deepEqual(mission.permissions,[]);
assert.deepEqual(mission.capabilities,[]);
assert.deepEqual(mission.resources,[]);

missions.setRole(mission.id,"judge",{capability:"provider-independent-judge",version:1});
assert.equal(mission.smartFlow.roles.judge.capability,"provider-independent-judge");

for(const kind of SMARTFLOW_EVIDENCE_KINDS){
 missions.recordEvidence(mission.id,{id:"send-1",kind,summary:kind,source:"test"});
}
assert.deepEqual(mission.smartFlow.evidence.map(x=>x.kind),SMARTFLOW_EVIDENCE_KINDS);
assert.throws(()=>recordSmartFlowEvidence(mission,{id:"send-1",kind:"attempted"}),error=>error?.code==="EVIDENCE_REGRESSION");

missions.setSmartFlowState(mission.id,"processing",{reason:"working"});
missions.setSmartFlowState(mission.id,"processed",{reason:"evidence collected"});
missions.setSmartFlowState(mission.id,"approved",{reason:"judge approved"});
mission.smartFlow.continuation={kind:"resume",next:"run acceptance checks"};
const checkpoint=missions.checkpoint(mission.id,{summary:"approved foundation",continuation:mission.smartFlow.continuation});
assert.equal(state.missionCheckpoints[checkpoint.id].missionId,mission.id);
assert.equal(mission.smartFlow.checkpointId,checkpoint.id);

const resume=missions.resume(mission.id);
assert.equal(resume.smartFlowState,"approved");
assert.equal(resume.checkpoint.id,checkpoint.id);
assert.equal(resume.continuation.next,"run acceptance checks");
assert.equal(resume.evidence.at(-1).kind,"verified");

const uncertainty=missions.markOutcomeUncertain(mission.id,{actionId:"send-2",reason:"bridge acknowledgement missing",details:{attempted:true}});
assert.equal(uncertainty.code,OUTCOME_UNCERTAIN);
assert.equal(mission.smartFlow.state,"uncertain");
assert.equal(state.controls.armed,false);
assert.equal(state.controls.requiresReconciliation,true);
assert.equal(missions.resume(mission.id).requiresPerson,true);
assert.equal(missions.resume(mission.id).uncertain.code,OUTCOME_UNCERTAIN);
assert(audits.some(x=>x.type==="mission-outcome-uncertain"));

const continued=missions.upsert({id:mission.id,title:mission.title,goal:mission.goal});
assert.equal(continued.smartFlow.state,"uncertain","partial upsert preserves SmartFlow state");
assert.equal(continued.smartFlow.evidence.length,4,"partial upsert preserves evidence");

console.log("SmartFlow foundation test PASS");

