const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { AiProviderStore, resolveEndpoints, extractSummaryAndContent } = require('../electron/ai-providers.cjs');
const Model = require('../renderer/mindmap-model.js');
const { renderMarkdown } = require('../renderer/markdown-view.js');

test('服务商地址规范化与 /models、Chat、Anthropic 端点推导', () => {
  const oai = resolveEndpoints('openai', 'https://api.example.com/v1/chat/completions');
  assert.equal(oai.baseUrl, 'https://api.example.com/v1');
  assert.equal(oai.modelsUrl, 'https://api.example.com/v1/models');
  assert.equal(oai.chatUrl, 'https://api.example.com/v1/chat/completions');

  const ant = resolveEndpoints('anthropic', 'https://api.anthropic.com');
  assert.equal(ant.modelsUrl, 'https://api.anthropic.com/v1/models');
  assert.equal(ant.chatUrl, 'https://api.anthropic.com/v1/messages');

  const sub2apiCases = [
    ['usapi.example.com', 'https://usapi.example.com/v1'],
    ['https://usapi.example.com', 'https://usapi.example.com/v1'],
    ['https://usapi.example.com/v1', 'https://usapi.example.com/v1'],
    ['https://usapi.example.com/group/v1', 'https://usapi.example.com/group/v1'],
    ['https://usapi.example.com/group/v1/responses', 'https://usapi.example.com/group/v1'],
    ['https://usapi.example.com/group/v1/chat/completions', 'https://usapi.example.com/group/v1'],
    ['https://usapi.example.com/group/v1/messages', 'https://usapi.example.com/group/v1'],
    ['https://usapi.example.com/group/v1/models', 'https://usapi.example.com/group/v1'],
    ['localhost:8787/v1/responses', 'http://localhost:8787/v1'],
    ['127.0.0.1:8787/group/v1/models', 'http://127.0.0.1:8787/group/v1']
  ];
  for (const [input, baseUrl] of sub2apiCases) {
    const endpoints = resolveEndpoints('sub2api', input);
    assert.equal(endpoints.baseUrl, baseUrl);
    assert.equal(endpoints.modelsUrl, baseUrl + '/models');
    assert.equal(endpoints.responsesUrl, baseUrl + '/responses');
  }

  assert.throws(() => resolveEndpoints('openai', 'ftp://bad.example.com'), /HTTP/);
  assert.throws(() => resolveEndpoints('openai', 'https://user:pass@api.example.com/v1'), /API Key/);
});

test('全部推理档位传递给外部 Agent', () => {
  for(const effort of ['', 'minimal','low','medium','high','xhigh','max','ultra']) assert.equal(Model.validateAiConfig({providerId:'p',model:'m',reasoningEffort:effort}).reasoningEffort,effort);
});

test('服务商密钥按需延迟解密、更换域名自动隔离旧密钥、支持 OpenAI 与 Anthropic 生成参数转发', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kanban-ai-providers-'));
  try {
    let decryptCalls = 0;
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: str => Buffer.from('enc:' + str, 'utf8'),
      decryptString: buf => {
        decryptCalls++;
        return buf.toString('utf8').replace(/^enc:/, '');
      }
    };

    const requests = [];
    const fakeFetch = async (url, init) => {
      requests.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/models')) {
        return { ok: true, status: 200, json: async () => ({ data: [{ id: 'gpt-4.1' }, { id: 'o4-mini' }] }) };
      }
      if (url.endsWith('/messages')) {
        return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '```markdown\n# Anthropic 报告\n\n- 条目一\n```' }] }) };
      }
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '```html\n<style>.hero{color:#123456}</style><section class="hero"><h1>生成页</h1></section>\n```' } }] }) };
    };

    const runs=[];
    const runAgent=async args=>{
      runs.push(args);
      return args.protocol==='anthropic'
        ? 'NODE_SUMMARY: 汇总本周核心研发进展与里程碑。\n---\n# Anthropic 报告\n\n- 条目一'
        : 'NODE_SUMMARY: 展示双端同步特性的响应式产品着陆页。\n---\n<h1>生成页</h1>';
    };
    const store = new AiProviderStore(dir, {safeStorage:fakeSafeStorage,fetchImpl:fakeFetch,runAgent});
    await store.saveProvider({ id: 'openai', name: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-secret-1' });

    // 列表查询绝不暴露明文密钥，也不触发钥匙串解密
    const listed = await store.list();
    assert.equal(decryptCalls, 0);
    const savedOpenai = listed.providers.find(p => p.id === 'openai');
    assert.equal(savedOpenai.hasKey, true);
    assert.equal(savedOpenai.apiKey, undefined);
    const rawDisk = await fs.readFile(path.join(dir, 'ai-providers.json'), 'utf8');
    assert.doesNotMatch(rawDisk, /sk-secret-1/);

    // 获取模型列表时才按需解密并缓存模型
    const fetched = await store.fetchModels({ providerId: 'openai' });
    assert.equal(decryptCalls, 1);
    assert.deepEqual(fetched.models, ['gpt-4.1', 'o4-mini']);
    assert.equal(requests.at(-1).headers.Authorization, 'Bearer sk-secret-1');

    // OpenAI 协议真实参数与内嵌三类输入角色拼装验证
    const htmlRes = await store.generate({
      name: '产品着陆页节点',
      aiConfig: { providerId: 'openai', model: 'gpt-4.1', temperature: 0.2, topP: 0.85, maxTokens: 2048, reasoningEffort: 'high', timeoutSeconds: 60 },
      outputFormat: 'html',
      inputs: {
        prompt: '使用深色标题',
        task: '制作产品着陆页',
        text: 'Kanban 1.5 支持双端同步'
      }
    });
    assert.equal(htmlRes.outputFormat, 'html');
    assert.equal(htmlRes.content, '<h1>生成页</h1>');
    assert.equal(htmlRes.summary, '展示双端同步特性的响应式产品着陆页。');
    assert.equal(runs[0].cfg.maxTokens,2048);assert.equal(runs[0].cfg.temperature,0.2);assert.equal(runs[0].cfg.topP,0.85);
    assert.equal(runs[0].cfg.reasoningEffort,'high');assert.equal(runs[0].protocol,'openai');assert.equal(runs[0].apiKey,'sk-secret-1');
    assert.match(runs[0].systemText,/使用深色标题/);assert.match(runs[0].userText,/产品着陆页节点/);assert.match(runs[0].userText,/制作产品着陆页/);assert.match(runs[0].userText,/Kanban 1.5 支持双端同步/);

    // Anthropic 协议生成 Markdown 文档与节点简介提取验证
    await store.saveProvider({ id: 'anthropic', name: 'Claude', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'sk-ant-2' });
    const mdRes = await store.generate({
      name: '周报节点',
      aiConfig: { providerId: 'anthropic', model: 'claude-sonnet-4-5', temperature: 0.5, topP: null, maxTokens: 1024, reasoningEffort: '', timeoutSeconds: 90 },
      outputFormat: 'markdown',
      inputs: { task: '总结本周进展', prompt: '', text: '' }
    });
    assert.equal(mdRes.outputFormat, 'markdown');
    assert.equal(mdRes.content,'# Anthropic 报告\n\n- 条目一');
    assert.equal(mdRes.summary,'汇总本周核心研发进展与里程碑。');
    assert.equal(runs[1].protocol,'anthropic');assert.equal(runs[1].apiKey,'sk-ant-2');

    // 未带 NODE_SUMMARY 前缀时自动提取干净摘要兜底
    const fallback = extractSummaryAndContent('<h1>系统架构</h1><p>主进程与渲染层解耦。</p>', 'html');
    assert.equal(fallback.content, '<h1>系统架构</h1><p>主进程与渲染层解耦。</p>');
    assert.match(fallback.summary, /系统架构.*主进程与渲染层解耦/);

    // 更换服务商域名且未重填密钥时，自动清除旧密钥防止泄露
    await store.saveProvider({ id: 'openai', name: 'Other Relay', protocol: 'openai', baseUrl: 'https://other-host.example.com/v1' });
    const afterHostChange = (await store.list()).providers.find(p => p.id === 'openai');
    assert.equal(afterHostChange.hasKey, false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Markdown 渲染支持标题、表格、代码块并转义危险脚本与伪协议链接', () => {
  const md = [
    '# 架构说明',
    '',
    '包含 **加粗**、`inline()`、[安全链接](https://example.com) 与 [危险链接](javascript:alert(1))。',
    '',
    '| 模块 | 状态 |',
    '| --- | --- |',
    '| AI 节点 | 已完成 |',
    '',
    '<script>window.hacked=1</script>'
  ].join('\n');
  const html = renderMarkdown(md);
  assert.match(html, /<h1>架构说明<\/h1>/);
  assert.match(html, /<strong>加粗<\/strong>/);
  assert.match(html, /<code>inline\(\)<\/code>/);
  assert.match(html, /href="https:\/\/example\.com\/"/);
  assert.doesNotMatch(html, /javascript:/i);
  assert.doesNotMatch(html, /<script>/i);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<table>[\s\S]*<th>模块<\/th>[\s\S]*<td>AI 节点<\/td>/);
});
