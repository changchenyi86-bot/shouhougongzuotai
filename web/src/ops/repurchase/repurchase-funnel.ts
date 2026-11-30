import type {PotentialRow} from './repurchase-potential';

export type TrialValue='unknown'|'yes'|'no';
export type TrialFlags=Record<string,TrialValue>;
export type FollowupSummary=Record<string,{status?:string}>;
export function trialProducts(id:number,flags:TrialFlags){
 return {zhishu:flags[`${id}:zhishu`]==='yes',agent:flags[`${id}:agent`]==='yes'};
}
export function trialCustomers<T extends PotentialRow>(rows:T[],flags:TrialFlags):T[]{
 const found=new Map<number,T>();
 for(const row of rows){const id=row.potentialId;if(id==null)continue;const products=trialProducts(id,flags);if((products.zhishu||products.agent)&&!found.has(id))found.set(id,row);}
 return [...found.values()];
}
export function pendingCustomers(rows:PotentialRow[],followups:FollowupSummary):number{
 const ids=new Set<number>();
 for(const row of rows){
  const id=row.potentialId;if(id==null)continue;
  for(const product of ['zhishu','agent'] as const){
   if((product==='zhishu'?row.potentialZhishu:row.potentialAgent)!==true)continue;
   const status=followups[`${id}:${product}`]?.status||'待核实';
   if(status==='待核实'||status==='待跟进')ids.add(id);
  }
 }
 return ids.size;
}

export function penetrationRate(value:number|null,total:number|null):string{
 return value===null||total===null||total<=0?'—':`${Math.round(value/total*100)}%`;
}
