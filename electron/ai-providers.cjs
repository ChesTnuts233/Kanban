const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { atomicWrite } = require('./storage.cjs');
const Model = require('../renderer/mindmap-model.js');
const {runOpenCode} = require('./opencode-runner.cjs');

const DEFAULT_PROVIDERS = [
  { id: 'sub2api', name: 'Sub2API', protocol: 'sub2api', baseUrl: 'https://your-sub2api-host.example/v1', builtin: true, models: [] },
  { id: 'openai', name: 'OpenAI / 兼容服务', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', builtin: true, models: [] },
  { id: 'anthropic', name: 'Anthropic Claude', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', builtin: true, models: [] },
  { id: 'deepseek', name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', builtin: true, models: [] },
  { id: 'ollama', name: 'Ollama (本地)', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', builtin: true, models: [] }
];

function resolveEndpoints(protocol, rawUrl) {
  if (!['openai', 'anthropic', 'sub2api'].includes(protocol)) {
    throw new Error('不支持的模型协议类型。');
  }
  let input = String(rawUrl || '').trim();
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(input)) {
    input = (/^(?:localhost|127\.0\.0\.1)(?::|\/|$)/i.test(input) ? 'http://' : 'https://') + input;
  }
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error('请输入有效的 HTTP 或 HTTPS 服务商接口地址。');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('服务商地址仅支持 HTTP/HTTPS，认证请填写在 API Key 中。');
  }
  let pathname = url.pathname.replace(/\/+$/, '');
  pathname = pathname
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/responses$/i, '')
    .replace(/\/messages$/i, '')
    .replace(/\/models$/i, '')
    .replace(/\/+$/, '');
  if (!pathname) pathname = '/v1';
  url.search = '';
  url.hash = '';
  url.pathname = pathname;
  const baseUrl = url.toString().replace(/\/+$/, '');
  return {
    origin: url.origin,
    baseUrl,
    modelsUrl: baseUrl + '/models',
    responsesUrl: baseUrl + '/responses',
    chatUrl: baseUrl + (protocol === 'anthropic' ? '/messages' : '/chat/completions'),
    messagesUrl: baseUrl + '/messages'
  };
}


function unwrapCodeFence(raw, format) {
  const trimmed = String(raw ?? '').trim();
  const re = format === 'html'
    ? /^```(?:html|htm)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i
    : /^```(?:markdown|md)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i;
  const match = trimmed.match(re);
  return match ? match[1].trim() : trimmed;
}

function extractSummaryAndContent(raw, format) {
  const unwrapped = unwrapCodeFence(raw, format);
  const match = unwrapped.match(/^\s*NODE_SUMMARY\s*[:：]\s*([^\r\n]+)\r?\n(?:\s*---+\s*\r?\n)?([\s\S]+)$/i);
  if (match) {
    const summary = match[1].trim().replace(/^["'「『]|["'」』]$/g, '').slice(0, 160);
    const content = unwrapCodeFence(match[2], format);
    return {
      content,
      summary: summary || Model.summarizeContent(content, format)
    };
  }
  return {
    content: unwrapped,
    summary: Model.summarizeContent(unwrapped, format)
  };
}

function normalizeInputEntries(inputs) {
  if (inputs && typeof inputs === 'object' && !Array.isArray(inputs)) {
    return Model.inputRoles
      .map(role => ({
        role,
        name: Model.roleLabels[role] || role,
        content: String(inputs[role] ?? '').trim()
      }))
      .filter(item => item.content.length > 0);
  }
  if (!Array.isArray(inputs)) return [];
  return inputs
    .map(item => ({
      role: Model.inputRoles.includes(item?.role) ? item.role : 'text',
      name: String(item?.name || Model.roleLabels[item?.role] || '输入').trim().slice(0, 100),
      content: String(item?.content ?? '').trim()
    }))
    .filter(item => item.content.length > 0);
}

function buildMessages(outputFormat, inputs, nodeName = '') {
  if (!['html', 'markdown'].includes(outputFormat)) {
    throw new Error('节点输出类型目前仅限 HTML 或 Markdown 文档。');
  }
  const normalized = normalizeInputEntries(inputs);
  if (!normalized.length) {
    throw new Error('请先在节点工作台左侧填写至少一项输入（任务说明、提示词或文本内容）。');
  }

  const summaryRule = '请在最终回复的第一行先输出 `NODE_SUMMARY: <用 1～2 句简明中文概括本思维导图节点的核心内容，不超过 80 字>`，第二行输出 `---`，从第三行起紧接着输出正文：';
  const formatInstruction = outputFormat === 'html'
    ? summaryRule + '直接输出完整、语义清晰、响应式的静态 HTML 文档（可包含内联 <style> 样式，不要包含外部脚本，正文不要用 ```html 代码块包裹，也不要夹带额外解释）。'
    : summaryRule + '直接输出结构清晰的 Markdown 文档正文（正文不要用最外层 ```markdown 代码块包裹整篇文档）。';

  const prompts = normalized.filter(i => i.role === 'prompt');
  const tasks = normalized.filter(i => i.role === 'task');
  const texts = normalized.filter(i => i.role === 'text');

  const systemText = [
    formatInstruction,
    ...prompts.map(p => (prompts.length > 1 || (p.name && p.name !== '提示词')) ? `【提示词：${p.name}】\n${p.content}` : p.content)
  ].join('\n\n');

  const titleLine = typeof nodeName === 'string' && nodeName.trim() ? [`【当前思维导图节点：${nodeName.trim().slice(0, 100)}】`] : [];
  const userSections = [
    ...titleLine,
    ...tasks.map(t => `【任务说明：${t.name}】\n${t.content}`),
    ...texts.map(t => `【输入文本：${t.name}】\n${t.content}`)
  ];
  const userText = (tasks.length || texts.length)
    ? userSections.join('\n\n')
    : [...titleLine, ...prompts.map(p => p.content)].join('\n\n');

  return { systemText, userText, normalizedInputs: normalized };
}

class AiProviderStore {
  constructor(directory, options = {}) {
    this.file = path.join(directory, 'ai-providers.json');
    this.safeStorage = options.safeStorage || null;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.runAgent = options.runAgent || runOpenCode;
    this.testMode = Boolean(options.testMode);
    this.memoryKeys = new Map();
    this.queue = Promise.resolve();
  }

  canEncrypt() {
    return !this.testMode && Boolean(this.safeStorage?.isEncryptionAvailable?.());
  }

  async readRaw() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.providers)) {
        throw new Error('模型服务商配置文件格式无效。');
      }
      for (const builtin of DEFAULT_PROVIDERS) {
        if (!parsed.providers.some(provider => provider?.id === builtin.id)) {
          parsed.providers.push({ ...builtin, models: [...builtin.models] });
        }
      }
      return parsed;
    } catch (error) {
      if (error.code === 'ENOENT') {
        return { version: 1, providers: DEFAULT_PROVIDERS.map(p => ({ ...p, models: [...p.models] })) };
      }
      throw error;
    }
  }

  mutate(fn) {
    const job = this.queue.catch(() => {}).then(async () => {
      const state = await this.readRaw();
      const result = await fn(state);
      await atomicWrite(this.file, JSON.stringify(state, null, 2), true);
      return result;
    });
    this.queue = job;
    return job;
  }

  hasStoredKey(entry) {
    return Boolean(this.memoryKeys.get(entry.id) || entry.encryptedKey || (this.testMode && entry.testKey));
  }

  // 按需延迟读取密钥，避免启动或打开弹窗时触发 macOS 钥匙串授权框
  resolveKey(entry) {
    if (this.memoryKeys.has(entry.id)) return this.memoryKeys.get(entry.id);
    if (this.testMode && typeof entry.testKey === 'string') return entry.testKey;
    if (entry.encryptedKey && this.canEncrypt()) {
      return this.safeStorage.decryptString(Buffer.from(entry.encryptedKey, 'base64'));
    }
    return '';
  }

  publicEntry(entry) {
    return {
      id: entry.id,
      name: entry.name,
      protocol: entry.protocol || 'openai',
      baseUrl: entry.baseUrl,
      builtin: Boolean(entry.builtin),
      models: Array.isArray(entry.models) ? entry.models : [],
      hasKey: this.hasStoredKey(entry)
    };
  }

  async list() {
    await this.queue.catch(() => {});
    const state = await this.readRaw();
    return {
      canEncrypt: this.canEncrypt() || this.testMode,
      providers: state.providers.map(p => this.publicEntry(p))
    };
  }

  saveProvider(input = {}) {
    return this.mutate(async state => {
      const protocol = input.protocol || 'openai';
      const endpoints = resolveEndpoints(protocol, input.baseUrl);
      const name = String(input.name || '').trim().slice(0, 80);
      if (!name) throw new Error('请填写模型服务商名称。');

      let id = typeof input.id === 'string' && input.id.trim() ? input.id.trim().slice(0, 80) : '';
      let existing = id ? state.providers.find(p => p.id === id) : null;

      if (!existing) {
        id = id || ('custom-' + crypto.randomUUID().slice(0, 8));
        existing = { id, name, protocol, baseUrl: endpoints.baseUrl, builtin: false, models: [] };
        state.providers.push(existing);
      } else {
        const oldOrigin = (() => { try { return resolveEndpoints(existing.protocol || 'openai', existing.baseUrl).origin; } catch { return ''; } })();
        if (oldOrigin && oldOrigin !== endpoints.origin && !input.apiKey) {
          // 更换服务商域名且未重新输入密钥时自动清空旧密钥，防止旧密钥发往新地址
          delete existing.encryptedKey;
          delete existing.testKey;
          this.memoryKeys.delete(existing.id);
          existing.models = [];
        }
        existing.name = name;
        existing.protocol = protocol;
        existing.baseUrl = endpoints.baseUrl;
      }

      if (Array.isArray(input.models)) {
        existing.models = [...new Set(input.models.map(m => String(m || '').trim()).filter(Boolean))].slice(0, 500);
      }

      if (input.clearKey) {
        delete existing.encryptedKey;
        delete existing.testKey;
        this.memoryKeys.delete(existing.id);
      } else if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
        const key = input.apiKey.trim();
        if (this.testMode) {
          existing.testKey = key;
        } else if (this.canEncrypt()) {
          existing.encryptedKey = this.safeStorage.encryptString(key).toString('base64');
        } else {
          this.memoryKeys.set(existing.id, key);
        }
      }

      return {
        provider: this.publicEntry(existing),
        providers: state.providers.map(p => this.publicEntry(p))
      };
    });
  }

  removeProvider(providerId) {
    return this.mutate(async state => {
      const target = state.providers.find(p => p.id === providerId);
      if (!target) throw new Error('未找到指定的模型服务商。');
      if (target.builtin) throw new Error('内置预设服务商无需删除，可直接修改地址或清空密钥。');
      state.providers = state.providers.filter(p => p.id !== providerId);
      this.memoryKeys.delete(providerId);
      return { providers: state.providers.map(p => this.publicEntry(p)) };
    });
  }

  async fetchModels(input = {}) {
    await this.queue.catch(() => {});
    const state = await this.readRaw();
    const saved = input.providerId ? state.providers.find(p => p.id === input.providerId) : null;
    const protocol = input.protocol || saved?.protocol || 'openai';
    const baseUrl = input.baseUrl || saved?.baseUrl;
    if (!baseUrl) throw new Error('请先填写服务商接口地址。');
    const endpoints = resolveEndpoints(protocol, baseUrl);

    let apiKey = typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : '';
    if (!apiKey && saved) {
      const savedOrigin = (() => { try { return resolveEndpoints(saved.protocol || 'openai', saved.baseUrl).origin; } catch { return ''; } })();
      if (savedOrigin === endpoints.origin) {
        apiKey = this.resolveKey(saved);
      }
    }

    const headers = { Accept: 'application/json' };
    if (protocol === 'anthropic') {
      headers['anthropic-version'] = '2023-06-01';
      if (apiKey) headers['x-api-key'] = apiKey;
    } else if (apiKey) {
      headers.Authorization = 'Bearer ' + apiKey;
    }

    let response;
    try {
      response = await this.fetchImpl(endpoints.modelsUrl, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(20000)
      });
    } catch (error) {
      throw new Error('无法连接服务商模型列表接口（' + endpoints.modelsUrl + '）：' + (error.message || '网络错误'));
    }
    if (!response.ok) {
      const hints = { 401: 'API Key 无效或未填写', 403: '接口拒绝访问', 404: '该服务商未提供 /models 列表接口，可直接手动输入模型名' };
      throw new Error('获取模型列表返回 HTTP ' + response.status + '：' + (hints[response.status] || '请求失败'));
    }
    let body;
    try {
      body = await response.json();
    } catch {
      throw new Error('模型列表接口返回的内容不是合法 JSON。');
    }
    const listRaw = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : null;
    if (!listRaw) throw new Error('模型列表接口缺少 data 或 models 数组字段。');
    const models = [...new Set(listRaw.map(item => String(item?.id || item?.name || '').trim()).filter(Boolean))].sort();

    if (saved) {
      const savedOrigin = (() => { try { return resolveEndpoints(saved.protocol || 'openai', saved.baseUrl).origin; } catch { return ''; } })();
      if (savedOrigin === endpoints.origin) {
        await this.mutate(s => {
          const item = s.providers.find(p => p.id === saved.id);
          if (item) item.models = models.slice(0, 500);
        });
      }
    }
    return { models, modelsUrl: endpoints.modelsUrl };
  }

  async generate({ name, aiConfig, outputFormat, inputs, signal, authorize, report }) {
    const validCfg = Model.validateAiConfig(aiConfig);
    if (!validCfg.providerId) throw new Error('请先选择模型提供商。');
    if (!validCfg.model.trim()) throw new Error('请先选择或填写模型名称。');

    await this.queue.catch(() => {});
    const state = await this.readRaw();
    const provider = state.providers.find(p => p.id === validCfg.providerId);
    if (!provider) throw new Error('所选模型提供商不存在，请重新选择。');

    const protocol = provider.protocol || 'openai';
    const endpoints = resolveEndpoints(protocol, provider.baseUrl);
    const apiKey = this.resolveKey(provider);
    const { systemText, userText, normalizedInputs } = buildMessages(outputFormat, inputs, name);
    const scope = authorize && await authorize(normalizedInputs,{id:provider.id,name:provider.name,baseUrl:endpoints.baseUrl});
    const timeout=AbortSignal.timeout((validCfg.timeoutSeconds || 120)*1000);
    const raw=await this.runAgent({directory:path.dirname(this.file),scope,protocol,baseUrl:endpoints.baseUrl,apiKey,cfg:validCfg,systemText,userText,report,signal:signal?AbortSignal.any([timeout,signal]):timeout});
    const {content,summary}=extractSummaryAndContent(raw,outputFormat);
    if(!content.trim() || content.length>(outputFormat==='html'?1000000:500000)) throw Error('OpenCode 输出为空或超限。');
    return {outputFormat,content,summary};
  }
}

module.exports = {
  DEFAULT_PROVIDERS,
  AiProviderStore,
  resolveEndpoints,
  unwrapCodeFence,
  extractSummaryAndContent,
  normalizeInputEntries,
  buildMessages
};
