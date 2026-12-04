const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { AiProviderStore, resolveEndpoints } = require('../electron/ai-providers.cjs');
const { renderMarkdown } = require('../renderer/markdown-view.js');
const { prepareHtmlOutput } = require('../electron/html.cjs');

test('服务商地址规范化与 /models、Chat、Anthropic 端点推导', () => {
  const oai = resolveEndpoints('openai', 'https://api.example.com/v1/chat/completions');
  assert.equal(oai.baseUrl, 'https://api.example.com/v1');
  assert.equal(oai.modelsUrl, 'https://api.example.com/v1/models');
  assert.equal(oai.chatUrl, 'https://api.example.com/v1/chat/completions');

  const ant = resolveEndpoints('anthropic', 'https://api.anthropic.com');
  assert.equal(ant.modelsUrl, 'https://api.anthropic.com/v1/models');
  assert.equal(ant.chatUrl, 'https://api.anthropic.com/v1/messages');

  assert.throws(() => resolveEndpoints('openai', 'ftp://bad.example.com'), /HTTP/);
  assert.throws(() => resolveEndpoints('openai', 'https://user:pass@api.example.com/v1'), /API Key/);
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

    const store = new AiProviderStore(dir, { safeStorage: fakeSafeStorage, fetchImpl: fakeFetch });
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

    // OpenAI 协议真实参数与输入角色拼装验证
    const htmlRes = await store.generate({
      aiConfig: { providerId: 'openai', model: 'gpt-4.1', temperature: 0.2, topP: 0.85, maxTokens: 2048, reasoningEffort: 'high', timeoutSeconds: 60 },
      outputFormat: 'html',
      inputs: [
        { role: 'prompt', name: '风格约束', content: '使用深色标题' },
        { role: 'task', name: '生成任务', content: '制作产品着陆页' },
        { role: 'text', name: '产品素材', content: 'Kanban 1.5 支持双端同步' }
      ]
    });
    assert.equal(htmlRes.outputFormat, 'html');
    const prepared = prepareHtmlOutput(htmlRes.content);
    assert.match(prepared, /<style>\.hero\{color:#123456\}<\/style>/);
    assert.match(prepared, /<h1>生成页<\/h1>/);
    const chatReq = requests.at(-1);
    assert.equal(chatReq.body.model, 'gpt-4.1');
    assert.equal(chatReq.body.temperature, 0.2);
    assert.equal(chatReq.body.top_p, 0.85);
    assert.equal(chatReq.body.max_tokens, 2048);
    assert.equal(chatReq.body.reasoning_effort, 'high');
    assert.match(chatReq.body.messages[0].content, /风格约束|使用深色标题/);
    assert.match(chatReq.body.messages[1].content, /制作产品着陆页/);
    assert.match(chatReq.body.messages[1].content, /Kanban 1.5 支持双端同步/);

    // Anthropic 协议生成 Markdown 文档验证
    await store.saveProvider({ id: 'anthropic', name: 'Claude', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'sk-ant-2' });
    const mdRes = await store.generate({
      aiConfig: { providerId: 'anthropic', model: 'claude-sonnet-4-5', temperature: 0.5, topP: null, maxTokens: 1024, reasoningEffort: '', timeoutSeconds: 90 },
      outputFormat: 'markdown',
      inputs: [{ role: 'task', name: '周报', content: '总结本周进展' }]
    });
    assert.equal(mdRes.outputFormat, 'markdown');
    assert.equal(mdRes.content, '# Anthropic 报告\n\n- 条目一');
    assert.equal(requests.at(-1).headers['x-api-key'], 'sk-ant-2');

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
