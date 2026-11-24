import https from 'node:https';
import type { ClientRequest, IncomingHttpHeaders } from 'node:http';
import { readFile } from 'node:fs/promises';
import type { Connection, Project, MergeRequest, User, Discussion, Page } from '../shared/types.js';
const reads = new Set<ClientRequest>();
export function cancelGitLabReads() {
  for (const request of reads) request.destroy(new Error('Операция отменена.'));
}

export function serverUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('Укажите HTTPS-адрес GitLab без credentials и параметров.');
  return url.href.replace(/\/$/, '');
}
export class GitLab {
  constructor(readonly connection: Connection) {
    connection.server = serverUrl(connection.server);
  }
  async request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    return (await this.requestWithHeaders<T>(path, method, body)).data;
  }
  private async requestWithHeaders<T>(
    path: string,
    method = 'GET',
    body?: unknown,
  ): Promise<{
    data: T;
    headers: IncomingHttpHeaders;
  }> {
    const ca = this.connection.caFile ? await readFile(this.connection.caFile) : undefined;
    const data = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = https.request(
        `${this.connection.server}/api/v4${path}`,
        {
          method,
          ca,
          timeout: 30000,
          headers: {
            'PRIVATE-TOKEN': this.connection.token,
            Accept: 'application/json',
            ...(data
              ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
              : {}),
          },
        },
        (response) => {
          let result = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => {
            result += chunk;
            if (result.length > 32 * 1024 * 1024)
              req.destroy(new Error('Ответ GitLab слишком большой.'));
          });
          response.on('end', () => {
            const status = response.statusCode ?? 500;
            if (status < 200 || status >= 300)
              return reject(
                new Error(
                  `GitLab HTTP ${status}: ${result.slice(0, 600).replaceAll(this.connection.token, '[redacted]')}`,
                ),
              );
            try {
              resolve({ data: result ? JSON.parse(result) : undefined, headers: response.headers });
            } catch {
              reject(new Error('GitLab вернул некорректный JSON.'));
            }
          });
        },
      );
      if (method === 'GET') {
        reads.add(req);
        req.on('close', () => reads.delete(req));
      }
      req.on('timeout', () => req.destroy(new Error('GitLab не ответил вовремя.')));
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  }
  user() {
    return this.request<User>('/user');
  }
  private async page<T>(path: string): Promise<Page<T>> {
    const { data, headers } = await this.requestWithHeaders<T[]>(path);
    return {
      rows: data,
      hasNext:
        /^[1-9]\d*$/.test(String(headers['x-next-page'])) ||
        /;\s*rel="next"/.test(String(headers.link ?? '')),
    };
  }
  async projects(search: string, page: number) {
    const params = `simple=true&per_page=50&page=${page}&search=${encodeURIComponent(search)}&order_by=name&sort=asc`;
    const [starred, available] = await Promise.all([
      this.page<Project>(`/projects?starred=true&${params}`),
      this.page<Project>(`/projects?${params}`),
    ]);
    const map = new Map<number, Project>();
    for (const p of starred.rows) map.set(p.id, { ...p, starred: true });
    for (const p of available.rows) if (!map.has(p.id)) map.set(p.id, p);
    return { rows: [...map.values()], hasNext: starred.hasNext || available.hasNext };
  }
  project(id: number) {
    return this.request<Project>(`/projects/${id}`);
  }
  mrs(id: number, page: number, state: string) {
    return this.page<MergeRequest>(
      `/projects/${id}/merge_requests?state=${encodeURIComponent(state)}&per_page=50&page=${page}&order_by=updated_at&sort=desc`,
    );
  }
  mr(id: number, iid: number) {
    return this.request<MergeRequest>(`/projects/${id}/merge_requests/${iid}`);
  }
  async review(id: number, iid: number): Promise<MergeRequest> {
    const mr = await this.mr(id, iid);
    if (mr.state !== 'opened') return mr;
    const approvals = await this.request<{ approved_by: { user: User }[] }>(
      `/projects/${id}/merge_requests/${iid}/approvals`,
    ).catch(() => undefined);
    return { ...mr, approvedBy: approvals?.approved_by?.map(({ user }) => user.id) };
  }
  markdown(text: string, project: string) {
    return this.request<{ html: string }>('/markdown', 'POST', { text, gfm: true, project });
  }
  discussions(id: number, iid: number, page = 1): Promise<Discussion[]> {
    return this.request<Discussion[]>(
      `/projects/${id}/merge_requests/${iid}/discussions?per_page=100&page=${page}`,
    ).then(async (rows) =>
      rows.length === 100 ? [...rows, ...(await this.discussions(id, iid, page + 1))] : rows,
    );
  }
}
