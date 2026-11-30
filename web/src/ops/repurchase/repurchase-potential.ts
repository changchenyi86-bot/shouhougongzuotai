export type PotentialProduct='zhishu'|'agent';
export type PotentialRow={potentialZhishu?:boolean|null;potentialAgent?:boolean|null;potentialId?:number|null};
export function potentialValue(row:PotentialRow,product:PotentialProduct){return product==='zhishu'?row.potentialZhishu:row.potentialAgent;}
export function matchesPotential(row:PotentialRow,filter:string){
 if(filter==='all')return true;
 const z=row.potentialZhishu===true, a=row.potentialAgent===true;
 if(filter==='yes')return z||a;
 if(filter==='no')return !z&&!a;
 if(filter==='zhishu')return z;
 if(filter==='agent')return a;
 if(filter==='both')return z&&a;
 return false;
}
export function potentialCounts(rows:PotentialRow[]){
 const zhishu=new Set<number>(),agent=new Set<number>();
 for(const row of rows){
  if(row.potentialId==null)continue;
  if(row.potentialZhishu===true)zhishu.add(row.potentialId);
  if(row.potentialAgent===true)agent.add(row.potentialId);
 }
 return {total:new Set([...zhishu,...agent]).size,zhishu:zhishu.size,agent:agent.size};
}
