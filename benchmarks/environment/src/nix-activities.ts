import type { Trace } from './telemetry.ts';

// Nix 2.34.9 logging.hh: file transfer=101, build=105, substitute=108.
// Event times are client-observed; daemon/network-only coverage is not implied.
export class NixActivities {
  private pending='';
  private active=new Map<string,{type:number;span:ReturnType<Trace['begin']>}>();
  counts={records:0,malformed:0,unknown:0,transfers:0,substitutions:0,builds:0,incomplete:0};
  private trace:Trace; private parent:string;
  constructor(trace:Trace,parent:string){this.trace=trace;this.parent=parent;}
  chunk(text:string){this.pending+=text;

    if(this.pending.length>1_000_000)throw new Error('Nix log line bound exceeded');

    let end:number;

    while((end=this.pending.indexOf('\n'))>=0){this.line(this.pending.slice(0,end));this.pending=this.pending.slice(end+1);}}
  private line(text:string){
    if(!text.startsWith('@nix '))return;

    let value:any;

    try{value=JSON.parse(text.slice(5));}catch{this.counts.malformed++;

      return;}

    this.counts.records++;

    if(value.action==='start'&&[101,105,108].includes(value.type)){
      const id=String(value.id);

      if(this.active.has(id)){this.counts.malformed++;

        return;}

      const category=value.type===101?'transfer':value.type===105?'build':'substitute';

      if(value.type===101)this.counts.transfers++;

      if(value.type===105)this.counts.builds++;

      if(value.type===108)this.counts.substitutions++;

      const parent=this.active.get(String(value.parent))?.span.spanId??this.parent;

      this.active.set(id,{type:value.type,span:this.trace.begin(`nix.${category}`,{'nix.activity.id':id,'nix.version':'2.34.9','timing.coverage':'client-observed'},parent)});
    }else if(value.action==='stop'){
      const entry=this.active.get(String(value.id));

      if(entry){entry.span.end();this.active.delete(String(value.id));}
    }else if(!['start','stop','result','msg'].includes(value.action))this.counts.unknown++;
  }
  finish(failed=false){if(this.pending)this.line(this.pending);

    this.pending='';this.counts.incomplete+=this.active.size;
    for(const entry of this.active.values())entry.span.end(new Error(failed?'Nix command failed':'Missing stop activity'),{'incomplete':true});this.active.clear();

    return {...this.counts};}
}
