import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/features/register.all.js';
import 'monaco-editor/languages/definitions/java/register.js';
import 'monaco-editor/languages/definitions/xml/register.js';
import 'monaco-editor/languages/definitions/yaml/register.js';
import 'monaco-editor/languages/definitions/ini/register.js';
import 'monaco-editor/languages/definitions/markdown/register.js';
import 'monaco-editor/languages/definitions/kotlin/register.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
(self as any).MonacoEnvironment = { getWorker: () => new EditorWorker() };
monaco.editor.defineTheme('mr-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#181c24',
    'editorGutter.background': '#181c24',
    'scrollbarSlider.background': '#505b71',
    'scrollbarSlider.hoverBackground': '#687791',
    'scrollbarSlider.activeBackground': '#8291ad',
    'diffEditor.insertedTextBackground': '#2c9c5630',
    'diffEditor.removedTextBackground': '#de566130',
  },
});
export const editorScrollbar: monaco.editor.IEditorScrollbarOptions = {
  verticalScrollbarSize: 8,
  horizontalScrollbarSize: 8,
};

export const language = (name: string) =>
  ({
    java: 'java',
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    json: 'json',
    xml: 'xml',
    yml: 'yaml',
    yaml: 'yaml',
    md: 'markdown',
    kt: 'kotlin',
    gradle: 'groovy',
    properties: 'ini',
  })[name.split('.').pop() || ''] || 'plaintext';

export { monaco };
