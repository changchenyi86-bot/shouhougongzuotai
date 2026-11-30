import type {Followup,Rows} from './repurchase-followup';
import type {PotentialRow} from './repurchase-potential';
export const STAGES={unknown:'待确认',promoting:'正在推进试用',intent:'已确认试用意向',tried:'已经试用'};
export const MODES={unknown:'待确认',online:'线上试用',private:'私有部署'};
export const SUITABILITY={unknown:'待判断',suitable:'适用',unsuitable:'不适用'};
export const stageOf=(r?:Followup)=>r?.trialStage||(r?.trial?'tried':'unknown');
export const trialActive=(r?:Followup)=>['promoting','intent','tried'].includes(stageOf(r));
export const visitedCustomers=<T extends PotentialRow>(customers:T[],rows:Rows)=>customers.filter(c=>c.potentialId!=null&&['zhishu','agent'].some(p=>rows[`${c.potentialId}:${p}`]?.visited===true));
export function matchesSuitability(id:number|null|undefined,rows:Rows,value:string,product:string){
 if(value==='all')return true;
 const products=product==='zhishu'||product==='agent'?[product]:['zhishu','agent'];
 const values=products.map(p=>rows[`${id}:${p}`]?.suitability||'unknown');
 return value==='unsuitable'?values.every(v=>v===value):values.some(v=>v===value);
}
export function unworked(c:PotentialRow,rows:Rows){
 return c.potentialZhishu===false&&c.potentialAgent===false&&!['zhishu','agent'].some(p=>stageOf(rows[`${c.potentialId}:${p}`])==='tried');
}

export function matchesTrial(id:number|null|undefined,rows:Rows,value:string,product:string){
 if(value==='all')return true;
 const products=product==='zhishu'||product==='agent'?[product]:['zhishu','agent'];
 const values=products.map(p=>stageOf(rows[`${id}:${p}`]));
 if(value==='yes')return values.includes('tried');
 if(value==='no')return !values.includes('tried');
 return values.every(v=>v==='unknown');
}

export function teamTotal<T extends PotentialRow & {groups:string[]}>(rows:T[]){
 return ['BI','中台'].reduce((n,team)=>n+new Set(rows.filter(r=>r.potentialId!=null&&r.groups.includes(team)).map(r=>r.potentialId)).size,0);
}
