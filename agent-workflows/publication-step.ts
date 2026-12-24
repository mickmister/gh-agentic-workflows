import {readFile,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {publishReviewPacket} from './qrspi/helpers/review-publication.ts';

const file=process.env.REVIEW_PUBLICATION_PACKET!;
const result=await publishReviewPacket(JSON.parse(await readFile(file,'utf8')),{root:join(dirname(file),'documents'),protocolRoot:process.env.GITHUB_ULTIMATE_ROOT!,workspace:process.env.REVIEW_WORKSPACE!,seed:JSON.parse(process.env.NUGS_WORKSPACE_SEED!)});

await writeFile(process.env.REVIEW_PUBLICATION_OUTPUT!,JSON.stringify(result),{mode:0o600,flag:'wx'});
console.log(JSON.stringify({published:true,link:result.link}));
