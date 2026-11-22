import { useEffect, useRef, useState } from 'react';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/features/register.all.js';
import 'monaco-editor/languages/definitions/java/register.js';
import 'monaco-editor/languages/definitions/xml/register.js';
import 'monaco-editor/languages/definitions/yaml/register.js';
import 'monaco-editor/languages/definitions/ini/register.js';
import 'monaco-editor/languages/definitions/markdown/register.js';
import 'monaco-editor/languages/definitions/kotlin/register.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import type { ChangedFile } from '../shared/types';
(self as any).MonacoEnvironment = { getWorker: () => new EditorWorker() };
monaco.editor.defineTheme('mr-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#181c24',
    'editorGutter.background': '#181c24',
    'diffEditor.insertedTextBackground': '#2c9c5630',
    'diffEditor.removedTextBackground': '#de566130',
  },
});
const language = (name: string) =>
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
const toRange = (r: any): monaco.IRange => ({
  startLineNumber: r.start.line + 1,
  startColumn: r.start.character + 1,
  endLineNumber: r.end.line + 1,
  endColumn: r.end.character + 1,
});

export function Editor({
  file,
  value,
  workspaceKey,
  javaReady,
  pending,
  onChange,
  onLine,
}: {
  file: ChangedFile;
  value: string;
  workspaceKey: string;
  javaReady: boolean;
  pending?: boolean;
  onChange: (value: string) => void;
  onLine: (line: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null),
    callback = useRef(onChange),
    lineCallback = useRef(onLine);
  const [definition, setDefinition] = useState<{ uri: string; content: string; line: number }>();
  const instance = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const readonly = !!pending || file.status === 'D' || file.binary || !!file.special;
  const readonlyRef = useRef(readonly);
  readonlyRef.current = readonly;
  useEffect(() => {
    instance.current?.updateOptions({ readOnly: readonly });
  }, [readonly]);
  callback.current = onChange;
  lineCallback.current = onLine;
  useEffect(() => {
    if (!host.current) return;
    let disposed = false,
      cleanup = () => {};
    (async () => {
      const uri = await window.api
        .documentUri(workspaceKey, file.path)
        .catch(() => `inmemory:///${encodeURIComponent(file.path)}`);
      if (disposed) return;
      const original = monaco.editor.createModel(file.before, language(file.path));
      const modified = monaco.editor.createModel(value, language(file.path), monaco.Uri.parse(uri));
      const editor = monaco.editor.createDiffEditor(host.current!, {
        theme: 'mr-dark',
        automaticLayout: true,
        renderSideBySide: true,
        renderGutterMenu: false,
        useInlineViewWhenSpaceIsLimited: false,
        renderSideBySideInlineBreakpoint: 0,
        originalEditable: false,
        readOnly: readonlyRef.current,
        fontSize: 13,
        fontFamily: 'Menlo, monospace',
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        renderWhitespace: 'selection',
        diffWordWrap: 'off',
      });
      instance.current = editor;
      editor.setModel({ original, modified });
      const changes = modified.onDidChangeContent(() =>
        callback.current(modified.getValue(undefined, true)),
      );
      const cursor = editor
        .getModifiedEditor()
        .onDidChangeCursorPosition((e) => lineCallback.current(e.position.lineNumber));
      let version = 1;
      const notify = (method: string, params: unknown) =>
        window.api.lspNotify(method, params).catch(() => {});
      const subscriptions: monaco.IDisposable[] = [];
      subscriptions.push(
        monaco.editor.registerEditorOpener({
          openCodeEditor: async (_source, resource, selection) => {
            if (resource.toString() === uri) return false;
            try {
              const content = await window.api.readCode(workspaceKey, resource.toString());
              setDefinition({
                uri: resource.toString(),
                content,
                line: selection
                  ? 'startLineNumber' in selection
                    ? selection.startLineNumber
                    : selection.lineNumber
                  : 1,
              });
            } catch (e) {
              setDefinition({
                uri: resource.toString(),
                content: `Не удалось открыть определение: ${String(e)}`,
                line: 1,
              });
            }
            return true;
          },
        }),
      );
      if (javaReady && language(file.path) === 'java') {
        await notify('textDocument/didOpen', {
          textDocument: { uri, languageId: 'java', version, text: modified.getValue() },
        });
        subscriptions.push(
          modified.onDidChangeContent(() => {
            void notify('textDocument/didChange', {
              textDocument: { uri, version: ++version },
              contentChanges: [{ text: modified.getValue() }],
            });
          }),
        );
        const request = (method: string, position: monaco.Position) =>
          window.api.lsp(method, {
            textDocument: { uri },
            position: { line: position.lineNumber - 1, character: position.column - 1 },
          });
        subscriptions.push(
          monaco.languages.registerCompletionItemProvider('java', {
            triggerCharacters: ['.'],
            provideCompletionItems: async (model, position) => {
              if (model !== modified) return { suggestions: [] };
              try {
                const result = await request('textDocument/completion', position);
                const word = model.getWordUntilPosition(position);
                return {
                  suggestions: (Array.isArray(result) ? result : result?.items || []).map(
                    (item: any) => ({
                      __lsp: item,
                      label: item.label,
                      kind:
                        [
                          18, 18, 0, 1, 2, 3, 4, 5, 7, 8, 9, 12, 13, 15, 17, 27, 19, 20, 21, 23, 16,
                          14, 6, 10, 11, 24,
                        ][item.kind || 1] ?? 18,
                      detail: item.detail,
                      documentation:
                        typeof item.documentation === 'string'
                          ? item.documentation
                          : item.documentation?.value,
                      insertText: item.textEdit?.newText ?? item.insertText ?? item.label,
                      insertTextRules:
                        item.insertTextFormat === 2
                          ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
                          : undefined,
                      range: item.textEdit?.range
                        ? toRange(item.textEdit.range)
                        : {
                            startLineNumber: position.lineNumber,
                            endLineNumber: position.lineNumber,
                            startColumn: word.startColumn,
                            endColumn: word.endColumn,
                          },
                      additionalTextEdits: item.additionalTextEdits?.map((e: any) => ({
                        range: toRange(e.range),
                        text: e.newText,
                      })),
                    }),
                  ),
                };
              } catch {
                return { suggestions: [] };
              }
            },
            resolveCompletionItem: async (item) => {
              const raw = (item as any).__lsp;
              if (!raw) return item;
              const resolved = await window.api.lsp('completionItem/resolve', raw).catch(() => raw);
              return {
                ...item,
                detail: resolved.detail || item.detail,
                documentation:
                  typeof resolved.documentation === 'string'
                    ? resolved.documentation
                    : resolved.documentation?.value || item.documentation,
                additionalTextEdits:
                  resolved.additionalTextEdits?.map((edit: any) => ({
                    range: toRange(edit.range),
                    text: edit.newText,
                  })) || item.additionalTextEdits,
              };
            },
          }),
        );
        subscriptions.push(
          monaco.languages.registerHoverProvider('java', {
            provideHover: async (model, position) => {
              if (model !== modified) return null;
              const result = await request('textDocument/hover', position).catch(() => null);
              const contents = result?.contents;
              return contents
                ? {
                    contents: (Array.isArray(contents) ? contents : [contents]).map((c: any) => ({
                      value: typeof c === 'string' ? c : c.value,
                    })),
                  }
                : null;
            },
          }),
        );
        subscriptions.push(
          monaco.languages.registerSignatureHelpProvider('java', {
            signatureHelpTriggerCharacters: ['(', ','],
            provideSignatureHelp: async (model, position) => {
              if (model !== modified) return null;
              const result = await request('textDocument/signatureHelp', position).catch(
                () => null,
              );
              return result
                ? {
                    value: {
                      signatures: result.signatures,
                      activeSignature: result.activeSignature || 0,
                      activeParameter: result.activeParameter || 0,
                    },
                    dispose() {},
                  }
                : null;
            },
          }),
        );
        subscriptions.push(
          monaco.languages.registerDefinitionProvider('java', {
            provideDefinition: async (model, position) => {
              if (model !== modified) return null;
              const result = await request('textDocument/definition', position).catch(() => null);
              return (Array.isArray(result) ? result : result ? [result] : []).map(
                (entry: any) => ({
                  uri: monaco.Uri.parse(entry.uri || entry.targetUri),
                  range: toRange(entry.range || entry.targetSelectionRange),
                }),
              );
            },
          }),
        );
      }
      const unsubscribe = window.api.onLsp((event) => {
        if (event.method === 'textDocument/publishDiagnostics' && event.params.uri === uri)
          monaco.editor.setModelMarkers(
            modified,
            'java',
            event.params.diagnostics.map((d: any) => ({
              ...toRange(d.range),
              message: d.message,
              severity:
                d.severity === 1 ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
            })),
          );
      });
      cleanup = () => {
        unsubscribe();
        if (javaReady) void notify('textDocument/didClose', { textDocument: { uri } });
        subscriptions.forEach((s) => s.dispose());
        changes.dispose();
        cursor.dispose();
        editor.setModel(null);
        editor.dispose();
        instance.current = null;
        original.dispose();
        modified.dispose();
      };
      if (disposed) cleanup();
    })();
    return () => {
      disposed = true;
      cleanup();
    };
  }, [file.path, workspaceKey, javaReady]);
  return (
    <>
      <div ref={host} className="editor" />
      {definition && (
        <div className="overlay">
          <div className="modal definition">
            <div className="panel-label">
              ОПРЕДЕЛЕНИЕ · {definition.uri}
              <button onClick={() => setDefinition(undefined)}>Закрыть</button>
            </div>
            <pre>
              {definition.content.split('\n').map((text, i) => (
                <div key={i} className={i + 1 === definition.line ? 'definition-line' : ''}>
                  <span className="muted">{String(i + 1).padStart(4)} </span>
                  {text}
                </div>
              ))}
            </pre>
          </div>
        </div>
      )}
    </>
  );
}
