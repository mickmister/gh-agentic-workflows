import { request } from 'node:http';

const body = JSON.stringify({ operation: process.argv[2], args: { session: process.env.SESSION ?? '' } });
const output = await new Promise<string>((resolve, reject) => {
  const req = request({ socketPath: process.env.DEVELOPMENT_SOCKET, path: '/', method: 'POST', headers: {
    authorization: `Bearer ${process.env.DEVELOPMENT_TOKEN}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, res => {
    let text = '';

    res.on('data', b => text += b); res.on('end', () => res.statusCode === 200 ? resolve(text) : reject(Error(text)));
  });

  req.on('error', reject); req.end(body);
});

console.log(output);
