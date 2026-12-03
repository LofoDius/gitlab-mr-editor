import { useEffect, useRef, useState } from 'react';
import { DefaultLinesDiffComputer } from 'monaco-editor/editor/common/diff/defaultLinesDiffComputer/defaultLinesDiffComputer.js';
import {
  discussionPositions,
  type DiscussionBlock,
  type DiscussionPosition,
} from './discussionPositions';
import type { ChangedFile, Discussion } from '../shared/types';
import { editorScrollbar, language, monaco } from './monaco';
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
  entry,
  selection,
  onAdjacentFile,
  discussions,
  onDiscussion,
  selectedBlockKey,
}: {
  file: ChangedFile;
  value: string;
  workspaceKey: string;
  javaReady: boolean;
  pending?: boolean;
  onChange: (value: string) => void;
  entry?: -1 | 1;
  selection: number;
  onAdjacentFile: (direction: -1 | 1) => void;
  discussions: Discussion[];
  onDiscussion: (block: DiscussionBlock | undefined, refresh?: boolean) => void;
  selectedBlockKey?: string;
}) {
  const host = useRef<HTMLDivElement>(null),
    callback = useRef(onChange),
    adjacentFile = useRef(onAdjacentFile);
  const selectedBlock = useRef(selectedBlockKey);
  selectedBlock.current = selectedBlockKey;
  const discussionCallback = useRef(onDiscussion);
  discussionCallback.current = onDiscussion;
  const positions = useRef<DiscussionPosition[]>([]);
  const updateDiscussionZones = useRef<() => void>(undefined);
  useEffect(() => {
    let active = true;
    void discussionPositions(file, discussions).then((next) => {
      if (!active) return;
      positions.current = next;
      updateDiscussionZones.current?.();
    });
    return () => {
      active = false;
    };
  }, [file, discussions]);
  const initialEntry = useRef(entry);
  adjacentFile.current = onAdjacentFile;
  const [definition, setDefinition] = useState<{ uri: string; content: string; line: number }>();
  const instance = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  useEffect(() => {
    instance.current?.getModifiedEditor().focus();
  }, [selection]);
  const readonly = !!pending || file.status === 'D' || file.binary || !!file.special;
  const readonlyRef = useRef(readonly);
  readonlyRef.current = readonly;
  useEffect(() => {
    instance.current?.updateOptions({ readOnly: readonly });
    if (readonly)
      host.current?.querySelector<HTMLButtonElement>('.revert-change')?.setAttribute('hidden', '');
  }, [readonly]);
  callback.current = onChange;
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
        scrollbar: editorScrollbar,
        automaticLayout: true,
        renderSideBySide: true,
        renderGutterMenu: false,
        renderMarginRevertIcon: false,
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
      const container = host.current!;
      const right = editor.getModifiedEditor();
      // Monaco's view zones reserve space inside an aria-hidden rendering layer.
      const discussionControls = document.createElement('div');
      discussionControls.className = 'diff-discussion-controls';
      container.append(discussionControls);
      const layoutDiscussionControls = () => {
        const left =
          right.getContainerDomNode().getBoundingClientRect().left -
          container.getBoundingClientRect().left +
          right.getLayoutInfo().contentLeft;
        discussionControls.style.left = `${left}px`;
      };
      const hint = document.createElement('div');
      hint.className = 'diff-boundary';
      hint.setAttribute('role', 'status');
      hint.hidden = true;
      container.append(hint);
      let boundary: -1 | 1 | undefined;
      let hintTimer: ReturnType<typeof setTimeout> | undefined;
      const clearBoundary = () => {
        clearTimeout(hintTimer);
        boundary = undefined;
        hint.hidden = true;
      };
      const revert = document.createElement('button');
      revert.className = 'revert-change';
      revert.textContent = 'Revert';
      revert.type = 'button';
      revert.hidden = true;
      container.append(revert);
      let hovered: monaco.editor.ILineChange | undefined;
      let diffReady = false;
      const sourceLines = file.after.split(/\r\n|\r|\n/);
      let discussionZones: string[] = [];
      const renderDiscussionZones = () => {
        const draftChanges =
          diffReady &&
          positions.current.some(({ side }) => side === 'new') &&
          modified.getValue(undefined, true) !== file.after
            ? new DefaultLinesDiffComputer().computeDiff(sourceLines, modified.getLinesContent(), {
                ignoreTrimWhitespace: false,
                maxComputationTimeMs: 100,
                computeMoves: false,
              })
            : undefined;
        const mapLine = (line: number, edge: 'start' | 'end') => {
          let offset = 0;
          for (const { original, modified } of draftChanges?.changes ?? []) {
            if (line < original.startLineNumber) break;
            if (line < original.endLineNumberExclusive)
              return edge === 'start'
                ? modified.startLineNumber
                : modified.endLineNumberExclusive - 1;
            offset = modified.endLineNumberExclusive - original.endLineNumberExclusive;
          }
          return line + offset;
        };
        const anchors = positions.current.flatMap((position) => {
          if (position.side === 'old') return [position];
          if (draftChanges?.hitTimeout || position.end > sourceLines.length) return [];
          const start = mapLine(position.start, 'start');
          const end = mapLine(position.end, 'end');
          return start <= end ? [{ ...position, start, end }] : [];
        });
        let selected: DiscussionBlock | undefined;
        discussionControls.replaceChildren();
        right.changeViewZones((zones) => {
          discussionZones.forEach((id) => zones.removeZone(id));
          discussionZones = [];
          if (!diffReady || !anchors.length) return;
          for (const block of editor.getLineChanges() ?? []) {
            const matching = anchors.filter(({ side, start, end }) => {
              const [first, last] =
                side === 'old'
                  ? [block.originalStartLineNumber, block.originalEndLineNumber]
                  : [block.modifiedStartLineNumber, block.modifiedEndLineNumber];
              return last > 0 && start <= last && end >= first;
            });
            if (!matching.length) continue;
            const ids = [...new Set(matching.map(({ id }) => id))];
            const selection: DiscussionBlock = {
              key: `${block.originalStartLineNumber}:${block.modifiedStartLineNumber}`,
              ids,
              line: block.modifiedEndLineNumber
                ? block.modifiedStartLineNumber
                : block.originalStartLineNumber,
              side: block.modifiedEndLineNumber ? 'new' : 'old',
            };
            if (selection.key === selectedBlock.current) selected = selection;
            const button = document.createElement('button');
            button.className = 'diff-discussion-button';
            button.type = 'button';
            button.title =
              ids.length > 1 ? `Открыть обсуждения (${ids.length})` : 'Открыть обсуждение';
            button.setAttribute('aria-label', button.title);
            button.innerHTML =
              '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16v12H9l-5 4z"/></svg>';
            button.onclick = () => discussionCallback.current(selection);
            button.hidden = true;
            discussionControls.append(button);
            discussionZones.push(
              zones.addZone({
                afterLineNumber: block.modifiedEndLineNumber || block.modifiedStartLineNumber,
                ordinal: 20_000,
                heightInPx: 23,
                domNode: document.createElement('div'),
                onDomNodeTop: (top) => {
                  button.hidden = top <= -23 || top >= discussionControls.clientHeight;
                  button.style.top = `${top + 2}px`;
                },
              }),
            );
          }
        });
        if (diffReady && selectedBlock.current) discussionCallback.current(selected, true);
      };
      updateDiscussionZones.current = renderDiscussionZones;
      const pendingNavigation: (-1 | 1)[] = [];
      const hideRevert = () => {
        hovered = undefined;
        revert.hidden = true;
      };
      const changedBlocks = () =>
        (editor.getLineChanges() ?? []).map((change) => {
          const start = Math.min(
            modified.getLineCount(),
            change.modifiedStartLineNumber + (change.modifiedEndLineNumber ? 0 : 1),
          );
          return { start, end: Math.max(start, change.modifiedEndLineNumber) };
        });
      const goToLine = (line: number) => {
        right.setPosition({ lineNumber: line, column: 1 });
        right.revealLineInCenterIfOutsideViewport(line, monaco.editor.ScrollType.Immediate);
      };
      const navigate = (direction: -1 | 1) => {
        hideRevert();
        const blocks = changedBlocks();
        if (!blocks.length || boundary === direction) {
          clearBoundary();
          adjacentFile.current(direction);
          return true;
        }
        clearBoundary();
        const position = right.getPosition()?.lineNumber ?? 1;
        const next =
          direction === 1
            ? blocks.find(({ start }) => start > position)
            : [...blocks].reverse().find(({ end }) => end < position);
        if (next) {
          goToLine(next.start);
          right.focus();
          return;
        }
        const edge = (direction === 1 ? blocks.at(-1)! : blocks[0]).start;
        right.revealLineInCenterIfOutsideViewport(edge);
        boundary = direction;
        hintTimer = setTimeout(() => {
          hint.textContent =
            direction === 1 ? 'Это последнее изменение в файле' : 'Это первое изменение в файле';
          hint.style.top = `${Math.max(0, right.getTopForLineNumber(edge, true) - right.getScrollTop() - 32)}px`;
          hint.hidden = false;
          hintTimer = setTimeout(() => {
            hint.hidden = true;
          }, 3000);
        }, 220);
      };
      const moveBetweenChanges = (event: KeyboardEvent) => {
        if (
          (event.key !== 'PageDown' && event.key !== 'PageUp') ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        const direction = event.key === 'PageDown' ? 1 : -1;
        if (diffReady) navigate(direction);
        else pendingNavigation.push(direction);
      };
      container.addEventListener('keydown', moveBetweenChanges, true);
      container.addEventListener('mouseleave', hideRevert);
      revert.onmousedown = (event) => event.preventDefault();
      revert.onclick = () => {
        if (!hovered || readonlyRef.current || !diffReady) return;
        const {
          originalStartLineNumber,
          originalEndLineNumber,
          modifiedStartLineNumber,
          modifiedEndLineNumber,
        } = hovered;
        const eol = modified.getEOL();
        const replacement = originalEndLineNumber
          ? original.getLinesContent().slice(originalStartLineNumber - 1, originalEndLineNumber)
          : [];
        const hasNextLine = modifiedEndLineNumber < modified.getLineCount();
        const end = hasNextLine
          ? new monaco.Position(modifiedEndLineNumber + 1, 1)
          : modified.getFullModelRange().getEndPosition();
        // When removing an insertion at EOF, remove its leading line break as well.
        const start =
          !replacement.length && !hasNextLine && modifiedStartLineNumber > 1
            ? new monaco.Position(
                modifiedStartLineNumber - 1,
                modified.getLineMaxColumn(modifiedStartLineNumber - 1),
              )
            : new monaco.Position(modifiedStartLineNumber, 1);
        right.pushUndoStop();
        right.executeEdits('revert-change', [
          {
            range: monaco.Range.fromPositions(start, end),
            text: replacement.join(eol) + (hasNextLine && replacement.length ? eol : ''),
          },
        ]);
        right.pushUndoStop();
        right.focus();
      };
      const diffSubscriptions = [
        right.onDidLayoutChange(layoutDiscussionControls),
        modified.onDidChangeContent(() => {
          clearBoundary();
          diffReady = false;
          hideRevert();
          callback.current(modified.getValue(undefined, true));
        }),
        right.onDidChangeCursorPosition(clearBoundary),
        right.onMouseDown(clearBoundary),
        editor.onDidUpdateDiff(() => {
          diffReady = true;
          renderDiscussionZones();
          hideRevert();
          const direction = initialEntry.current;
          if (direction) {
            initialEntry.current = undefined;
            const blocks = changedBlocks();
            const block = direction === 1 ? blocks[0] : blocks.at(-1);
            const line = block?.start ?? (direction === 1 ? 1 : modified.getLineCount());
            goToLine(line);
            if (document.activeElement === document.body) right.focus();
          }
          for (const direction of pendingNavigation.splice(0)) {
            if (navigate(direction)) break;
          }
        }),
        right.onDidScrollChange(hideRevert),
        editor.getOriginalEditor().onMouseMove(hideRevert),
        right.onMouseMove(({ target }) => {
          const line = target.position?.lineNumber;
          if (!line || !diffReady || readonlyRef.current) return hideRevert();
          const change = editor
            .getLineChanges()
            ?.find(
              (block) =>
                line >= block.modifiedStartLineNumber && line <= block.modifiedEndLineNumber,
            );
          if (!change) return hideRevert();
          const top = right.getTopForLineNumber(line) - right.getScrollTop();
          if (top < 0) return hideRevert();
          hovered = change;
          revert.style.top = `${top}px`;
          revert.hidden = false;
        }),
      ];
      editor.setModel({ original, modified });
      layoutDiscussionControls();
      right.focus();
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
        diffSubscriptions.forEach((s) => s.dispose());
        container.removeEventListener('keydown', moveBetweenChanges, true);
        container.removeEventListener('mouseleave', hideRevert);
        clearBoundary();
        updateDiscussionZones.current = undefined;
        hint.remove();
        revert.remove();
        discussionControls.remove();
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
