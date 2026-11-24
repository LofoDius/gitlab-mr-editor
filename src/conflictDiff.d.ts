declare module 'monaco-editor/editor/common/diff/defaultLinesDiffComputer/defaultLinesDiffComputer.js' {
  interface LineRange {
    startLineNumber: number;
    endLineNumberExclusive: number;
  }
  export class DefaultLinesDiffComputer {
    computeDiff(
      original: string[],
      modified: string[],
      options: {
        ignoreTrimWhitespace: boolean;
        maxComputationTimeMs: number;
        computeMoves: boolean;
      },
    ): { changes: { original: LineRange; modified: LineRange }[]; hitTimeout: boolean };
  }
}
