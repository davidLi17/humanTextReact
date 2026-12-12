import { Logger } from "../../entrypoints/shared/logger";
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { AUTO_GENUI_TOO_LARGE_TEXT, GenUiOutputBuffer, GENUI_FAILURE_TEXT, GENUI_ATTACHMENT_BYTE_LIMIT, isVerifiedGenUiSender, validateGenUiRequest } from '../../entrypoints/background/genUiOutput';
import { TranslationService } from '../../entrypoints/background/translationService';
import { MessageHandler } from '../../entrypoints/background/messageHandler';
import { MessageUtils } from '../../entrypoints/background/messageUtils';
import { RequestManager } from '../../entrypoints/background/requestManager';
import { HistoryManager } from '../../entrypoints/background/historyManager';
import { SettingsUtils } from '../../entrypoints/shared/settingsUtils';
import { createSidepanelTarget } from '../../entrypoints/shared/requestProtocol';
import { jsonByteLength, normalizeGenUiAttachment } from '../../entrypoints/shared/genui/profile';
import { parseGeneratedUiEnvelope } from '../../entrypoints/shared/genui/parse';
import { GENUI_SYSTEM_PROMPT } from '../../entrypoints/shared/genui/prompt';
import { createGenUiPreview } from '../../entrypoints/shared/genui/streamPreview';
import { AUTO_GENUI_CAPABILITY_PROMPT } from '../../entrypoints/shared/genui/tool';
import { setRequestTimeoutRuntimeForTests } from '../../entrypoints/shared/requestTimeout';
import { MESSAGE_TYPES } from '../../entrypoints/shared/constants';

const meta = {sourceMessageIds:['source-1'], contextFingerprint:'fingerprint-1', assistantMessageId:'assistant-1'};
const envelope = {version:1, fallbackText:'安全的文字解释', spec:{root:'root',elements:{root:{type:'Card',props:{title:'概念'},children:[]}}}};
const raw = JSON.stringify(envelope);
const frame = (content: string, finish_reason: string | null = null, reasoning_content = '') => `data: ${JSON.stringify({choices:[{delta:{content,reasoning_content},finish_reason}]})}\n\n`;
const toolFrame = (toolCall: unknown, finish_reason: string | null = null) => `data: ${JSON.stringify({choices:[{delta:{tool_calls:[toolCall]},finish_reason}]})}\n\n`;
const originals = {fetch:globalThis.fetch, settings:SettingsUtils.getSettings, send:MessageUtils.sendRuntimeMessage, history:HistoryManager.saveTranslationHistory};
let updates: any[];
let histories: any[][];
let body: any;
let sequence = 0;
let requestIds: string[];
beforeEach(() => {
  updates=[]; histories=[]; requestIds=[];
  SettingsUtils.getSettings = async () => ({apiKey:'mock-key',baseUrl:'https://example.invalid/chat',model:'test',prismModeEnabled:true} as any);
  MessageUtils.sendRuntimeMessage = async message => {updates.push(message); return true;};
  HistoryManager.saveTranslationHistory = async (...args:any[]) => {histories.push(args);};
});
afterEach(() => {
  globalThis.fetch=originals.fetch;
  SettingsUtils.getSettings=originals.settings;
  MessageUtils.sendRuntimeMessage=originals.send;
  HistoryManager.saveTranslationHistory=originals.history;
  requestIds.forEach(id=>RequestManager.cleanupRequest(id));
  setRequestTimeoutRuntimeForTests();
});
function context() {
  const id=`genui-test-${++sequence}`;requestIds.push(id);
  RequestManager.createRequest(id,createSidepanelTarget('session'));
  return RequestManager.claimRequest(id)!;
}
function mockStream(sse:string) {
  globalThis.fetch=(async (_url: unknown,options?: RequestInit) => {
    body=JSON.parse(String(options?.body));
    return new Response(sse,{status:200});
  }) as unknown as typeof fetch;
}
const params = {text:'测试', responseMode:'genui-v1' as const, genUiRequest:meta, prismMode:true, messages:[{role:'system' as const,content:'untrusted prompt'},{role:'user' as const,content:'测试'}]};
const autoParams = {...params,responseMode:'text' as const,autoGenUi:true,prismMode:false};

test('automatic GenUI keeps streamed text and attaches one validated tool card',async()=>{
  const argumentsText=JSON.stringify(envelope);
  mockStream(
    frame('正文')+
    toolFrame({index:0,id:'call-1',type:'function',function:{name:'render_interactive_explanation',arguments:argumentsText.slice(0,30)}})+
    toolFrame({index:0,function:{arguments:argumentsText.slice(30)}},'tool_calls')
  );
  expect(await TranslationService.translateText(autoParams,context())).toBe('正文');
  expect(body.tools?.[0].function.name).toBe('render_interactive_explanation');
  expect(body.messages).toContainEqual({role:'system',content:AUTO_GENUI_CAPABILITY_PROMPT});
  expect(body.messages).toContainEqual({role:'system',content:'untrusted prompt'});
  expect(updates[0]).toMatchObject({content:'正文',assistantMessageId:meta.assistantMessageId});
  expect(updates.at(-1)).toMatchObject({content:'正文',done:true,assistantMessageId:meta.assistantMessageId,genUiPending:false,genUi:{fallbackText:envelope.fallbackText}});
});

test('stream preview retains the first complete step before later tool arguments finish',()=>{
  const preview=createGenUiPreview(
    '{"version":1,"spec":{"root":"root","elements":{"root":{"type":"Card","props":{"title":"流程"},"children":["steps"]},"steps":{"type":"StepViewer","props":{"steps":[{"id":"step-1","title":"第一步","description":"已完成"},{"id":"step-2","title":"第二',
    meta,
    'preview-1'
  );
  expect(preview?.id).toBe('preview-1');
  expect(preview?.spec.elements.steps).toMatchObject({
    type:'StepViewer',props:{steps:[{id:'step-1',title:'第一步',description:'已完成'}]},
  });
});

test('stream preview aligns chart categories with complete series values',()=>{
  const preview=createGenUiPreview(
    '{"version":1,"spec":{"root":"root","elements":{"root":{"type":"Card","props":{"title":"趋势"},"children":["chart"]},"chart":{"type":"Chart","props":{"type":"line","categories":["一月","二月","三月"],"series":[{"name":"销量","values":[12,18,',
    meta,
    'preview-chart'
  );
  expect(preview?.spec.elements.chart).toMatchObject({
    type:'Chart',props:{categories:['一月','二月'],series:[{name:'销量',values:[12,18]}]},
  });
});

test('malformed streams log counts without user text, model reasoning or parser excerpts', async () => {
  const logs: unknown[][] = [];
  const { error, log, warn } = Logger.prototype;
  try {
    Logger.prototype.error = Logger.prototype.log = Logger.prototype.warn = (...args: unknown[]) => { logs.push(args); };
    mockStream('data: {private-input\n\n' + frame('private-body', 'stop', 'private-reasoning'));
    await TranslationService.translateText({ ...autoParams, text: "private-question" }, context());
    const serialized = JSON.stringify(logs, (_, value) => value instanceof Error ? value.message : value);
    expect(serialized).toContain("rawDataLength");
    expect(serialized).not.toContain("private-");
  } finally {
    Object.assign(Logger.prototype, { error, log, warn });
  }
});

test('tool failure after text never reissues a request or removes the answer', async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response(frame('已收到正文') +
      toolFrame({ index: 0, function: { name: 'render_interactive_explanation', arguments: '{broken' } }, 'tool_calls'));
  }) as unknown as typeof fetch;
  expect(await TranslationService.translateText(autoParams, context())).toBe('已收到正文');
  expect(calls).toBe(1);
  expect(updates.at(-1)).toMatchObject({ done: true, content: '已收到正文' });
  expect(updates.at(-1).genUi).toBeUndefined();
});

test('a second tool rejection cannot start a third request', async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response('tools are unsupported', { status: 400 });
  }) as unknown as typeof fetch;
  await expect(TranslationService.translateText(autoParams, context())).rejects.toThrow();
  expect(calls).toBe(2);
  expect(updates.at(-1).error).toBeTruthy();
});

test('automatic GenUI retries a tool-rejecting provider once and returns text',async()=>{
  const bodies:any[]=[];
  globalThis.fetch=(async (_url: unknown,options?: RequestInit)=>{
    bodies.push(JSON.parse(String(options?.body)));
    return bodies.length===1
      ? new Response('tools are unsupported',{status:400})
      : new Response(frame('纯文字','stop'));
  }) as unknown as typeof fetch;
  expect(await TranslationService.translateText(autoParams,context())).toBe('纯文字');
  expect(bodies).toHaveLength(2);expect(bodies[0].tools).toBeDefined();expect(bodies[1].tools).toBeUndefined();
  expect(bodies[1].messages).not.toContainEqual({role:'system',content:AUTO_GENUI_CAPABILITY_PROMPT});
  expect(updates[0]).toMatchObject({content:'纯文字',assistantMessageId:meta.assistantMessageId,genUiPending:false});
  expect(updates.at(-1)).toMatchObject({content:'纯文字',done:true,genUiPending:false,genUiWarning:'当前模型未提供交互讲解，已保留文字回答。'});
});

test('automatic GenUI keeps a readable tool fallback when its card is invalid',async()=>{
  const argumentsText=JSON.stringify({...envelope,spec:{root:'missing',elements:{}}});
  mockStream(toolFrame({index:0,id:'call-1',type:'function',function:{name:'render_interactive_explanation',arguments:argumentsText}},'tool_calls'));
  expect(await TranslationService.translateText(autoParams,context())).toBe(envelope.fallbackText);
  expect(updates.at(-1)).toMatchObject({content:envelope.fallbackText,done:true,genUiWarning:undefined});
  expect(updates.at(-1).genUi).toBeUndefined();
});

for (const [name, fallbackText] of [
  ['missing fallback', undefined],
  ['empty fallback', ''],
  ['overlong fallback', 'x'.repeat(2_001)],
] as const) test(`automatic GenUI keeps a valid card with ${name}`, async () => {
  const argumentsText=JSON.stringify({version:1,spec:envelope.spec,...(fallbackText === undefined ? {} : {fallbackText})});
  mockStream(toolFrame({index:0,id:'call-1',type:'function',function:{name:'render_interactive_explanation',arguments:argumentsText}},'tool_calls'));
  expect(await TranslationService.translateText(autoParams,context())).toBe('概念');
  expect(updates.at(-1)).toMatchObject({content:'概念',done:true,genUi:{fallbackText:'概念'}});
});

test('automatic chart tool with omitted leaf children survives final validation without fallbackText', async () => {
  const value = {version:1,spec:{root:'root',elements:{
    root:{type:'Card',props:{title:'季度收入'},children:['explanation','chart']},
    explanation:{type:'Text',props:{text:'比较两个季度的收入。'}},
    chart:{type:'Chart',props:{type:'bar',categories:['第一季度','第二季度'],series:[{name:'收入',values:[120,240]}]}},
  }}};
  const args=JSON.stringify(value);
  expect(createGenUiPreview(args,meta,'preview')).toBeDefined();
  mockStream(toolFrame({index:0,id:'chart-call',function:{name:'render_interactive_explanation',arguments:args}},'tool_calls'));
  const result=await TranslationService.translateText(autoParams,context());
  expect(result).toContain('比较两个季度的收入。');
  expect(result).toContain('第二季度：收入 240');
  expect(updates.at(-1)).toMatchObject({done:true,genUiPending:false,genUi:{spec:{elements:{chart:{children:[]}}}}});
  expect(updates.at(-1).error).toBeUndefined();
  expect(updates.at(-1).genUiWarning).toBeUndefined();
});

test('partially populated chart retains supplied data pairs alongside readable text', async () => {
  const value={version:1,spec:{root:'root',elements:{
    root:{type:'Card',props:{title:'季度比较'},children:['text','chart']},
    text:{type:'Text',props:{text:'第一季度收入较低，第二季度收入更高。'},children:[]},
    chart:{type:'Chart',props:{type:'bar',categories:['第一季度','第二季度'],series:[{name:'收入',values:[876543]}]},children:[]},
  }}};
  const args=JSON.stringify(value);
  expect(createGenUiPreview(args,meta,'preview')).toBeDefined();
  mockStream(toolFrame({index:0,id:'chart-call',function:{name:'render_interactive_explanation',arguments:args}},'tool_calls'));
  const result=await TranslationService.translateText(autoParams,context());
  expect(result).toContain('第一季度收入较低，第二季度收入更高。');
  expect(result).toContain('876543');
  expect(updates.at(-1)).toMatchObject({done:true,genUiPending:false,genUiWarning:undefined});
  expect(updates.at(-1).genUi?.spec.elements.text).toBeDefined();
  expect(updates.at(-1).genUi?.spec.elements.chart).toMatchObject({props:{categories:['第一季度'],series:[{name:'收入',values:[876543]}]}});
  expect(updates.at(-1).error).toBeUndefined();
});

test('chart-only mismatched arrays keep existing pairs without inventing values', async () => {
  const args=JSON.stringify({version:1,spec:{root:'chart',elements:{chart:{type:'Chart',props:{type:'line',categories:['一','二'],series:[{name:'数量',values:[1]}]},children:[]}}}});
  expect(createGenUiPreview(args,meta,'preview')).toBeDefined();
  mockStream(toolFrame({index:0,id:'chart-call',function:{name:'render_interactive_explanation',arguments:args}},'tool_calls'));
  await TranslationService.translateText(autoParams,context());
  expect(updates.at(-1).error).toBeUndefined();
  expect(updates.at(-1).genUi.spec.elements.chart.props).toMatchObject({categories:['一'],series:[{name:'数量',values:[1]}]});
});

test('automatic GenUI stops collecting after tool arguments exceed its byte limit',async()=>{
  mockStream(
    toolFrame({index:0,id:'call-1',type:'function',function:{name:'render_interactive_explanation',arguments:'x'.repeat(65_537)}})+
    toolFrame({index:0,function:{arguments:JSON.stringify(envelope)}},'tool_calls')
  );
  await expect(TranslationService.translateText(autoParams,context())).rejects.toThrow(AUTO_GENUI_TOO_LARGE_TEXT);
  expect(updates.at(-1)).toMatchObject({error:AUTO_GENUI_TOO_LARGE_TEXT,done:true,genUiPending:false});
  expect(updates.at(-1).genUi).toBeUndefined();
});

test('GenUI emits only complete validated fallback and host metadata, never reasoning/JSON', async()=>{
  mockStream(frame(raw.slice(0,20))+frame(raw.slice(20),'stop','private reasoning')+'data: [DONE]\n\n');
  expect(await TranslationService.translateText(params,context())).toBe(envelope.fallbackText);
  expect(body.messages[0]).toEqual({role:'system',content:GENUI_SYSTEM_PROMPT});
  expect(body.messages.filter((m:any)=>m.role==='system')).toHaveLength(1);
  expect(updates).toHaveLength(1);
  expect(updates[0]).toMatchObject({content:envelope.fallbackText,reasoningContent:'',done:true,assistantMessageId:meta.assistantMessageId,sessionId:'session',genUi:{protocolVersion:1,catalogVersion:'explanation-v1',revision:1,sourceMessageIds:meta.sourceMessageIds,contextFingerprint:meta.contextFingerprint}});
  expect(histories[0][1]).toBe(envelope.fallbackText);
  expect(JSON.stringify(updates)).not.toContain('private reasoning');
  expect(histories[0][2]).toBe('');
});
for(const [name,sse] of [
  ['interrupted valid JSON',frame(raw)],
  ['truncated valid JSON',frame(raw,'length')+'data: [DONE]\n\n'],
  ['filtered response',frame(raw,'content_filter')+'data: [DONE]\n\n'],
  ['invalid envelope',frame('{"version":1,"secret":"private raw"}','stop')],
  ['overflow',frame('汉'.repeat(22000),'stop')],
  ['malformed SSE','data: {private raw\n\ndata: [DONE]\n\n'],
] as const) test(`GenUI rejects ${name} without leaking or saving`,async()=>{
  mockStream(sse);
  await expect(TranslationService.translateText(params,context())).rejects.toThrow(GENUI_FAILURE_TEXT);
  expect(updates).toHaveLength(1);
  expect(updates[0]).toMatchObject({error:GENUI_FAILURE_TEXT,done:true});
  expect(updates[0].content).toBeUndefined();
  expect(updates[0].genUi).toBeUndefined();
  expect(histories).toHaveLength(0);
});

test('GenUI accepts DONE-only normal completion and stop+EOF',async()=>{
  for(const suffix of ['data: [DONE]\n\n',frame('','stop')]) {
    mockStream(frame(raw)+suffix);
    expect(await TranslationService.translateText(params,context())).toBe(envelope.fallbackText);
  }
});

test('GenUI cancelled after complete JSON but before termination never delivers',async()=>{
  let resolveRead!:()=>void;
  const waiting=new Promise<void>(resolve=>{resolveRead=resolve;});
  const ctx=context();
  globalThis.fetch=(async()=>new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode(frame(raw)));resolveRead();}}))) as unknown as typeof fetch;
  const pending=TranslationService.translateText(params,ctx);
  await waiting; await new Promise(resolve=>setTimeout(resolve,0));
  RequestManager.cleanupRequest(ctx.requestId);
  await pending;
  expect(updates).toHaveLength(0);expect(histories).toHaveLength(0);
});

test('GenUI timeout keeps private partial JSON out of update',async()=>{
  setRequestTimeoutRuntimeForTests({policy:{fetchHeadersMs:100,firstOutputMs:100,thinkingFirstOutputMs:100,idleMs:5,totalMs:100,errorBodyMs:100,connectionTestMs:100,keepAliveIntervalMs:100},clock:{setTimeout,clearTimeout}});
  globalThis.fetch=(async()=>new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode(frame(raw)));}}))) as unknown as typeof fetch;
  await expect(TranslationService.translateText(params,context())).rejects.toThrow(GENUI_FAILURE_TEXT);
  expect(updates[0].error).toBe(GENUI_FAILURE_TEXT);expect(updates[0].genUi).toBeUndefined();expect(histories).toHaveLength(0);
});

test('GenUI buffer counts UTF-8 bytes and copies only validated source metadata',()=>{
  const buffer=new GenUiOutputBuffer();buffer.append('汉'.repeat(21845));
  expect(()=>buffer.append('汉')).toThrow(GENUI_FAILURE_TEXT);
  const copied=validateGenUiRequest(meta);expect(copied).toEqual(meta);expect(copied.sourceMessageIds).not.toBe(meta.sourceMessageIds);
  for(const invalid of [{...meta,sourceMessageIds:[]},{...meta,sourceMessageIds:['x','x']},{...meta,assistantMessageId:''}, {...meta,contextFingerprint:'x'.repeat(257)}]) expect(()=>validateGenUiRequest(invalid)).toThrow();
});

test('GenUI trusted sender requires own sidepanel URL, id, session and rejects tab spoofing',()=>{
  const runtime={id:'own-id',getURL:(path:string)=>`chrome-extension://own-id/${path}`};
  const sender={id:'own-id',url:runtime.getURL('sidepanel.html')};
  const request={source:'sidepanel',targetKind:'sidepanel',sessionId:'session'};
  expect(isVerifiedGenUiSender(request,sender,runtime)).toBe(true);
  expect(isVerifiedGenUiSender(request,{...sender,tab:{url:runtime.getURL('sidepanel.html')}},runtime)).toBe(true);
  expect(isVerifiedGenUiSender(request,{...sender,tab:{url:'https://evil.test/sidepanel.html'}},runtime)).toBe(false);
  expect(isVerifiedGenUiSender(request,{...sender,url:'https://evil.test/sidepanel.html',tab:{url:runtime.getURL('sidepanel.html')}},runtime)).toBe(false);
  for(const badSender of [{...sender,tab:{id:1}}, {...sender,id:'other'}, {...sender,url:'https://evil.test/sidepanel.html'}, {...sender,url:runtime.getURL('popup.html')}]) expect(isVerifiedGenUiSender(request,badSender,runtime)).toBe(false);
  expect(isVerifiedGenUiSender({...request,sessionId:''},sender,runtime)).toBe(false);
  expect(isVerifiedGenUiSender({...request,tabId:1},sender,runtime)).toBe(false);
});

test('message handler rejects unknown response modes before settings or provider call',async()=>{
  let called=false;SettingsUtils.getSettings=async()=>{called=true;throw Error('unexpected');};
  const response:any=await new Promise(resolve=>MessageHandler.handleRuntimeMessage({action:MESSAGE_TYPES.TRANSLATE,responseMode:'unrecognized'},{} as any,resolve));
  expect(response.success).toBe(false);expect(called).toBe(false);
});

test('replacement request cannot receive stale GenUI attachment',async()=>{
  let started!:()=>void;
  const waiting=new Promise<void>(resolve=>{started=resolve;});
  const old=context();
  globalThis.fetch=(async()=>new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode(frame(raw)));started();}}))) as unknown as typeof fetch;
  const pending=TranslationService.translateText(params,old);
  await waiting;await new Promise(resolve=>setTimeout(resolve,0));
  const replacement=context();
  await pending;
  expect(RequestManager.isActiveRequest(replacement.requestId)).toBe(true);
  expect(updates).toHaveLength(0);expect(histories).toHaveLength(0);
});

test('metadata is snapshotted before asynchronous model response',async()=>{
  const source={...meta,sourceMessageIds:['original-source']};
  globalThis.fetch=(async()=>{
    source.sourceMessageIds[0]='mutated-source';source.contextFingerprint='mutated-fingerprint';
    return new Response(frame(raw,'stop'));
  }) as unknown as typeof fetch;
  await TranslationService.translateText({...params,genUiRequest:source},context());
  expect(updates[0].genUi.sourceMessageIds).toEqual(['original-source']);
  expect(updates[0].genUi.contextFingerprint).toBe(meta.contextFingerprint);
});

test('provider error bodies cannot become raw GenUI error text',async()=>{
  globalThis.fetch=(async()=>new Response('private raw JSON',{status:400})) as unknown as typeof fetch;
  await expect(TranslationService.translateText(params,context())).rejects.toThrow(GENUI_FAILURE_TEXT);
  expect(JSON.stringify(updates)).not.toContain('private raw');
});


function largeValidEnvelope(targetBytes: number, measure: (value: any) => number = jsonByteLength) {
  const value: any = {version:1,fallbackText:'A readable fallback.',spec:{root:'root',elements:{root:{type:'Card',props:{title:'Large explanation'},children:[]}}}};
  for(let index=0;index<9;index++) {
    const id=`text-${index}`;
    value.spec.elements.root.children.push(id);
    value.spec.elements[id]={type:'Text',props:{text:''},children:[]};
  }
  let remaining=targetBytes-measure(value);
  for(let index=0;index<9 && remaining>0;index++) {
    const size=Math.min(8000,remaining);
    value.spec.elements[`text-${index}`].props.text='a'.repeat(size);
    remaining-=size;
  }
  expect(remaining).toBe(0);
  expect(measure(value)).toBe(targetBytes);
  return value;
}

test('valid 64,602-byte envelope with 100 source IDs fails safely before publishing or history',async()=>{
  const large=largeValidEnvelope(64_602);
  expect(parseGeneratedUiEnvelope(JSON.stringify(large)).version).toBe(1);
  const metadata={...meta,sourceMessageIds:Array.from({length:100},(_,index)=>`source-${index}-`.padEnd(160,'x'))};
  expect(validateGenUiRequest(metadata)).toEqual(metadata);
  mockStream(frame(JSON.stringify(large),'stop'));
  await expect(TranslationService.translateText({...params,genUiRequest:metadata},context())).rejects.toThrow(GENUI_FAILURE_TEXT);
  expect(updates).toHaveLength(1);
  expect(updates[0]).toMatchObject({error:GENUI_FAILURE_TEXT,done:true});
  expect(updates[0].genUi).toBeUndefined();expect(updates[0].content).toBeUndefined();
  expect(histories).toHaveLength(0);
});

test('assembled attachment succeeds at exact 60-KiB budget and fails one byte over',async()=>{
  const measure=(value:any)=>jsonByteLength({id:'0'.repeat(36),protocolVersion:1,catalogVersion:'explanation-v1',revision:1,spec:value.spec,sourceMessageIds:meta.sourceMessageIds,contextFingerprint:meta.contextFingerprint});
  for(const excess of [0,1]) {
    const large=largeValidEnvelope(GENUI_ATTACHMENT_BYTE_LIMIT+excess,measure);
    const encoded=JSON.stringify(large);
    expect(new TextEncoder().encode(encoded).byteLength).toBeLessThan(65_536);
    mockStream(frame(encoded,'stop'));
    if(excess) {
      await expect(TranslationService.translateText(params,context())).rejects.toThrow(GENUI_FAILURE_TEXT);
      expect(updates.at(-1).genUi).toBeUndefined();
      expect(histories).toHaveLength(1);
    } else {
      expect(await TranslationService.translateText(params,context())).toBe(large.fallbackText);
      expect(jsonByteLength(updates[0].genUi)).toBe(GENUI_ATTACHMENT_BYTE_LIMIT);
      expect(normalizeGenUiAttachment(updates[0].genUi)).toBeDefined();
      expect(histories).toHaveLength(1);
    }
  }
});

test('source IDs, fingerprint and assistant ID use the shared 160-char safe identifier grammar',()=>{
  expect(validateGenUiRequest({...meta,sourceMessageIds:['x'.repeat(160)],contextFingerprint:'f'.repeat(160),assistantMessageId:'a'.repeat(160)})).toBeDefined();
  for(const invalid of ['x'.repeat(161),'__proto__','constructor','prototype','white space','中文','']) {
    for(const candidate of [{...meta,sourceMessageIds:[invalid]},{...meta,contextFingerprint:invalid},{...meta,assistantMessageId:invalid}]) {
      expect(()=>validateGenUiRequest(candidate)).toThrow('交互解释请求参数无效');
    }
  }
});

for (const suffix of ['!', ',"fallbackText":"unfinished']) test(`streamed card survives malformed final suffix ${suffix}`, async () => {
  const value = {version:1,spec:{root:'内容',elements:{'内容':{type:'Text',props:{text:'保留已展示内容'}}}}};
  const prefix = JSON.stringify(value).slice(0,-1);
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    const chunks = [
      toolFrame({index:0,id:'call-1',function:{name:'render_interactive_explanation',arguments:prefix}}),
      toolFrame({index:0,function:{arguments:suffix}},'tool_calls'),
    ];
    return new Response(new ReadableStream({pull(controller) {
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(new TextEncoder().encode(chunk)); else controller.close();
    }}));
  }) as unknown as typeof fetch;
  expect(await TranslationService.translateText(autoParams,context())).toContain('保留已展示内容');
  expect(updates.some(update => update.genUiPreview)).toBe(true);
  const final = updates.at(-1);
  expect(final).toMatchObject({done:true,genUiPending:false});
  expect(final.genUi.spec).toEqual(updates.find(update => update.genUiPreview).genUiPreview.spec);
  expect(normalizeGenUiAttachment(final.genUi)).toBeDefined();
  expect(final.error).toBeUndefined(); expect(final.genUiWarning).toBeUndefined();
  expect(calls).toBe(1);
});

test('regeneration uses only its own preview and never resurrects the preceding card', async () => {
  const value = {version:1,spec:{root:'text',elements:{text:{type:'Text',props:{text:'第一次卡片'}}}}};
  mockStream(toolFrame({index:0,id:'first',function:{name:'render_interactive_explanation',arguments:JSON.stringify(value)}},'tool_calls'));
  await TranslationService.translateText(autoParams,context());
  expect(updates.at(-1).genUi).toBeDefined();
  mockStream(frame('重新生成的文字','stop'));
  expect(await TranslationService.translateText(autoParams,context())).toBe('重新生成的文字');
  expect(updates.at(-1).genUi).toBeUndefined();
});

test('manual regeneration recovers incomplete JSON and missing fallback', async () => {
  const value = {version:1,spec:{root:'text',elements:{text:{type:'Text',props:{text:'可用的重新讲解'}}}}};
  mockStream(frame(JSON.stringify(value).slice(0,-1),'stop'));
  expect(await TranslationService.translateText(params,context())).toBe('可用的重新讲解');
  expect(updates.at(-1).genUi.spec.elements.text.props.text).toBe('可用的重新讲解');
});

for (const finishReason of ['stop', 'length']) test(`usable tool preview survives provider finish reason ${finishReason}`, async () => {
  const args = JSON.stringify({version:1,spec:{root:'text',elements:{text:{type:'Text',props:{text:'已有内容'}}}}}).slice(0,-1);
  mockStream(toolFrame({index:0,id:'call',function:{name:'render_interactive_explanation',arguments:args}},finishReason));
  expect(await TranslationService.translateText(autoParams,context())).toBe('已有内容');
  expect(updates.at(-1).genUi.spec.elements.text.props.text).toBe('已有内容');
  expect(updates.at(-1).error).toBeUndefined();
});
