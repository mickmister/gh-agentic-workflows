import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {publishReviewPacket} from './review-publication.ts';
import {Documents} from './documents.ts';

test('data-only publication uses published nugs and production protocol with exact member pins and stale amendment rejection',{skip:!process.env.GITHUB_ULTIMATE_ROOT},async()=>{
  const home=await mkdtemp(join(tmpdir(),'packet-publication-')),prior={...process.env};

  try {
    const root=join(home,'workspace'),remote=join(home,'storage.git');

    await mkdir(root);execFileSync('git',['init','--bare','--quiet',remote]);
    Object.assign(process.env,{HOME:home,XDG_CONFIG_HOME:join(home,'config'),XDG_CACHE_HOME:join(home,'cache'),PATH:resolve('node_modules/.bin')+':'+prior.PATH,NUGS_STORAGE_URL:remote,REVIEW_REPOSITORY:'test/storage',REVIEW_APP_URL:'https://example.test/'});
    const seed={workspace:'fixture',workspace_ref:'ws-'+'a'.repeat(32),engagement:'test'};
    const config={root,protocolRoot:prior.GITHUB_ULTIMATE_ROOT!,workspace:'fixture',seed};
    const request={kind:'review-request',schema_version:1,request_id:'packet-test',revision_id:'first',workspace:'fixture',bead_id:'task-fixture',thread:'threads/task-fixture',title:'Shared tool',purpose:'Verify exact publication',question:'Any findings?',status:'published',change_kind:'proposal'};
    const members=[{kind:'document',id:'plan',label:'Plan',resource:'threads/task-fixture/plan.md',text:'# A useful plan\n'}];
    const result=await publishReviewPacket({request,members},config);
    const docs=new Documents(root,'fixture'),record=JSON.parse(await docs.pin(result.pin));

    assert.equal(await docs.pin(record.members[0].target),members[0].text);assert(result.link.includes('version='+result.pin.version));
    const before=docs.call(['documents','list','--workspace','fixture','--all']);

    for(const resource of [result.pin.resource,'review-requests/packet-test/responses/answer.json','review-requests/other/request.json','review-requests/other/responses/answer.bead.json']) {
      await assert.rejects(publishReviewPacket({request:{...request,revision_id:'unsafe'},previous:result.pin,members:[{...members[0],resource:'threads/task-fixture/must-not-exist.md'}, {...members[0],id:'unsafe',resource,previous:result.pin}]},config),/control records/);
      assert.deepEqual(docs.call(['documents','list','--workspace','fixture','--all']),before,'Reject the entire packet before writing any member');
    }

    await assert.rejects(publishReviewPacket({request,members},config),/Review changed/);
    const amended=await publishReviewPacket({request:{...request,revision_id:'second'},members,previous:result.pin},config);

    assert.notEqual(amended.pin.version,result.pin.version);assert.equal(JSON.parse(await docs.pin(result.pin)).revision_id,'first');
    await assert.rejects(publishReviewPacket({request:{...request,workspace:'foreign'},members},config),/workspace/);
  } finally {process.env=prior;await rm(home,{recursive:true,force:true});}
});
