#!/usr/bin/env node
import { createInterface } from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
const home = process.env.CODEX_HOME;
const file = path.join(home, 'fixture-threads.json');
let threads = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const save = () => fs.writeFileSync(file, JSON.stringify(threads));
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const event = (method,params) => send({method,params});
let active, timer, toolReply;
function finish(status='completed') { if (!active) return; clearTimeout(timer); const {threadId,turn}=active; turn.status=status; threads[threadId].turns.push(turn); save(); event('turn/completed',{threadId,turn}); active=null; }
createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params:p={},result}=JSON.parse(line);
 if (toolReply && id===toolReply.id && !method) { const respond=toolReply.respond; toolReply=undefined; return respond(result); }
 if (id==null || !method) return;
 const reply=result=>send({id,result});
 if(method==='model/list') return reply({data:[{model:'model-a',displayName:'Model A',isDefault:true},{model:'model-b',displayName:'Model B'}],nextCursor:null});
 if(method==='thread/start') { const thread={id:crypto.randomUUID(),cwd:p.cwd,turns:[],dynamicTools:p.dynamicTools,updatedAt:Math.floor(Date.now()/1000)}; threads[thread.id]=thread; save(); return reply({thread,cwd:p.cwd,model:p.model||'model-a'}); }
 if(method==='thread/resume') { if(threads[p.threadId]?.tokenUsage) event('thread/tokenUsage/updated',{threadId:p.threadId,tokenUsage:threads[p.threadId].tokenUsage}); return reply({thread:threads[p.threadId],cwd:p.cwd,model:p.model||'model-a'}); }
 if(method==='thread/read') return reply({thread:threads[p.threadId]});
 if(method==='thread/list') return reply({data:Object.values(threads),nextCursor:null});
 if(method==='thread/delete') {delete threads[p.threadId];save();return reply({});}
 if(method==='account/rateLimits/read') return reply({rateLimits:{primary:{usedPercent:25,windowDurationMins:300}}});
 if(method==='account/login/start') { reply({type:'chatgptDeviceCode',loginId:'login-test',verificationUrl:'https://auth.openai.com/codex/device',userCode:'TEST-CODE'}); if(process.env.FOX_FIXTURE_LOGIN==='success') setTimeout(()=>{fs.writeFileSync(path.join(home,'auth.json'),JSON.stringify({testAccount:'new'}));event('account/login/completed',{loginId:'login-test',success:true});},20); return; }
 if(method==='turn/steer') return void setTimeout(reply,Number(process.env.FOX_FIXTURE_STEER_MS || 0),{});
 if(method==='turn/interrupt') { reply({}); return finish('interrupted'); }
 if(method==='turn/start'||method==='thread/compact/start') {
  const turn={id:crypto.randomUUID(),status:'inProgress',items:[]},threadId=p.threadId;
  active={threadId,turn};event('turn/started',{threadId,turn});reply(method==='turn/start'?{turn}:{});
  if(method==='thread/compact/start') {
    const complete = () => { event('item/completed',{threadId,item:{id:crypto.randomUUID(),type:'contextCompaction'}}); finish(); };
    if (!process.env.FOX_FIXTURE_COMPACT_MS) return complete();
    timer = setTimeout(complete, Number(process.env.FOX_FIXTURE_COMPACT_MS));
    return;
  }
  const composer=p.input?.find(part=>part.text?.startsWith('test composer '));
  const queueAction=p.input?.find(part=>part.text?.startsWith('[Fox 主 Bot]') && part.text.includes('本次队列操作 '));
  if(composer || queueAction) {
    const ns=threads[threadId].dynamicTools.find(tool=>tool.name==='fox_experts');
    const args=JSON.parse(composer ? composer.text.slice('test composer '.length) : queueAction.text.split('本次队列操作 ')[1].split('\n')[0]);
    const id=crypto.randomUUID();
    toolReply={id,respond:result=>{event('item/completed',{threadId,item:{id:crypto.randomUUID(),type:'agentMessage',text:result.contentItems[0].text}});finish();}};
    send({id,method:'item/tool/call',params:{threadId,turnId:turn.id,namespace:ns.name,tool:ns.tools[0].name,arguments:args}});
    return;
  }
  if(p.input?.some(part=>part.text==='read manager identity')) {
    const identity=p.input.find(part=>part.text?.startsWith('[Fox 主 Bot · 当前身份]'));
    event('item/completed',{threadId,item:{id:crypto.randomUUID(),type:'agentMessage',text:identity?.text.split('\n')[1] || 'missing identity'}});
    return finish();
  }
  const stop=p.input?.find(part=>part.text?.startsWith('[Fox 主 Bot]') && part.text.includes('本次可请求停止独立回复 '));
  if(stop) {
    const ns=threads[threadId].dynamicTools.find(tool=>tool.name==='fox_experts');
    const {expertId,jobId}=JSON.parse(stop.text.split('本次可请求停止独立回复 ')[1].split('\n')[0]);
    const id=crypto.randomUUID();
    toolReply={id,respond:result=>{event('item/completed',{threadId,item:{id:crypto.randomUUID(),type:'agentMessage',text:result.contentItems[0].text}});finish();}};
    send({id,method:'item/tool/call',params:{threadId,turnId:turn.id,namespace:ns.name,tool:ns.tools[0].name,arguments:{action:'cancel',expertId,jobId}}});
    return;
  }
  const edit=p.input?.find(part=>part.text?.startsWith('[Fox 主 Bot]') && part.text.includes('本次可调用 edit '));
  if(edit) {
    const ns=threads[threadId].dynamicTools.find(tool=>tool.name==='fox_experts');
    const {expertId,field,needsText}=JSON.parse(edit.text.split('本次可调用 edit ')[1].split('\n')[0]);
    const args={action:'edit',expertId,field,...(needsText && {text:'负责剪辑和调色'})};
    const id=crypto.randomUUID();
    toolReply={id,respond:result=>{event('item/completed',{threadId,item:{id:crypto.randomUUID(),type:'agentMessage',text:result.contentItems[0].text}});finish();}};
    send({id,method:'item/tool/call',params:{threadId,turnId:turn.id,namespace:ns.name,tool:ns.tools[0].name,arguments:args}});
    return;
  }
  const releaseEarly=p.input?.some(part=>part.text==='delegate and finish');
  if(releaseEarly || p.input?.some(part=>part.text==='delegate test')) {
    const ns=threads[threadId].dynamicTools?.find(tool=>tool.name==='fox_experts');
    const done=text=>{event('item/completed',{threadId,item:{id:crypto.randomUUID(),type:'agentMessage',text}});finish();};
    if(!ns || !p.input.some(part=>part.text?.includes('fox_expert'))) return done('missing expert');
    function invoke(args) {
      const id=crypto.randomUUID();
      toolReply={id,respond:result=>{
        const text=result.contentItems[0].text;
        if(!result.success || args.action==='wait') return done(text);
        if(releaseEarly) return setTimeout(done,150,text);
        invoke({action:'wait',jobId:JSON.parse(text).jobId});
      }};
      send({id,method:'item/tool/call',params:{threadId,turnId:turn.id,namespace:ns.name,tool:ns.tools[0].name,arguments:args}});
    }
    return invoke({action:'start',role:'剪辑',text:'复核片段'});
  }
  if(p.input?.some(part=>part.text==='register test task')) {
    const namespace=threads[threadId].dynamicTools?.[0];
    const tool=namespace?.tools?.[0];
    const item={id:crypto.randomUUID(),type:'agentMessage',text:'missing tool'};
    if(!tool) { event('item/completed',{threadId,item}); return finish(); }
    const requestId=crypto.randomUUID();
    toolReply={id:requestId,respond:result=>{item.text=result.contentItems[0].text;event('item/completed',{threadId,item});finish();}};
    send({id:requestId,method:'item/tool/call',params:{threadId,turnId:turn.id,namespace:namespace.name,tool:tool.name,arguments:{requestId,toolId:'test-tool',kind:'job',title:'Test task',command:'true',args:[]}}});
    return;
  }
  if(process.env.FOX_FIXTURE_CONTEXT==='1') { const tokenUsage={last:{totalTokens:22560,inputTokens:20000,cachedInputTokens:19000,outputTokens:2560},total:{totalTokens:999999},modelContextWindow:100000};threads[threadId].tokenUsage=tokenUsage;event('thread/tokenUsage/updated',{threadId,turnId:turn.id,tokenUsage}); if(process.env.FOX_FIXTURE_DUPLICATE_USAGE) event('thread/tokenUsage/updated',{threadId,turnId:turn.id,tokenUsage}); }
  if(p.input?.some(part=>part.text==='auto compact once')) {event('item/completed',{threadId,item:{id:crypto.randomUUID(),type:'contextCompaction'}});event('thread/compacted',{threadId});}
  const item={id:crypto.randomUUID(),type:'agentMessage',text:'# Codex\n\n**stream** reply'};turn.items.push(item);
  event('item/agentMessage/delta',{threadId,itemId:item.id,delta:'# Codex\n\n'});
  timer=setTimeout(()=>{event('item/agentMessage/delta',{threadId,itemId:item.id,delta:'**stream** reply'});event('item/completed',{threadId,item});finish();},p.input?.some(part=>part.text==='queue compaction') ? 2000 : Number(process.env.FOX_FIXTURE_TURN_MS || 300));
  return;
 }
 reply({});
});
