import http from 'node:http';
const username = /username/i.test(process.argv[2] || '');
http
  .get(
    {
      host: '127.0.0.1',
      port: Number(process.env.MR_CREDENTIAL_PORT),
      path: username ? '/username' : '/password',
      headers: { Authorization: process.env.MR_CREDENTIAL_SECRET || '' },
    },
    (response) => {
      if (response.statusCode !== 200) process.exit(1);
      response.pipe(process.stdout);
    },
  )
  .on('error', () => process.exit(1));
