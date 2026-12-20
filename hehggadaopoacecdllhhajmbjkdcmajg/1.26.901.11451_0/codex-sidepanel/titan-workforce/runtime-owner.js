const clone=v=>v==null?v:JSON.parse(JSON.stringify(v));
function conversationCandidate(tab){
 if(!tab||tab.incognito||!Number.isSafeInteger(tab.id)||typeof tab.url!=="string")return null;
 try{
  const u=new URL(tab.url);
  if(u.origin!=="https://chatgpt.com")return null;
  const m=u.pathname.match(/^\/c\/([^/?#]+)/);
  if(!m)return null;
  return {tabId:tab.id,title:tab.title||"",url:tab.url,key:u.origin+"/c/"+m[1],conversationId:m[1],active:!!tab.active,windowId:tab.windowId??null};
 }catch{return null}
}
export const RUNTIME_ALARM="titan-workforce-runtime-tick";
export const SINGLE_TAB_TASK_ALARM="titan-single-tab-task-tick";

export class TitanRuntimeOwner{
 constructor({
  createRuntime,
  alarms=globalThis.chrome?.alarms,
  runtime=globalThis.chrome?.runtime,
  tabs=globalThis.chrome?.tabs,
  alarmName=RUNTIME_ALARM,
  periodInMinutes=1,
  notify=null
 }={}){
  if(typeof createRuntime!=="function")throw new Error("createRuntime is required");
  this.createRuntime=createRuntime;
  this.alarms=alarms;
  this.runtimeApi=runtime;
  this.tabs=tabs;
  this.alarmName=alarmName;
  this.periodInMinutes=Math.max(1,Number(periodInMinutes)||1);
  this.notify=typeof notify==="function"?notify:null;
  this.runtimePromise=null;
  this.api=null;
  this.instanceStartedAt=null;
  this.tickPromise=null;
 }
 async ensure(){
  if(this.api)return this.api;
  if(!this.runtimePromise){
   this.runtimePromise=Promise.resolve().then(()=>this.createRuntime()).then(api=>{
    this.api=api;
    this.instanceStartedAt=Date.now();
    return api;
   }).catch(error=>{
    this.runtimePromise=null;
    throw error;
   });
  }
  return this.runtimePromise;
 }
 async ensureAlarm(){
  if(!this.alarms?.get||!this.alarms?.create)return false;
  const existing=await this.alarms.get(this.alarmName);
  if(!existing)await this.alarms.create(this.alarmName,{periodInMinutes:this.periodInMinutes});
  return true;
 }
 async ensureSingleTabAlarm(api=this.api){
  if(!this.alarms?.get||!this.alarms?.create||!api?.singleTabTasks)return false;
  const taskState=api.singleTabTasks.status();
  const existing=await this.alarms.get(SINGLE_TAB_TASK_ALARM);
  if(!taskState.enabled||!taskState.conversation){
   if(existing)await this.alarms.clear?.(SINGLE_TAB_TASK_ALARM);
   return false;
  }
  const interval=taskState.retryPending?taskState.retryIntervalMinutes:taskState.intervalMinutes;
  const period=Math.max(1,Number(interval)||10);
  if(existing&&Number(existing.periodInMinutes)===period)return true;
  if(existing)await this.alarms.clear?.(SINGLE_TAB_TASK_ALARM);
  await this.alarms.create(SINGLE_TAB_TASK_ALARM,{delayInMinutes:period,periodInMinutes:period});
  return true;
 }
 async tick(reason="alarm"){
  if(this.tickPromise)return this.tickPromise;
  this.tickPromise=(async()=>{
   const api=await this.ensure();
   const stages=[["workforce",()=>api.liveChat.tick()],["single-tab",()=>api.singleTabTasks?.tick?.()],["single-tab-alarm",()=>this.ensureSingleTabAlarm(api)],["maintenance",()=>api.lifecycle?.run?.()]];
   for(const [stage,run] of stages){
    try{await run()}catch(error){
     const events=Array.isArray(api.state.runtimeFailures)?api.state.runtimeFailures:[];
     api.state.runtimeFailures=[...events,{at:Date.now(),stage,code:String(error?.code||"RUNTIME_FAILURE").slice(0,80)}].slice(-100);
    }
   }
   await api.save();
   const snapshot=this.snapshot(api);
   this.notify?.({type:"tick",reason,snapshot});
   return snapshot;
  })().finally(()=>{this.tickPromise=null});
  return this.tickPromise;
 }
 snapshot(api=this.api){
  if(!api)return null;
  const state=clone(api.state);
  return {
   owner:"background-service-worker",
   instanceStartedAt:this.instanceStartedAt,
   state,
   agents:Object.values(state.agents||{}),
   missions:Object.values(state.missions||{}),
   services:clone(api.services?.status?.()||{}),
   mcp:clone(api.mcp?.status?.()||null),
   capabilities:clone(api.capabilities?.status?.()||null),
   usage:clone(api.usageGovernor?.status?.()||null),
   recovery:clone(state.recovery||null),
   lifecycle:clone(state.lifecycle||null),
   mergePressure:api.mergeController?.state||null,
   readiness:clone(api.integration?.readiness?.()||null),
   diagnostics:clone(api.diagnostics?.()||null),
   conversationLifecycle:clone(api.conversationLifecycle?.status?.()||null),
   singleTabTasks:clone(api.singleTabTasks?.status?.()||null),
   metrics:clone(api.metrics?.()||null)
  };
 }
 async command(action,payload={}){
  const api=await this.ensure();
  let result;
  switch(action){
   case "snapshot": result=this.snapshot(api);break;
   case "arm": result=api.controller.arm();await api.save();break;
   case "disarm": result=api.controller.disarm(payload.reason||"remote");await api.save();break;
   case "emergencyStop": result=api.controller.emergencyStop(payload.reason||"remote");await api.save();break;
   case "clearEmergencyStop": result=api.controller.clearEmergencyStop({reconciled:!!payload.reconciled});await api.save();break;
   case "markReconciled": result=api.reconcileRecovery?await api.reconcileRecovery({evidence:payload.evidence||{}}):api.controller.markReconciled(payload.evidence||{});await api.save();break;
   case "reconcileAction": result=api.reconcileAction(payload.key,payload.result||{});await api.save();break;
   case "approvalDecide": result=api.approvals.decide(payload.id,payload.decision||{});await api.save();break;
   case "missionUpsert": result=api.missions.upsert(payload.mission||payload);await api.save();break;
   case "singleTabBind":{
    const conversation=await api.singleTabTasks.conversationService.currentConversation();
    result=await api.singleTabTasks.bind(conversation,{intervalMinutes:payload.intervalMinutes});
    await this.ensureSingleTabAlarm(api);
    await api.save();
    break;
   }
   case "singleTabStart": result=await api.singleTabTasks.start({intervalMinutes:payload.intervalMinutes});await this.ensureSingleTabAlarm(api);await api.save();break;
   case "singleTabPause": result=await api.singleTabTasks.pause(payload.reason||"manual");await this.ensureSingleTabAlarm(api);break;
   case "singleTabDiagnosticExport": result=api.singleTabTasks.diagnosticExport();break;
   case "singleTabReconcile": result=await api.singleTabTasks.reconcileSubmission();await this.ensureSingleTabAlarm(api);break;
   case "singleTabClear": result=await api.singleTabTasks.clear();await this.ensureSingleTabAlarm(api);break;
   case "missionEvidence": result=api.missions.recordEvidence(payload.id||payload.missionId,payload.evidence||payload);await api.save();break;
   case "missionOutcomeUncertain": result=api.missions.markOutcomeUncertain(payload.id||payload.missionId,payload);await api.save();break;
   case "missionRole": result=api.missions.setRole(payload.id||payload.missionId,payload.role,payload.binding);await api.save();break;
   case "missionSmartFlowState": result=api.missions.setSmartFlowState(payload.id||payload.missionId,payload.state,payload);await api.save();break;
   case "missionCheckpoint": result=api.missions.checkpoint(payload.id||payload.missionId,payload);await api.save();break;
   case "missionResume": result=api.missions.resume(payload.id||payload.missionId);break;
   case "discoverConversations":{
    const tabs=this.tabs?.query?await this.tabs.query({}):[];
    result=tabs.map(conversationCandidate).filter(Boolean).sort((a,b)=>Number(b.active)-Number(a.active)||a.title.localeCompare(b.title));
    break;
   }
   case "bindAgentConversation": result=await api.bindAgentConversation(payload.id||payload.workerId,payload.conversation||payload.tabId);break;
   case "bindConversation": result=await api.liveChat.bindConversation(payload.workerId,payload.conversation);break;
   case "conversationLifecycleStatus": result=api.conversationLifecycle?.status?.(payload.id||null)||null;break;
   case "rotateConversation": result=await api.conversationLifecycle.rotate(payload.id,{newConversation:payload.conversation||null,createIfMissing:payload.createIfMissing!==false,active:payload.active===true});break;
   case "startCycle": result=await api.liveChat.startCycle(payload.workerId,payload.contract||payload);break;
   case "submitCycleReview": result=await api.liveChat.submitCycleReview(payload);break;
   case "tick": result=await this.tick("command");break;
   case "usageStatus": result=api.usageGovernor?.status?.()||null;break;
   case "usageClearRestriction": result=api.usageGovernor?.clearRestriction?.()||null;await api.save();break;
   case "pauseAgent": result=api.controls.pauseAgent(payload.id,payload.reason);await api.save();break;
   case "resumeAgent": result=api.controls.resumeAgent(payload.id);await api.save();break;
   case "quarantineAgent": result=api.controls.quarantine(payload.id,payload.reason);await api.save();break;
   case "unquarantineAgent": result=api.controls.unquarantine(payload.id,{approved:payload.approved===true,reason:payload.reason||"cockpit"});await api.save();break;
   case "pauseSquad": result=api.controls.pauseSquad(payload.squad,payload.reason||"cockpit");await api.save();break;
   case "resumeSquad": result=api.controls.resumeSquad(payload.squad);await api.save();break;
   case "quarantineSquad": result=api.controls.quarantineSquad(payload.squad,payload.reason||"cockpit-squad");await api.save();break;
   case "unquarantineSquad": result=api.controls.unquarantineSquad(payload.squad,{approved:payload.approved===true,reason:payload.reason||"cockpit-squad-approval"});await api.save();break;
   case "quarantineAll": result=api.controls.quarantineAll(payload.reason||"cockpit-global");await api.save();break;
   case "unquarantineAll": result=api.controls.unquarantineAll({approved:payload.approved===true,reason:payload.reason||"cockpit-global-approval"});await api.save();break;
   case "pauseAll":{
    result=[];
    for(const slot of api.controller.registry.list())try{result.push(api.controls.pauseAgent(slot.id,payload.reason||"cockpit-global"))}catch{}
    await api.save();break;
   }
   case "resumeAll":{
    result=[];
    for(const slot of api.controller.registry.list())if(slot.control?.paused)try{result.push(api.controls.resumeAgent(slot.id))}catch{}
    await api.save();break;
   }
   case "diagnostics": result=api.diagnostics?.()||this.snapshot(api);break;
   default: throw new Error("Unknown workforce runtime command: "+action);
  }
  const snapshot=this.snapshot(api);
  this.notify?.({type:"command",action,snapshot});
  return {ok:true,result:clone(result),snapshot};
 }
 async suspend(){
  if(!this.api)return true;
  await this.api.finishSession?.();
  await this.api.save();
  return true;
 }
 dispose(){
  this.api?.dispose?.();
  this.api=null;
  this.runtimePromise=null;
  this.tickPromise=null;
 }
}


