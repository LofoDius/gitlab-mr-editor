import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
export class Store<T extends object> {
  private data: T;
  constructor(
    private filename: string,
    defaults: T,
  ) {
    try {
      this.data = { ...defaults, ...JSON.parse(readFileSync(filename, 'utf8')) };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      this.data = defaults;
    }
  }
  get<K extends keyof T>(key: K): T[K] {
    return this.data[key];
  }
  set<K extends keyof T>(key: K, value: T[K]) {
    const next = { ...this.data, [key]: value };
    mkdirSync(path.dirname(this.filename), { recursive: true });
    writeFileSync(this.filename + '.tmp', JSON.stringify(next), { mode: 0o600 });
    renameSync(this.filename + '.tmp', this.filename);
    this.data = next;
  }
}
