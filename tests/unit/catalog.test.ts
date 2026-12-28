import { createServer, type Server, type ServerResponse, type IncomingMessage } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PNG } from 'pngjs';
import { afterEach, expect, test, vi } from 'vitest';
import { createRelay } from '../../src/backend/relay/relay.ts';
import type { Relay } from '../../src/backend/relay/index.ts';
import { modelInfo, PROVIDERS } from '../../src/backend/models.ts';
import { KEY, Rig } from '../fake/start.ts';

const key = 'sample-test-only';
let port: number, folder: string, server: Server, relay: Relay, rig: Rig | undefined;
afterEach(async () => {
  await rig?.end(); rig = undefined;
  relay?.close(false);
  server?.close(); server?.closeAllConnections();
  if (folder) rmSync(folder, { recursive: true, force: true });
});

async function serve(answer: (r: IncomingMessage, s: ServerResponse) => void, timeout = 2000) {
  folder = mkdtempSync(join(tmpdir(), 'dm-catalog-'));
  server = createServer(answer);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  relay = createRelay({ ledger: join(folder, 'ledger'), route: modelInfo, listTimeout: timeout, url: p => url + (p === 'gemini' ? '/v1beta/openai' : '/' + p) });
  port = await relay.listen(null);
  for (const p of PROVIDERS) relay.setKey(p.id, key);
}

test('Follow each provider cursor and deduplicate model IDs', async () => {
  const calls: string[] = [];
  await serve((r, s) => {
    const url = new URL(r.url!, 'http://local'), who = url.pathname.split('/')[1]!;
    const next = ['openai', 'anthropic'].includes(who), cursor = url.searchParams.get(who === 'anthropic' ? 'after_id' : who === 'v1beta' ? 'pageToken' : 'after');
    const ok = who === 'anthropic' ? r.headers['x-api-key'] === key && !!r.headers['anthropic-version'] : who === 'v1beta' ? r.headers['x-goog-api-key'] === key : r.headers.authorization === 'Bearer ' + key;
    if (!ok || !url.pathname.endsWith('/models') || r.method !== 'GET' || url.href.includes(key)) { s.writeHead(401).end(); return; }
    calls.push(who);
    const name = cursor === 'p+1' ? 'second' : 'first';
    if (who === 'v1beta') s.end(JSON.stringify({ models: [{ name: 'models/' + name, supportedGenerationMethods: ['generateContent'] }, { name: 'models/old', supportedGenerationMethods: ['embedContent'] }], ...(!cursor && { nextPageToken: 'p+1' }) }));
    else s.end(JSON.stringify({ data: [{ id: name, supported_parameters: ['tools'], architecture: { input_modalities: ['text','image'], output_modalities: ['text'] } }, { id: name }, { id: 'text-embedding-3' }], has_more: next && !cursor, last_id: 'p+1' }));
  });
  for (const { id } of PROVIDERS) {
    const result = await relay.listModels(id);
    expect(result.error).toBeNull();
    expect(result.models.map(m => m.upstream)).toEqual(['openai', 'anthropic', 'gemini'].includes(id) ? ['first', 'second'] : ['first']);
    expect(result.models[0]?.usd).toBeNull();
  }
  expect(calls).toHaveLength(11);
});

test('Classify OpenRouter roles and normalize prices per million tokens', async () => {
  const row = { id: 'p/one', name: 'One', supported_parameters: ['tools'], architecture: { input_modalities: ['text','image'], output_modalities: ['text'] }, pricing: { prompt: '0.000001', completion: '0.0000005' } };
  await serve((_r, s) => s.end(JSON.stringify({ data: [row, { ...row, id:'p/one:batch' }, { ...row, id:'p/bad', supported_parameters: [] }, { ...row, id:'p/gone', expiration_date:'2000-01-01' }, { ...row, id:'p/words', architecture:{ input_modalities:['text'] }, pricing: {prompt:'-1', completion:'0'} }] })));
  const {models} = await relay.listModels('openrouter');
  expect(models).toMatchObject([{ upstream:'p/one', hands:true, usd:{in:1,out:0.5} }, { upstream:'p/words', hands:false, usd:null }]);
});

test.each(['auth','large','timeout','loop','junk','redirect'])('Discard incomplete catalogs for %s', async kind => {
  await serve((_r,s) => {
    if (kind === 'auth') s.writeHead(401).end();
    if (kind === 'large') s.end(' '.repeat(5_000_000) + '{"data":[{"id":"hi"}]}');
    if (kind === 'loop') s.end(JSON.stringify({data:[{id:'one'}], has_more:true,last_id:'same'}));
    if (kind === 'redirect') s.writeHead(302,{location:'/other'}).end();
    if (kind === 'junk') s.end(JSON.stringify({data:['x\ny','x\u202ey','x'.repeat(300),'','../a','https://a',key].map(id=>({id}))}));
  }, kind === 'timeout' ? 75 : 2000);
  const got = await relay.listModels('openai');
  expect(got.error).toBeTruthy();
  expect(got.models).toEqual([]);
});

test('Scope manual models to one provider and share trials across roles', async () => {
  const r = rig = await Rig.make(1);
  const probe = vi.spyOn(r.relay, 'probeModel').mockResolvedValue('thousandths');
  const add = () => r.b.call('addModel', { provider:'openrouter', name:'team/writer:v2' });
  const model = 'openrouter:team/writer:v2';
  expect(await add()).toEqual({ok:true,model});
  await add();
  await Promise.all((['boss','hands'] as const).map(role=>r.b.call('setModel',{role,model})));
  expect(probe).toHaveBeenCalledTimes(1);
  expect((await r.b.call('removeModel',{model})).ok).toBe(false);
  await r.crash(); r.open();
  const state = r.b.state;
  expect(state.models).toEqual({boss:model,hands:model});
  expect(state.catalogs.openrouter!.models.filter(m=>m.manual)).toMatchObject([{id:model, probe:'thousandths'}]);
  expect(state.catalogs.openai!.models.some(m=>m.id===model)).toBe(false);
  for (const role of ['boss','hands'] as const) await r.b.call('setModel',{role,model:'openrouter:deepseek/deepseek-v4.1-flash-1214'});
  expect(await r.b.call('removeModel',{model})).toEqual({ok:true});
  expect(state.catalogs.openrouter!.models.some(m=>m.id===model)).toBe(false);
});

test.each(['pixels','thousandths','swapped','shrunk'])('Run billed vision trials with two markers and estimate %s', async mode => {
  await serve((r,s)=>{
    let body = '';
    r.on('data', c=>body+=String(c));
    r.on('end', ()=>{
      const q=JSON.parse(body);
      const url = q.messages[0].content.find((x:{type:string})=>x.type==='image_url').image_url.url;
      const {width,height,data}=PNG.sync.read(Buffer.from(url.split(',')[1], 'base64'));
      const point: Record<string, number> = {};
      for (const color of ['red', 'blue']) {
        const dots = [];
        for (let i=0; i<width*height; i++) if (data[4*i+(color === 'red' ? 0 : 2)]!>200 && data[4*i+1]!<80) dots.push(i);
        const at=dots[Math.floor(dots.length/2)]!;
        const x=at%width,y=Math.floor(at/width);
        point[color+'_x'] = mode === 'swapped' ? y : mode === 'shrunk' ? x/2 : mode === 'thousandths' ? Math.round(x*1000/width) : x;
        point[color+'_y'] = mode === 'swapped' ? x : mode === 'shrunk' ? y/2 : mode === 'thousandths' ? Math.round(y*1000/height) : y;
      }
      s.end(JSON.stringify({choices:[{message:{tool_calls:[{type:'function',function:{name:q.tools[0].function.name,arguments:JSON.stringify(point)}}]}}],usage:{prompt_tokens:100,completion_tokens:20}}));
    });
  });
  expect(await relay.probeModel('openai:gpt-6.3-astra',true)).toBe(mode==='shrunk'||mode==='swapped'?'tools':mode);
  expect([...relay.day(new Date().toLocaleDateString('sv-SE')).values()]).toMatchObject([{in:100, out:20, unpriced:false, about:true, usd:0.0016}]);
});

test('Refresh after key changes and preserve cached choices offline', async () => {
  const r = rig = await Rig.make();
  const list = vi.spyOn(r.relay, 'listModels').mockResolvedValueOnce({ error: null, models: [{upstream:'org/one',name:'One',usd:{in:1,out:2},hands:true}] }).mockResolvedValue({error:'offline',models:[]});
  await r.key();
  await r.until(()=>r.b.state.catalogs.openrouter?.models[0]?.name==='One');
  expect(list).toHaveBeenCalledOnce();
  const model='openrouter:org/one';
  expect(await r.b.call('setModel',{role:'boss',model})).toEqual({ok:true});
  await r.b.call('refreshModels',{});
  await r.until(()=>r.b.state.catalogs.openrouter?.error==='offline');
  await r.crash(); r.open();
  expect(r.b.state.catalogs.openrouter!.models).toMatchObject([{id:model,name:'One',probe:'pixels'}]);
  expect(r.b.state.models.boss).toBe(model);
  expect(r.b.state.trouble).toBeNull();
});

test('Keep settings on failed trials and distinguish vision from tool support', async () => {
  const r = rig = await Rig.make(1);
  const old = {...r.b.state.models};
  const trial=vi.spyOn(r.relay,'probeModel').mockResolvedValueOnce('retry').mockResolvedValueOnce('tools').mockResolvedValue('unsupported');
  const model='openrouter:org/manual';
  await r.b.call('addModel',{provider:'openrouter',name:'org/manual'});
  const hands=()=>r.b.call('setModel',{role:'hands',model});
  expect(await hands()).toEqual({ok:false,why:'model-retry'});
  expect(await hands()).toEqual({ok:false,why:'model-vision'});
  expect(r.b.state.models).toEqual(old);
  expect(await r.b.call('setModel',{role:'boss',model})).toEqual({ok:true});
  expect(trial).toHaveBeenCalledTimes(2);
  await r.b.call('addModel',{provider:'openrouter',name:'org/cant'});
  for (const role of ['boss','hands'] as const) expect(await r.b.call('setModel',{role,model:'openrouter:org/cant'})).toEqual({ok:false,why:'model-tools'});
  expect(trial).toHaveBeenCalledTimes(4);
  expect(r.b.state.catalogs.openrouter!.models.find(m => m.id === model)).toMatchObject({hands:true, probe:'tools'});
  trial.mockResolvedValue('pixels');
  await r.b.call('addModel',{provider:'openrouter',name:'org/manual'});
  expect(await hands()).toEqual({ok:true});
  expect(trial).toHaveBeenCalledTimes(5);
  for (const name of ['abc\u202e','\na','../x', 'a'.repeat(161),'team/m:batch']) expect((await r.b.call('addModel',{provider:'openrouter',name})).ok).toBe(false);
});

test('Respect native capabilities, Responses-only models and regional pricing', async () => {
  await serve((r,s) => {
    if (r.url?.endsWith('/endpoints')) return s.end(JSON.stringify({data:{endpoints:[{tag:'coreweave/fp8',pricing:{prompt:'0.00000015',completion:'0.0000006'}}]}}));
    s.end(JSON.stringify({data:[
      {id:'deepseek/deepseek-v4.1-flash-1214',supported_parameters:['tools'],pricing:{prompt:'0.00000002',completion:'0.0000001'}},
      {id:'~alias',name:'a\u202eb',capabilities:{image_input:{supported:false}}},
      {id:'text',input_modalities:['text']},{id:'kimi',supports_image_in:false},{id:'retired',lifecycle:'retired'},
      {id:'available',name:'x'.repeat(121)},
    ]}));
  });
  expect((await relay.listModels('openrouter')).models[0]?.usd).toEqual({in:0.15,out:0.6});
  expect((await relay.listModels('anthropic')).models.slice(1)).toMatchObject([{name:'~alias',hands:false},{hands:false},{hands:false},{name:'available',hands:true}]);
  const r = rig = await Rig.make();
  await r.b.call('setKey',{provider:'openai',key:'good-test-value'});
  await r.until(()=>r.b.state.providers.some(p=>p.id==='openai'&&p.state==='ok'));
  expect(await r.b.call('setModel',{model:'openai:gpt-6.3-astra',role:'boss'})).toEqual({ok:false,why:'model-router'});
});

test('Track final stream usage and return signatures to the originating provider', async () => {
  const requests: Record<string,unknown>[]=[];
  await serve((r,s)=>{
    if (r.method==='GET') { s.end('{}'); return; }
    let body='';
    r.on('data',c=>body+=String(c)).on('end',()=>{
      requests.push(JSON.parse(body));
      const delta={reasoning_content:'kept',tool_calls:[{index:0,id:'call-a',extra_content:{google:{thought_signature:'signature'}}}]};
      s.end('data: '+JSON.stringify({choices:[{delta}],usage:{prompt_tokens:50,completion_tokens:20}})+'\n\ndata: [DONE]\n\n');
    });
  });
  relay.setRoutes(provider=>({provider,upstream:provider==='openai'?'gpt-6-sol':'test',usd:null}));
  for (const {id} of PROVIDERS) {
    const token=relay.issue({holder:id,model:id,calls:2,usd:1});
    const ask=async(messages:unknown[])=>{
      const res=await fetch('http://127.0.0.1:'+port+'/v1/chat/completions',{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({model:id,messages,stream:true,temperature:0.2,top_p:0.1,tool_choice:'required'})});
      await res.text();
      expect(res.status).toBe(200);
      return requests.at(-1)!;
    };
    const body=await ask([{role:'user',content:'test'}]);
    expect(body.tool_choice).toBe(['anthropic','gemini','glm','minimax'].includes(id)?'auto':'required');
    if (id==='openai') expect(body.reasoning_effort).toBe('none');
    if (['anthropic','kimi'].includes(id)) { expect(body.temperature).toBeUndefined(); expect(body.top_p).toBeUndefined(); }
    if (id==='minimax') expect(body).toMatchObject({temperature:1,top_p:0.95,stream_options:{include_usage:true}});
    if (id==='glm') expect(body.stream_options).toEqual({chunk_include_usage:true});
    expect(relay.spent(id)).toMatchObject({in:50,out:20,usd:null,unpriced:true});
    if (['deepseek','gemini','minimax','kimi'].includes(id)) {
      const next=await ask([{role:'assistant',tool_calls:[{id:'call-a'}]}]);
      expect(next.messages).toMatchObject([{reasoning_content:'kept',tool_calls:[{extra_content:{google:{thought_signature:'signature'}}}]}]);
    }
  }
});

test('Keep reference prices when quotes are missing', async () => {
  const r = rig = await Rig.make(0);
  const upstream = 'claude-opus-5-6', model = 'anthropic:' + upstream;
  vi.spyOn(r.relay, 'listModels').mockResolvedValue({ error: null, models: [{ upstream, name: upstream, usd: null, hands: true }] });
  await r.b.call('setKey', { provider: 'anthropic', key: KEY });
  await r.until(() => r.b.state.catalogs.anthropic!.models[0]?.name === upstream);
  expect(r.b.state.catalogs.anthropic!.models[0]?.usd).toEqual({ in: 4, out: 20 });
  await serve((_req,s) => s.end(JSON.stringify({ choices: [], usage: { prompt_tokens: 30000, completion_tokens: 500 } })));
  const token = relay.issue({ holder: 'a', model, calls: 150, usd: 1 });
  for (let n = 1; n <= 9; n++) {
    const response = await fetch('http://127.0.0.1:'+port+'/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify({ model, messages: [] }) });
    expect(response.status).toBe(n <= 8 ? 200 : 402);
    await response.text();
  }
  expect(relay.used('a')).toMatchObject({calls: 8, usd: 1.04, over: 'usd'});
  expect(relay.spent('a')?.about).toBe(true);
});

test('Require both model choices before direct dispatch', async () => {
  const r = rig = await Rig.make(0);
  vi.spyOn(r.relay, 'probeModel').mockResolvedValue('pixels');
  await r.b.call('setKey', {provider: 'kimi', key: KEY});
  await r.until(() => r.b.state.providers.find(p => p.id === 'kimi')?.state === 'ok');
  await r.tell('Prepare Alpha');
  expect(r.b.state.trouble).toEqual({kind:'model', role:'boss', first:true});
  await r.b.call('addModel',{provider:'kimi', name:'sample'});
  await r.b.call('setModel',{role:'boss',model:'kimi:sample'});
  expect(r.b.state.trouble).toEqual({kind:'model', role:'hands', first:true});
  await r.b.call('setModel',{role:'hands',model:'kimi:sample'});
  expect(r.b.state.trouble).toBeNull();
});

test('Retry text-only answers once and bill all trial attempts', async () => {
  const limits: number[] = [];
  await serve((r,s) => {
    let body = '';
    r.on('data', c => body += String(c)).on('end', () => {
      limits.push(JSON.parse(body).max_tokens);
      s.end(JSON.stringify({choices:[{finish_reason: limits.length === 1 ? 'length' : 'stop', message:{content:'answer'}}],usage:{prompt_tokens:10, completion_tokens:2}}));
    });
  });
  relay.setRoutes(() => ({provider:'kimi',upstream:'fake',usd:null}));
  expect(await relay.probeModel('kimi:fake', false)).toBe('retry');
  expect(await relay.probeModel('kimi:fake', false)).toBe('unsupported');
  expect(limits).toEqual([8192,8192,8192]);
  expect([...relay.day(new Date().toLocaleDateString('sv-SE')).values()].map(s => s.unpricedCalls).sort()).toEqual([1,2]);
});

test('Retain usage from an interrupted unpriced stream', async () => {
  await serve((_r, s) => {
    s.write('data: {"usage":{"prompt_tokens":27,"completion_tokens":9}}\n\n');
    setTimeout(() => s.destroy(), 50);
  });
  relay.setRoutes(() => ({provider:'kimi',upstream:'fake',usd:null}));
  const token = relay.issue({holder:'a',model:'kimi:fake',calls:2,usd:1});
  await fetch('http://127.0.0.1:'+port+'/v1/chat/completions',{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({model:'kimi:fake',stream:true,messages:[]})}).then(r => r.text()).catch(() => null);
  expect(relay.spent('a')).toMatchObject({unpricedCalls:1,in:27,out:9,usd:null});
});
