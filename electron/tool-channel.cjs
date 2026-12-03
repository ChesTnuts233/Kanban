// 仅用于同一工具的 Node provider 与 Electron 主进程，不跨工具直连。
const crypto = require('node:crypto');
function createChannel(peer) {
  const pending = new Map(), handlers = new Map();
  const send = message => new Promise((resolve, reject) => {
    if (!peer.connected) { reject(new Error('HUB 工具通道已断开')); return; }
    peer.send(message, error => error ? reject(error) : resolve());
  });
  peer.on('message', async message => {
    if (!message || message.protocol !== 'kanban-tool-v1') return;
    if (message.reply) {
      const item = pending.get(message.reply); if (!item) return;
      pending.delete(message.reply); clearTimeout(item.timer);
      message.error ? item.reject(new Error(message.error)) : item.resolve(message.value);
    } else if (message.id) {
      try {
        const fn = handlers.get(message.method); if (!fn) throw new Error('工具接口不存在：' + message.method);
        const value = await fn(message.input); await send({ protocol: 'kanban-tool-v1', reply: message.id, value });
      } catch (error) { if (peer.connected) await send({ protocol: 'kanban-tool-v1', reply: message.id, error: error.message }).catch(() => {}); }
    }
  });
  peer.on('disconnect', () => { for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error('HUB 工具通道已断开')); } pending.clear(); });
  return {
    handle: (method, fn) => handlers.set(method, fn),
    call(method, input, timeout = 125000) {
      return new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('工具调用超时；未自动重试')); }, timeout);
        pending.set(id, { resolve, reject, timer });
        send({ protocol: 'kanban-tool-v1', id, method, input }).catch(error => { clearTimeout(timer); pending.delete(id); reject(error); });
      });
    }
  };
}
module.exports = { createChannel };
