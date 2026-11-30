type ExportRow = {customer:{customer:string;contact:string;method:string};product:'zhishu'|'agent';info:{owner:string;status:string;nextAction:string;nextDate:string;history:{date:string;content:string}[]}};

function cell(value:string):string {
 const safe=/^[\s\u0000-\u001f]*[=+\-@]/.test(value)?`'${value}`:value;
 return `"${safe.replace(/"/g,'""')}"`;
}

export function followupCsv(rows:ExportRow[]):string {
 const header=['跟进负责人','客户名称','推荐产品','跟进状态','客户对接人','联系方式','最近跟进日期','最近跟进情况','全部跟进记录','下一步行动','计划日期'];
 const data=rows.map(({customer,product,info})=>{
  const history=[...info.history].sort((a,b)=>b.date.localeCompare(a.date));
  return [info.owner,customer.customer,product==='zhishu'?'知数':'中台 Agent',info.status,customer.contact,customer.method,history[0]?.date||'',history[0]?.content||'',history.map(x=>`${x.date} ${x.content}`).join('\n'),info.nextAction,info.nextDate];
 });
 return '\ufeff'+[header,...data].map(row=>row.map(value=>cell(value||'')).join(',')).join('\r\n');
}
