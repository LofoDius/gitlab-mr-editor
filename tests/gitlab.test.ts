import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { GitLab, cancelGitLabReads } from '../electron/gitlab';

test('GitLab pagination, starred ordering, token header and sanitized API errors', async () => {
  const calls: { url: string; options: any; body: string }[] = [];
  let status = 200;
  const stub = mock.method(https, 'request', ((url: string, options: any, callback: any) => {
    const call = { url, options, body: '' };
    calls.push(call);
    const request = new EventEmitter() as any;
    request.write = (chunk: string) => {
      call.body += chunk;
    };
    request.destroy = (error: Error) => {
      request.emit('error', error);
      request.emit('close');
    };
    request.end = () =>
      queueMicrotask(() => {
        const response = new EventEmitter() as any;
        response.statusCode = status;
        response.headers = url.includes('starred=true')
          ? { 'x-next-page': '4' }
          : url.includes('/merge_requests?') && url.includes('page=1')
            ? {
                link: '<https://git.example.test/api/v4/projects/1/merge_requests?page=2>; rel="next"',
              }
            : { 'x-next-page': '' };
        response.setEncoding = () => {};
        callback(response);
        let body: unknown;
        if (status !== 200) body = { message: 'failure token-secret' };
        else if (url.endsWith('/markdown')) body = { html: '<p><strong>Change</strong></p>' };
        else if (url.includes('starred=true')) body = [{ id: 2, name: 'Starred' }];
        else if (url.includes('/projects?'))
          body = [
            { id: 1, name: 'Other' },
            { id: 2, name: 'Starred' },
          ];
        else if (url.includes('/merge_requests?')) body = [{ id: 1, iid: 42 }];
        else body = { id: 1, username: 'alice' };
        response.emit('data', JSON.stringify(body));
        response.emit('end');
        request.emit('close');
      });
    return request;
  }) as any);
  try {
    const api = new GitLab({ server: 'https://git.example.test', token: 'token-secret' });
    const projects = await api.projects('a & b', 3);
    assert.deepEqual(
      projects.rows.map((p) => [p.id, !!p.starred]),
      [
        [2, true],
        [1, false],
      ],
    );
    assert.ok(calls.every((c) => c.url.includes('page=3') && c.url.includes('search=a%20%26%20b')));
    assert.ok(
      calls.every(
        (c) =>
          c.options.headers['PRIVATE-TOKEN'] === 'token-secret' && !c.url.includes('token-secret'),
      ),
    );
    assert.equal(projects.hasNext, true);
    assert.equal((await api.mrs(1, 1, 'opened')).hasNext, true);
    assert.equal((await api.mrs(1, 2, 'opened')).hasNext, false);
    assert.deepEqual(await api.markdown('**Change**', 'group/project'), {
      html: '<p><strong>Change</strong></p>',
    });
    const render = calls.at(-1)!;
    assert.equal(render.url, 'https://git.example.test/api/v4/markdown');
    assert.equal(render.options.method, 'POST');
    assert.deepEqual(JSON.parse(render.body), {
      text: '**Change**',
      gfm: true,
      project: 'group/project',
    });
    status = 403;
    await assert.rejects(api.user(), (error) => {
      assert.match(String(error), /HTTP 403/);
      assert.doesNotMatch(String(error), /token-secret/);
      return true;
    });
    status = 302;
    await assert.rejects(api.user(), /HTTP 302/);
  } finally {
    stub.mock.restore();
  }
});

test('cancelling API reads rejects without issuing a second request', async () => {
  let count = 0;
  const stub = mock.method(https, 'request', (() => {
    count++;
    const request = new EventEmitter() as any;
    request.end = () => {};
    request.destroy = (error: Error) => {
      request.emit('error', error);
      request.emit('close');
    };
    return request;
  }) as any);
  try {
    const promise = new GitLab({ server: 'https://example.test', token: 'secret' }).user();
    cancelGitLabReads();
    await assert.rejects(promise, /отменена/);
    assert.equal(count, 1);
  } finally {
    stub.mock.restore();
  }
});
