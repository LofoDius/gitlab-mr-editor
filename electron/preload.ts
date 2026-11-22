import { contextBridge, ipcRenderer } from 'electron';
import type { Api } from '../shared/types.js';
const methods = [
  'settings',
  'cancelOperation',
  'closeReady',
  'connect',
  'restore',
  'disconnect',
  'saveSettings',
  'projects',
  'project',
  'mrs',
  'mr',
  'open',
  'snapshot',
  'draft',
  'discard',
  'send',
  'discussions',
  'comment',
  'resolve',
  'action',
  'javaStart',
  'javaStop',
  'lsp',
  'lspNotify',
  'documentUri',
  'readCode',
] as const;
const api: Record<string, any> = Object.fromEntries(
  methods.map((method) => [method, (...args: unknown[]) => ipcRenderer.invoke(method, ...args)]),
);
for (const [name, channel] of [
  ['onStatus', 'status'],
  ['onBeforeClose', 'before-close'],
  ['onLsp', 'lsp-event'],
]) {
  api[name] = (callback: (...args: any[]) => void) => {
    const listener = (_event: unknown, value: unknown) => callback(value);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  };
}
contextBridge.exposeInMainWorld('api', api as unknown as Api);
