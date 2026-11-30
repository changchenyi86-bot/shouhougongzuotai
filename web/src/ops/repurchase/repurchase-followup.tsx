import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Download} from 'lucide-react';
import type {PotentialProduct,PotentialRow} from './repurchase-potential';
import type {ContactDetail} from './repurchase-contacts';
import {followupCsv} from './repurchase-export';

type Customer = PotentialRow & {customer:string;contact:string;method:string;contactDetails?:ContactDetail[];sales:string;support:string;platformSupport:string};
type Status = '待核实'|'待跟进'|'跟进中'|'暂缓'|'已成交'|'已终止';
type Entry = {date:string;content:string};
export type Followup = {status:Status;owner:string;nextAction:string;nextDate:string;history:Entry[];trialStage?:string;trialMode?:string;suitability?:string;visited?:boolean|null;trial?:boolean;trialNote?:string;version?:number};
export type Rows = Record<string,Followup>;
const STATUSES:Status[]=['待核实','待跟进','跟进中','暂缓','已成交','已终止'];
const FOLLOWUP_OWNERS=['易永洁','王松','余聪勇'];
export const FOLLOWUP_STORE='repurchase-followup-preview-v1';
export const FOLLOWUP_CHANGE='repurchase-followup-preview-changed';
const STORE=FOLLOWUP_STORE;
const blank=():Followup=>({status:'待核实',owner:'',nextAction:'',nextDate:'',history:[]});
const label=(product:PotentialProduct)=>product==='zhishu'?'知数':'中台 Agent';
const keyOf=(id:number,product:PotentialProduct)=>`${id}:${product}`;
const today=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`};
export function loadRows():Rows {
 try {const value=JSON.parse(localStorage.getItem(STORE)||'{}');return value&&typeof value==='object'&&!Array.isArray(value)?value:{};} catch{return {};}
}

type SaveInput={customer:string;product:PotentialProduct;data:Followup;followDate:string;followText:string};
export default function RepurchaseFollowup({customers,ready,preview,serverRows,onSave}:{customers:Customer[];ready:boolean;preview:boolean;serverRows:Rows;onSave:(input:SaveInput)=>Promise<void>}) {
 const [localRows,setRows]=useState<Rows>(()=>loadRows());
 const rows=useMemo(()=>preview?{...serverRows,...localRows}:serverRows,[preview,serverRows,localRows]);
 const [saving,setSaving]=useState(false);
 const [search,setSearch]=useState(''),[product,setProduct]=useState('all'),[status,setStatus]=useState('all'),[ownerFilter,setOwnerFilter]=useState('*'),[page,setPage]=useState(1);
 const tableWrap=useRef<HTMLDivElement>(null),pageAnchor=useRef<{button:HTMLButtonElement;top:number}|null>(null);
 const [tableMinHeight,setTableMinHeight]=useState(0);
 const [editing,setEditing]=useState<{key:string;customer:string;product:PotentialProduct;data:Followup}|null>(null);
 const [followDate,setFollowDate]=useState(''),[followText,setFollowText]=useState(''),[message,setMessage]=useState(''),[expanded,setExpanded]=useState('');
 useEffect(()=>{const onStorage=(event:StorageEvent)=>{if(event.key===STORE)setRows(loadRows());};window.addEventListener('storage',onStorage);return()=>window.removeEventListener('storage',onStorage);},[]);
 const entries=useMemo(()=>{
  if(!ready)return [];
  const unique=new Map<string,{key:string;customer:Customer;product:PotentialProduct;info:Followup}>();
  for(const customer of customers){
   if(customer.potentialId==null)continue;
   for(const item of ['zhishu','agent'] as const){
    if((item==='zhishu'?customer.potentialZhishu:customer.potentialAgent)!==true&&!rows[keyOf(customer.potentialId,item)])continue;
    const key=keyOf(customer.potentialId,item);
    if(!unique.has(key))unique.set(key,{key,customer,product:item,info:rows[key]||blank()});
   }
  }
  return [...unique.values()];
 },[customers,rows,ready]);
 const owners=useMemo(()=>[...new Set([...FOLLOWUP_OWNERS,...entries.map(x=>x.info.owner).filter(Boolean)])],[entries]);
 const ordered=useMemo(()=>{
  const d=today();const score=(f:Followup)=>f.status==='已成交'||f.status==='已终止'?4:f.status==='暂缓'?3:f.nextDate&&f.nextDate<=d?0:(!f.owner||!f.nextAction||!f.nextDate)?1:2;
  return entries.filter(x=>(product==='all'||x.product===product)&&(status==='all'||x.info.status===status)&&(ownerFilter==='*'||x.info.owner===ownerFilter)&&(!search.trim()||[x.customer.customer,x.info.owner,x.customer.contact].some(v=>v.toLowerCase().includes(search.trim().toLowerCase())))).sort((a,b)=>score(a.info)-score(b.info)||(a.info.nextDate||'9999').localeCompare(b.info.nextDate||'9999')||a.customer.customer.localeCompare(b.customer.customer,'zh-CN'));
 },[entries,product,status,ownerFilter,search]);
 useEffect(()=>{setPage(1);setTableMinHeight(0);},[search,product,status,ownerFilter]);
 const pages=Math.max(1,Math.ceil(ordered.length/8)),current=Math.min(page,pages);
 function changePage(next:number,button:HTMLButtonElement){
  pageAnchor.current={button,top:button.getBoundingClientRect().top};
  setTableMinHeight(height=>Math.max(height,tableWrap.current?.getBoundingClientRect().height||0));
  setPage(next);
 }
 useLayoutEffect(()=>{
  const anchor=pageAnchor.current;
  if(!anchor)return;
  pageAnchor.current=null;
  window.scrollBy({top:anchor.button.getBoundingClientRect().top-anchor.top,behavior:'instant'});
 },[current]);
 function edit(key:string,customer:string,product:PotentialProduct,info:Followup){setEditing({key,customer,product,data:{...info,history:[...info.history]}});setFollowDate('');setFollowText('');setMessage('');}
 async function save(){
  if(!editing)return;
  if((followDate&&!followText.trim())||(!followDate&&followText.trim())){setMessage('填写跟进记录时，请同时填写跟进日期和情况。');return;}
  if(editing.data.nextDate&&!editing.data.nextAction.trim()){setMessage('填写计划日期时，请同时填写下一步行动。');return;}
  const history=followDate?[...editing.data.history,{date:followDate,content:followText.trim()}]:editing.data.history;
  const value={...editing.data,owner:editing.data.owner.trim(),nextAction:editing.data.nextAction.trim(),history};
  setSaving(true);
  try{
   if(preview){const updated={...loadRows(),[editing.key]:value};localStorage.setItem(STORE,JSON.stringify(updated));setRows(updated);window.dispatchEvent(new Event(FOLLOWUP_CHANGE));}
   else await onSave({customer:editing.customer,product:editing.product,data:editing.data,followDate,followText:followText.trim()});
   setEditing(null);setMessage(preview?'已保存到本机预览。':'跟进信息已保存。');
  }catch(e){setMessage(e instanceof Error?e.message:'保存失败，请稍后重试。');}finally{setSaving(false);}
 }
 function update<K extends keyof Followup>(key:K,value:Followup[K]){setEditing(old=>old?{...old,data:{...old.data,[key]:value}}:null);}
 function exportFollowup(){
  const url=URL.createObjectURL(new Blob([followupCsv(ordered)],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download=`客户跟进情况-${today()}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 return <section className="panel follow-panel" aria-label="拜访客户跟进清单">
  <div className="panel-heading follow-heading"><div><h2>拜访客户跟进清单</h2><p>按客户和产品记录拜访及后续安排；包含待拜访客户</p></div><div className="follow-heading-actions"><span className="follow-count">{ready?`${new Set(entries.map(x=>x.customer.potentialId)).size} 家客户 · ${entries.length} 项跟进`:'跟进数据暂不可用'}</span><button className="follow-export" type="button" disabled={!ready||!ordered.length} onClick={exportFollowup}><Download size={16} aria-hidden="true"/><span>导出筛选结果</span></button></div></div>
  <div className="follow-filter"><label>搜索客户或负责人<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="客户、负责人或对接人"/></label><label>跟进产品<select value={product} onChange={e=>setProduct(e.target.value)}><option value="all">全部产品</option><option value="zhishu">知数</option><option value="agent">中台 Agent</option></select></label><label>跟进负责人<select value={ownerFilter} onChange={e=>setOwnerFilter(e.target.value)}><option value="*">全部负责人</option><option value="">待指定</option>{owners.map(owner=><option key={owner} value={owner}>{owner}</option>)}</select></label><label>跟进状态<select value={status} onChange={e=>setStatus(e.target.value)}><option value="all">全部状态</option>{STATUSES.map(s=><option key={s}>{s}</option>)}</select></label></div>
  {message&&!editing&&<p className="follow-message" role="status">{message}</p>}
  <div className="follow-table-wrap" ref={tableWrap} style={{minHeight:tableMinHeight||undefined}}><table className="follow-table"><thead><tr><th>客户 / 产品</th><th>跟进负责人</th><th>客户对接人 / 联系方式</th><th>拜访情况 / 跟进状态</th><th>最近跟进</th><th>下一步行动</th><th>操作</th></tr></thead><tbody>{ordered.slice((current-1)*8,current*8).map(({key,customer,product,info})=>{
   const latest=[...info.history].sort((a,b)=>b.date.localeCompare(a.date))[0];const closed=info.status==='已成交'||info.status==='已终止';const due=info.nextDate&&!closed&&info.status!=='暂缓'&&info.nextDate<=today();
   return <tr key={key}><td><strong>{customer.customer}</strong><span className="follow-sub">{label(product)}</span></td><td>{info.owner||'待指定'}</td><td>{customer.contactDetails?.length?customer.contactDetails.map((contact,i)=><div className="follow-contact" key={`${contact.team}-${i}`}><span className="follow-sub">{contact.team}</span>{contact.contact||'未填写'}<span className="follow-sub">{contact.method||'无联系方式'}</span></div>):<>{customer.contact||'未填写'}<span className="follow-sub">{customer.method||'无联系方式'}</span></>}</td><td><span className="follow-sub">{info.visited===true?'已拜访':info.visited===false?'未拜访':'拜访待确认'}</span><span className={`follow-status ${closed?'closed':info.status==='跟进中'?'active':''}`}>{info.status}</span></td><td>{latest?<><span>{latest.date}</span><span className="follow-sub follow-text">{latest.content}</span><button className="follow-link" onClick={()=>setExpanded(expanded===key?'':key)} aria-expanded={expanded===key}>{expanded===key?'收起':'查看记录'}（{info.history.length}）</button>{expanded===key&&<ul className="follow-history">{[...info.history].reverse().map((entry,i)=><li key={i}><b>{entry.date}</b> {entry.content}</li>)}</ul>}</>:'暂无记录'}</td><td>{info.nextAction||'待安排'}{info.nextDate&&<span className={`follow-sub ${due?'follow-due':''}`}>{info.nextDate}{due?' · 待处理':''}</span>}</td><td><button className="follow-link" disabled={!ready} onClick={()=>edit(key,customer.customer,product,info)}>更新跟进</button></td></tr>;
  })}</tbody></table>{!ordered.length&&<div className="rep-empty">{!ready?'客户跟进数据暂不可用，请刷新后重试。':entries.length?'没有符合条件的拜访客户，请调整筛选。':'暂无拜访跟进记录，可在客户明细中登记拜访或标记推荐产品。'}</div>}</div>
  <div className="rep-pagination"><span>显示 {ordered.length} 项 · 第 {current} / {pages} 页</span><button disabled={current<=1} onClick={e=>changePage(current-1,e.currentTarget)}>上一页</button><button disabled={current>=pages} onClick={e=>changePage(current+1,e.currentTarget)}>下一页</button></div>
  {editing&&<div className="follow-overlay"><div className="follow-dialog" role="dialog" aria-modal="true" aria-labelledby="follow-title"><div className="follow-dialog-head"><div><h3 id="follow-title">更新跟进</h3><p>{editing.customer} · {label(editing.product)}</p></div><button className="follow-close" aria-label="关闭" onClick={()=>setEditing(null)}>×</button></div>{preview&&<p className="follow-hint">此处仅供本地预览，保存到本机浏览器，不会写入正式数据库。</p>}<div className="follow-form"><label>拜访情况<select value={editing.data.visited==null?'unknown':editing.data.visited?'yes':'no'} onChange={e=>update('visited',e.target.value==='unknown'?null:e.target.value==='yes')}><option value="unknown">待确认</option><option value="yes">已拜访（含微信、电话、线上会议）</option><option value="no">未拜访</option></select></label><label>跟进状态<select value={editing.data.status} onChange={e=>update('status',e.target.value as Status)}>{STATUSES.map(s=><option key={s}>{s}</option>)}</select></label><label>跟进负责人<select value={editing.data.owner} onChange={e=>update('owner',e.target.value)}><option value="">待指定</option>{FOLLOWUP_OWNERS.map(owner=><option key={owner} value={owner}>{owner}</option>)}{editing.data.owner&&!FOLLOWUP_OWNERS.includes(editing.data.owner)&&<option value={editing.data.owner}>{editing.data.owner}（原有记录）</option>}</select></label><label>下一步行动<input value={editing.data.nextAction} onChange={e=>update('nextAction',e.target.value)} placeholder="例如：约客户沟通需求" maxLength={200}/></label><label>计划日期<input type="date" value={editing.data.nextDate} onChange={e=>update('nextDate',e.target.value)}/></label><div className="follow-divider">新增一条跟进记录（可选）</div><label>跟进日期<input type="date" value={followDate} onChange={e=>setFollowDate(e.target.value)}/></label><label className="follow-full">跟进情况<textarea value={followText} onChange={e=>setFollowText(e.target.value)} placeholder="简要记录客户反馈、需求或暂缓原因" maxLength={500} rows={3}/></label></div>{message&&<p className="follow-error" role="alert">{message}</p>}<div className="follow-dialog-actions"><button className="follow-secondary" onClick={()=>setEditing(null)}>取消</button><button className="follow-save" disabled={saving} onClick={()=>void save()}>{saving?'保存中…':'保存跟进'}</button></div></div></div>}
 </section>;
}
