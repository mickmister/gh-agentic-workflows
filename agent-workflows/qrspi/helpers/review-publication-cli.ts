import {readFile} from 'node:fs/promises';
import {publishReviewPacket} from './review-publication.ts';

const [configFile]=process.argv.slice(2);

if(!configFile)throw Error('Usage: review-publication-cli.ts TRUSTED_CONFIG_JSON < PACKET_JSON');

process.stdin.setEncoding('utf8');let input='';

for await(const chunk of process.stdin){input+=chunk;

  if(Buffer.byteLength(input)>128000)throw Error('Publication request too large');}

console.log(JSON.stringify(await publishReviewPacket(JSON.parse(input),JSON.parse(await readFile(configFile,'utf8')))));
