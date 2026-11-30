import {opsFetch} from './fetch';
import {useEffect,useMemo,useState} from 'react';
import {Building2,ContactRound,Phone,UserRoundCheck,RefreshCw,Star} from 'lucide-react';


import {potentialValue,matchesPotential,potentialCounts,type PotentialProduct} from './repurchase-potential';
import {customerCount} from './repurchase-customer-counts';
import {projectContacts,type ContactDetail} from './repurchase-contacts';
import RepurchaseFollowup,{FOLLOWUP_CHANGE,FOLLOWUP_STORE,loadRows,type Rows,type Followup} from './repurchase-followup';
import RepurchaseTrials from './repurchase-trials';
import ProductEditor from './repurchase-product-editor';
import {STAGES,stageOf,visitedCustomers,matchesTrial,unworked,teamTotal} from './repurchase-lifecycle';
import CustomerEditor from './repurchase-customer-editor';
import {pendingCustomers,trialCustomers,penetrationRate,type TrialFlags} from './repurchase-funnel';

type Customer={customer:string;product:string;support:string;sales:string;contact:string;method:string;contactDetails?:ContactDetail[];note:string;groups:string[];platformSupport:string;groupProducts:string[];productSource:string;potentialZhishu?:boolean|null;potentialAgent?:boolean|null;potentialId?:number|null};
type Snapshot={syncedAt:string;source:string;productSourceTime:string;contactSourceTime?:string;scopeReadAt?:string;deferredCount?:number;customers:Customer[]};
type PotentialFlag={customer:string;customerId:number|null;zhishu:boolean|null;agent:boolean|null};
type PotentialResult={flags:PotentialFlag[];queriedAt:string;message?:string};
const TRIAL_PREVIEW_KEY='repurchase-trial-preview-v1';
function readTrialPreview():TrialFlags{
 try{const value=JSON.parse(localStorage.getItem(TRIAL_PREVIEW_KEY)||'{}');if(!value||typeof value!=='object'||Array.isArray(value))return {};return Object.fromEntries(Object.entries(value).filter(([,status])=>status==='yes'||status==='no')) as TrialFlags;}catch{return {};}
}

function mergePotential(snapshot:Snapshot,result:PotentialResult):Snapshot{
 if(!Array.isArray(result.flags)||!result.queriedAt)throw new Error('推荐产品标记数据异常。');
 const flags=new Map(result.flags.map(x=>[x.customer,x]));
 if(flags.size!==snapshot.customers.length||snapshot.customers.some(x=>!flags.has(x.customer))||result.flags.some(x=>(x.zhishu!==null&&typeof x.zhishu!=='boolean')||(x.agent!==null&&typeof x.agent!=='boolean')||(x.customerId!==null&&typeof x.customerId!=='number')))throw new Error('推荐产品标记与客户清单不一致。');
 return {...snapshot,customers:snapshot.customers.map(x=>({...x,potentialZhishu:flags.get(x.customer)!.zhishu,potentialAgent:flags.get(x.customer)!.agent,potentialId:flags.get(x.customer)!.customerId}))};
}
const isImageRef=(value:string)=>/^https?:\/\//i.test(value.trim());
const filled=(value:string)=>!!value.trim()&&!isImageRef(value)&&!['未知','无','暂无','待补充','待确认','-','--'].includes(value.trim());
const display=(value:string)=>isImageRef(value)?'图片，请查看原表':filled(value)?value:'未填写';
const displayContacts=(x:Customer,key:'contact'|'method')=>x.contactDetails?.length?<div className="rep-contact-list">{x.contactDetails.map((v,i)=><div className="rep-contact-entry" key={`${v.team}-${i}`}><span>{v.team}：</span>{display(v[key])}</div>)}</div>:display(x[key]);
const hasPhone=(value:string)=>/(?:^|\D)(?:1[3-9]\d{9}|0\d{9,11})(?!\d)/.test(value.replace(/[\s\-（）()]/g,''));
const ratio=(n:number|null,d:number|null)=>n!==null&&d?`${(n/d*100).toFixed(1)}%`:'—';
const supportParts=(value:string)=>value.split(/\s*\/\s*|、/).map(x=>x.trim()).filter(filled);
const choices=(data:Customer[],key:'support'|'sales')=>Array.from(new Set(data.flatMap(x=>key==='support'?supportParts(x.support):[x.sales]).filter(filled))).sort((a,b)=>a.localeCompare(b,'zh-CN'));

export default function Repurchase(){
 const [data,setData]=useState<Snapshot|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(true),[canRefresh,setCanRefresh]=useState(false),[canMark,setCanMark]=useState(false),[isPreview,setIsPreview]=useState(false),[databaseSync,setDatabaseSync]=useState(false),[marking,setMarking]=useState('');
 const [contactAnchor,setContactAnchor]=useState<{top:number;left:number}|undefined>(),[contactsOnly,setContactsOnly]=useState(true);
 const [editingProduct,setEditingProduct]=useState<{customer:string;id:number;product:PotentialProduct}|null>(null);
 const [trialFilter,setTrialFilter]=useState('all'),[trialProduct,setTrialProduct]=useState('all'),[untouched,setUntouched]=useState(false);
 const [canEditCustomer,setCanEditCustomer]=useState(false),[editingCustomer,setEditingCustomer]=useState('');
 async function refreshCustomerData(){
  const response=await opsFetch('/api/ops/repurchase',{cache:'no-store'});
  if(!response.ok)throw new Error('客户资料读取失败。');
  const result=await response.json() as Snapshot;
  if(!Array.isArray(result.customers)||!result.syncedAt)throw new Error('客户资料格式异常。');
  if(canMark){const flags=await opsFetch('/api/ops/repurchase/potential',{cache:'no-store'});if(!flags.ok)throw new Error('客户标记读取失败。');setData(mergePotential(result,await flags.json() as PotentialResult));}
  else setData(result);
 }
 const [group,setGroup]=useState('all');
 const [potentialReady,setPotentialReady]=useState(false);
 const [localTrials,setTrials]=useState<TrialFlags>(()=>readTrialPreview());
 const [serverRows,setServerRows]=useState<Rows>({}),[progressReady,setProgressReady]=useState(false);
 const trials=useMemo<TrialFlags>(()=>{const remote=Object.fromEntries(Object.entries(serverRows).filter(([,r])=>r.trial===true).map(([k])=>[k,'yes'])) as TrialFlags;return isPreview?{...remote,...localTrials}:remote;},[isPreview,localTrials,serverRows]);
 async function refreshProgress(){
  const response=await opsFetch('/api/ops/repurchase/progress',{cache:'no-store'});
  const body=await response.json().catch(()=>({})) as {records?:Rows;message?:string};
  if(!response.ok||!body.records||typeof body.records!=='object'||Array.isArray(body.records)||Object.values(body.records).some(r=>!r||!Number.isInteger(r.version)||typeof r.trial!=='boolean'||!Array.isArray(r.history))) {setProgressReady(false);throw new Error(body.message||'客户跟进数据暂不可用，请刷新页面重试。');}
  setServerRows(body.records);setProgressReady(true);
 }
 async function submitProgress(customer:string,product:PotentialProduct,payload:Record<string,unknown>,expectedVersion?:number){
  if(!data)throw new Error('客户清单不可用，请刷新页面。');
  const customerId=data.customers.find(x=>x.customer===customer)?.potentialId;
  if(customerId==null||!progressReady)throw new Error('客户跟进数据暂不可用，请刷新页面。');
  const version=expectedVersion??serverRows[`${customerId}:${product}`]?.version??0;
  const response=await opsFetch('/api/ops/repurchase/progress',{method:'POST',headers:{'Content-Type':'application/json','X-Dashboard-Refresh':'1'},body:JSON.stringify({customer,product,expectedVersion:version,...payload})});
  const body=await response.json().catch(()=>({})) as {message?:string};
  if(!response.ok){if(response.status===409){await refreshProgress().catch(()=>{});throw new Error('该客户的跟进信息已被更新，请关闭窗口并重新打开后再修改。');}throw new Error(body.message||'保存失败，请刷新后重试。');}
  try{await refreshProgress();}catch{throw new Error('已保存，但最新数据读取失败，请刷新页面确认。');}
 }
 async function saveFollowup(input:{customer:string;product:PotentialProduct;data:Followup;followDate:string;followText:string}){
  await submitProgress(input.customer,input.product,{action:'followup',status:input.data.status,owner:input.data.owner,nextAction:input.data.nextAction,nextDate:input.data.nextDate,followDate:input.followDate,followText:input.followText,visited:input.data.visited??null},input.data.version||0);
 }

 const [followups,setFollowups]=useState(()=>loadRows());
 useEffect(()=>{const changed=()=>setFollowups(loadRows());const storage=(event:StorageEvent)=>{if(event.key===FOLLOWUP_STORE)changed();};window.addEventListener(FOLLOWUP_CHANGE,changed);window.addEventListener('storage',storage);return()=>{window.removeEventListener(FOLLOWUP_CHANGE,changed);window.removeEventListener('storage',storage);};},[]);
 useEffect(()=>{const sync=(event:StorageEvent)=>{if(event.key===TRIAL_PREVIEW_KEY)setTrials(readTrialPreview());};window.addEventListener('storage',sync);return()=>window.removeEventListener('storage',sync);},[]);
 const [detailQuery,setDetailQuery]=useState('');
 const [query,setQuery]=useState(''),[support,setSupport]=useState('all'),[sales,setSales]=useState('all'),[coverage,setCoverage]=useState('all'),[potential,setPotential]=useState('all'),[page,setPage]=useState(1);
 async function load(refresh=false,markEnabled=canMark){
  setBusy(true);setError('');
  try{
   const response=await opsFetch('/api/ops/repurchase',refresh?{method:'POST',headers:{'X-Dashboard-Refresh':'1'}}:{cache:'no-store'});
   if(!response.ok){const detail=await response.json().catch(()=>({})) as {message?:string};throw new Error(detail.message||(response.status===404?'复购数据尚未启用。':'客户数据暂时不可用，请稍后重试。'));}
   const result=await response.json() as Snapshot;
   if(!Array.isArray(result.customers)||!result.syncedAt)throw new Error('客户数据格式异常，请检查来源。');
   if(markEnabled){
    try{const fetchFlags=async(snapshot:Snapshot)=>{const flags=await opsFetch('/api/ops/repurchase/potential',{cache:'no-store'});if(!flags.ok)throw new Error();return mergePotential(snapshot,await flags.json() as PotentialResult);};let merged:Snapshot;try{merged=await fetchFlags(result);}catch{const retry=await opsFetch('/api/ops/repurchase',{cache:'no-store'});if(!retry.ok)throw new Error();merged=await fetchFlags(await retry.json() as Snapshot);}setData(merged);setPotentialReady(true);}
    catch{setData(result);setPotentialReady(false);setPotential('all');setError('客户清单已读取，但推荐产品标记暂不可用。');}
   }else{setData(result);setPotentialReady(false);}
  }catch(e){setError(e instanceof Error?e.message:'读取失败，请重试。');}finally{setBusy(false);}
 }
 async function mark(customer:Customer,team:PotentialProduct){
  const current=potentialValue(customer,team);
  if(typeof current!=='boolean')return;
  setMarking(`${customer.customer}:${team}`);setError('');
  try{
   const response=await opsFetch('/api/ops/repurchase/potential',{method:'POST',headers:{'Content-Type':'application/json','X-Dashboard-Refresh':'1'},body:JSON.stringify({customer:customer.customer,team,potential:!current,expected:current})});
   const result=await response.json() as PotentialResult;
   if(!response.ok||!Array.isArray(result.flags))throw new Error(result.message||'标记未完成，请刷新后重试。');
   if(!data)throw new Error('客户清单不可用，请刷新后检查。');
   setData(mergePotential(data,result));
  }catch(e){setError(e instanceof Error?e.message:'标记未完成，请刷新后重试。');}finally{setMarking('');}
 }
 async function refreshPotential(){
  if(!data)return;setBusy(true);setError('');
  try{const response=await opsFetch('/api/ops/repurchase/potential',{cache:'no-store'});if(!response.ok)throw new Error();setData(mergePotential(data,await response.json() as PotentialResult));setPotentialReady(true);}
  catch{setPotentialReady(false);setPotential('all');setError('推荐产品标记暂不可用，请稍后重试。');}finally{setBusy(false);}
 }
 useEffect(()=>{let timer:ReturnType<typeof setInterval>|undefined;let active=true;opsFetch('/api/ops/repurchase/status',{cache:'no-store'}).then(r=>r.ok?r.json() as Promise<{canRefresh?:boolean;canMark?:boolean;canReadPotential?:boolean;canProgress?:boolean;canEditCustomer?:boolean;preview?:boolean;databaseSync?:boolean}>:{canRefresh:false,canMark:false}).catch(()=>({canRefresh:false,canMark:false})).then((v:{canRefresh?:boolean;canMark?:boolean;canReadPotential?:boolean;canProgress?:boolean;canEditCustomer?:boolean;preview?:boolean;databaseSync?:boolean})=>{if(!active)return;setCanRefresh(v.canRefresh===true);setCanMark(v.canMark===true);setCanEditCustomer(v.canEditCustomer===true);setIsPreview(v.preview===true);setDatabaseSync(v.databaseSync===true);const refresh=()=>{void load(false,v.canMark===true||v.canReadPotential===true);if(v.canProgress===true)void refreshProgress().catch(e=>setError(e.message));};refresh();if(v.databaseSync===true)timer=setInterval(refresh,60000);});return()=>{active=false;if(timer)clearInterval(timer);};},[]);
 const all=useMemo(()=> (data?.customers||[]).map(x=>({...projectContacts(x,group), support:group==='platform'?x.platformSupport:group==='bi'?x.support:[x.support&&`BI：${x.support}`,x.platformSupport&&`中台：${x.platformSupport}`].filter(Boolean).join(' / ')})),[data,group]);
 const filtered=useMemo(()=>all.filter(x=>{
  const search=query.trim().toLowerCase();
  return (group==='all'||x.groups.includes(group==='bi'?'BI':group==='platform'?'中台':'归类待核')) && (!search||[x.customer,x.support,x.sales,x.contact].some(v=>v.toLowerCase().includes(search))) && (support==='all'||(support==='missing'?!filled(x.support):supportParts(x.support).includes(support))) && (sales==='all'||(sales==='missing'?!filled(x.sales):x.sales===sales)) && (coverage==='all'||(coverage==='has-contact'?filled(x.contact):coverage==='no-contact'?!filled(x.contact):coverage==='no-phone'?!hasPhone(x.method):coverage==='phone'?hasPhone(x.method):filled(x.method))) && matchesPotential(x,potential) && matchesTrial(x.potentialId,serverRows,trialFilter,trialProduct) && (!untouched||unworked(x,serverRows));
 }),[all,group,query,support,sales,coverage,potential,trialFilter,trialProduct,untouched,serverRows]);
 const detailRows=useMemo(()=>{const search=detailQuery.trim().toLowerCase();return search?filtered.filter(row=>row.customer.toLowerCase().includes(search)):filtered;},[filtered,detailQuery]);
 useEffect(()=>setPage(1),[group,query,support,sales,coverage,potential,detailQuery,trialFilter,trialProduct,untouched]);
 const identityReady=potentialReady&&customerCount(all)!==null;
 const count=(rows:Customer[])=>identityReady?customerCount(rows):null;
 const show=(value:number|null)=>value===null?'—':value;
 const rowCount=detailRows.length, n=count(filtered), detailN=count(detailRows), contacts=count(filtered.filter(x=>filled(x.contact))), phones=count(filtered.filter(x=>hasPhone(x.method))), methods=count(filtered.filter(x=>filled(x.method)));
 const pool=data?.customers||[], poolTotal=identityReady?teamTotal(pool):null, poolMethods=count(pool.filter(x=>filled(x.method)));
 const poolGroups={bi:show(count(all.filter(x=>x.groups.includes('BI')))),platform:show(count(all.filter(x=>x.groups.includes('中台'))))};
 const byName=new Map((data?.customers||[]).map(x=>[x.customer,x]));
 const metricGroups=(predicate:(x:Customer)=>boolean)=>({bi:show(count(filtered.filter(x=>predicate(projectContacts(byName.get(x.customer)||x,'bi'))))),platform:show(count(filtered.filter(x=>predicate(projectContacts(byName.get(x.customer)||x,'platform')))))});
 const coverageDescription=(value:number|null)=>n===null||value===null?'客户去重数据暂不可用':`覆盖率 ${ratio(value,n)} · 未识别 ${n-value} 家`;
 const allPotential=potentialCounts(pool);
 const trialReady=identityReady&&(isPreview||progressReady);
 const visitRows=visitedCustomers(pool,serverRows);
 const visitTotal=trialReady?teamTotal(visitRows):null;
 const unknownVisits=trialReady?teamTotal(pool.filter(c=>['zhishu','agent'].every(p=>serverRows[`${c.potentialId}:${p}`]?.visited==null))):null;
 const trialRows=trialCustomers(pool,trials);
 const trialTotal=trialReady?teamTotal(trialRows):null;
 const groupsFor=(rows:Customer[])=>({bi:show(count(rows.filter(x=>x.groups.includes('BI')))),platform:show(count(rows.filter(x=>x.groups.includes('中台'))))});
 const metricCards=[
  {title:'客户总数',value:show(poolTotal),icon:<Building2 size={18}/>,description:'BI + 中台 · 跨产品线不去重',groups:poolGroups},
  {title:'拜访数',value:show(visitTotal),icon:<ContactRound size={18}/>,description:trialReady?`已确认有效沟通 · ${unknownVisits} 项拜访待确认`:'拜访数据暂不可用',groups:trialReady?groupsFor(visitRows):{bi:'—',platform:'—'}},
  {title:'试用数',value:show(trialTotal),icon:<UserRoundCheck size={18}/>,description:'已实际使用至少一款产品',groups:trialReady?groupsFor(trialRows):{bi:'—',platform:'—'}},
 ];
 const funnelStages=[{label:'客户总数',value:poolTotal,detail:'BI＋中台，不跨产品线去重'}, {label:'拜访数',value:visitTotal,detail:'含微信、电话、线上会议和上门'}, {label:'试用数',value:trialTotal,detail:'至少一款产品已经试用'}];
 const pageCount=Math.max(1,Math.ceil(rowCount/15));
 const potentialCount=potentialCounts(detailRows);
 useEffect(()=>setPage(p=>Math.min(p,pageCount)),[pageCount]);
 return <main className="workspace repurchase-page">
  <div className="page-heading"><div><div className="breadcrumb">运营中心 / 客户复购跟进</div><h1>客户复购跟进</h1><p className="rep-subtitle">跟踪客户拜访、试用意向与试用进展</p></div><div className="rep-actions">{canRefresh&&<button className="rep-button" disabled={busy||!!marking} onClick={()=>void load(true)}><RefreshCw size={16}/>{busy?'更新中…':'更新数据'}</button>}{canMark&&<button className="rep-potential" disabled={busy||!!marking} onClick={()=>void refreshPotential()}><RefreshCw size={14}/> 刷新标记</button>}</div></div>
  {isPreview&&<div className="rep-source">本地预览：推荐标记仅用于测试；跟进记录、试用标记和试用进展保存在本机浏览器，均不会写入正式数据库。</div>}
  {error&&<div className="rep-error" role="alert">{error}</div>}
  {!data?<div className="empty-panel" role="status">{busy?'正在读取客户清单…':'暂无可展示的客户清单。'}</div>:<>
  <div className="rep-source">{data.scopeReadAt?<>客户名单及产品线依据 2026 年客户清单，读取时间：{data.scopeReadAt.replace('T',' ').slice(0,19)}（北京时间）；{data.deferredCount} 家待匹配暂未纳入。清单尚未自动更新。{canEditCustomer?"销售及联系人实时读取数据库；其余客户资料每 10 分钟更新，最近更新：":"联系人等数据库信息每 10 分钟更新，最近更新："}{data.syncedAt.replace('T',' ').slice(0,19)}（北京时间）{Date.now()-Date.parse(data.syncedAt)>15*60*1000&&' · 更新延迟，请联系维护人员核查'}</>:databaseSync?<>客户名单、联系人和产品信息来自数据库 · 最近更新：{data.syncedAt.replace('T',' ').slice(0,19)}（北京时间） · 每 10 分钟自动更新{Date.now()-Date.parse(data.syncedAt)>15*60*1000&&' · 更新延迟，请联系维护人员核查'}</>:<>客户名单表格读取：{data.syncedAt.replace('T',' ').slice(0,19)}（北京时间）{data.contactSourceTime&&` · 联系人及联系方式仅来自数据库，查询时间：${data.contactSourceTime.replace('T',' ').slice(0,19)}（北京时间）`} · 中台归类依据 {data.productSourceTime||'未配置'} 的已购产品快照；联系人和归属均需核实。{!canRefresh&&' 当前部署未配置表格在线更新。'}</>}</div>
  <div className="rep-group-switch" aria-label="产品线视角">{[['all','全部'],['bi','BI'],['platform','中台'],['unknown','归类待核']].map(([value,label])=><button key={value} className={group===value?'selected':''} aria-pressed={group===value} onClick={()=>{setGroup(value);setSupport('all');}}>{label} <span>{show(count(value==='all'?all:all.filter(x=>x.groups.includes(value==='bi'?'BI':value==='platform'?'中台':'归类待核'))))}</span></button>)}</div><p className="rep-scope">{data.scopeReadAt?'按清单客户及产品线排除明确流失记录；同一客户可同时属于 BI 和中台。待核状态暂保留，历史流失记录不代表当前维保状态。':databaseSync?'BI 和中台按数据库中的已购产品及对应技术支持归属识别；缺少归属依据的客户标为归类待核。同一客户可同时属于 BI 和中台；推荐产品不计入产品线归类。':'BI 以当前工作表为准；中台按已购 NDH、离线开发、实时开发、数据治理或 EasyAgent 识别，OPPO 另依据 BD 维保记录归中台，具体产品待核。“数开平台”单独待核；同一客户可同时属于 BI 和中台；客户数按数据库客户去重，明细保留原清单名称。推荐产品不计入。'}</p>
  <section className="rep-filters" aria-label="客户筛选">
   <label>搜索客户或人员<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="客户、负责人或对接人"/></label>
   <label>技术支持<select value={support} onChange={e=>setSupport(e.target.value)}><option value="all">全部负责人</option><option value="missing">未填写</option>{choices(all,'support').map(x=><option key={x}>{x}</option>)}</select></label>
   <label>销售<select value={sales} onChange={e=>setSales(e.target.value)}><option value="all">全部销售</option><option value="missing">未填写</option>{choices(all,'sales').map(x=><option key={x}>{x}</option>)}</select></label>
   <label>信息完整度<select value={coverage} onChange={e=>setCoverage(e.target.value)}><option value="all">全部客户</option><option value="has-contact">已有对接人</option><option value="no-contact">缺少对接人</option><option value="no-phone">缺少电话</option><option value="phone">有电话</option><option value="method">有联系方式</option></select></label>

   <button className="rep-reset" onClick={()=>{setGroup('all');setQuery('');setSupport('all');setSales('all');setCoverage('all');setPotential('all');setDetailQuery('');setTrialFilter('all');setTrialProduct('all');setUntouched(false);}}>重置筛选</button>
  </section>
  <p className="rep-scope">联系人中有 BI 标识的归为 BI，未标注的按确认口径归为中台。知数和中台 Agent 的推荐及试用情况分别维护。</p>
  <p className="metrics-scope">顶部指标与漏斗均按 BI 数量＋中台数量统计，同一客户属于两条产品线时分别计入；不受下方筛选影响。</p>
  <div className="metrics-grid rep-metrics-grid" aria-live="polite">{metricCards.map((card,i)=><section className={`metric ${i===0?'emphasis':''}`} key={card.title}><div className="metric-label">{card.title} · 总计<span className="metric-icon">{card.icon}</span></div><div className="metric-number">{card.value}<span>项</span></div><div className="metric-detail">{card.description}</div><div className="metric-team-breakdown"><div><span>{'BI'}</span><strong>{card.groups.bi} 家</strong></div><div><span>{'中台'}</span><strong>{card.groups.platform} 家</strong></div></div></section>)}</div>
  <section className="panel rep-funnel-panel" aria-label="客户跟进漏斗"><div className="panel-heading"><div><h2>客户跟进漏斗</h2><p>BI＋中台分别统计后相加，不跨产品线去重</p></div></div><div className="rep-funnel">{funnelStages.map(stage=><div className="rep-funnel-row" key={stage.label}><div className="rep-funnel-label"><strong>{stage.label}</strong><span>{stage.detail}</span></div><div className="rep-funnel-track"><div className="rep-funnel-bar" style={{width:`${poolTotal&&stage.value!==null?stage.value/poolTotal*100:0}%`}}/></div><div className="rep-funnel-number"><strong>{show(stage.value)} <small>项</small></strong><span>占比 {penetrationRate(stage.value,poolTotal)}</span></div></div>)}</div><p className="rep-footnote">拜访按已确认的有效沟通统计，旧记录待确认；试用仅计实际使用，意向不计入。三项均为 BI＋中台的客户项合计；占比以客户总数为分母，不代表逐层转化率。</p></section>
  <RepurchaseTrials customers={pool} ready={trialReady} serverRows={serverRows} onEdit={(c,product)=>c.potentialId!=null&&setEditingProduct({customer:c.customer,id:c.potentialId,product})}/>
  <RepurchaseFollowup customers={pool.map(x=>projectContacts(x,'all'))} ready={trialReady} preview={isPreview} serverRows={serverRows} onSave={saveFollowup}/>
  <section className="panel rep-table-panel"><div className="panel-heading"><div><h2>客户明细</h2><p>显示 {rowCount} 条记录{detailN===null?'':`，涉及 ${detailN} 家客户`}；{potentialReady?`已推荐客户 ${potentialCount.total} 家（知数 ${potentialCount.zhishu} · 中台 Agent ${potentialCount.agent}）`:'推荐产品标记暂不可用'}；点击对接人编辑资料；点击试用产品可选择进度与方式，保存后同步试用客户清单。</p></div></div><div className="follow-filter"><label>搜索客户名称<input value={detailQuery} onChange={e=>setDetailQuery(e.target.value)} placeholder="输入客户名称"/></label><label>推荐产品<select disabled={!potentialReady} value={potential} onChange={e=>setPotential(e.target.value)}><option value="all">全部</option><option value="no">未推荐</option><option value="yes">已推荐</option><option value="zhishu">知数</option><option value="agent">中台 Agent</option><option value="both">两者都推荐</option></select></label><label>试用产品<select value={trialProduct} onChange={e=>setTrialProduct(e.target.value)}><option value="all">全部产品</option><option value="zhishu">知数</option><option value="agent">中台 Agent</option></select></label><label>是否试用<select disabled={!progressReady} value={trialFilter} onChange={e=>setTrialFilter(e.target.value)}><option value="all">全部</option><option value="yes">已经试用</option><option value="no">未试用（含待确认）</option><option value="unknown">待确认</option></select></label><button className={`rep-potential ${untouched?'selected':''}`} aria-pressed={untouched} disabled={!trialReady} onClick={()=>{setUntouched(!untouched);setPotential('all');}}>未推荐且未试用</button></div><p className="rep-scope">试用筛选按所选产品判断；全部产品下任一款已实际使用即计已经试用。未试用及快捷客户池均包含待确认记录，不代表已核实从未试用。</p><div className="rep-table-wrap"><table><thead><tr><th>客户名称</th><th>产品线</th><th>技术支持</th><th>销售</th><th>客户对接人</th><th>联系方式</th><th>推荐产品</th><th>是否试用</th></tr></thead><tbody>{detailRows.slice((page-1)*15,page*15).map(x=><tr key={x.customer}><td><strong>{x.customer}</strong></td><td>{x.groups.join(' / ')}</td><td>{x.support||'未填写'}</td><td><button className="rep-contact-edit" disabled={!canEditCustomer||x.potentialId==null} onClick={()=>{setContactAnchor(undefined);setContactsOnly(false);setEditingCustomer(x.customer);}}>{x.sales||'未填写'}</button></td><td><button type="button" className="rep-contact-edit" disabled={!canEditCustomer||x.potentialId==null} onClick={e=>{const r=e.currentTarget.getBoundingClientRect();setContactAnchor({top:r.top,left:r.left});setContactsOnly(true);setEditingCustomer(x.customer);}} aria-label={`编辑${x.customer}对接人与联系方式`}>{filled(x.contact)?displayContacts(x,'contact'):'＋添加对接人'}<span aria-hidden="true"> ✎</span></button></td><td><button type="button" className="rep-contact-edit" disabled={!canEditCustomer||x.potentialId==null} onClick={e=>{const r=e.currentTarget.getBoundingClientRect();setContactAnchor({top:r.top,left:r.left});setContactsOnly(true);setEditingCustomer(x.customer);}} aria-label={`编辑${x.customer}联系方式`}>{displayContacts(x,'method')}</button></td><td><div className="rep-potential-buttons">{(['zhishu','agent'] as const).map(team=>{const value=potentialValue(x,team),label=team==='zhishu'?'知数':'中台 Agent';return <button key={team} className={`rep-potential ${value?'selected':''}`} type="button" aria-label={`${x.customer} ${label} ${value?'已标记，点击取消':'标记推荐'}`} aria-pressed={value===true} disabled={!canMark||!potentialReady||value==null||busy||!!marking} title={value?'点击取消推荐':'点击标记推荐'} onClick={()=>void mark(x,team)}>{label}{marking===`${x.customer}:${team}`?' · 保存中':value?' ✓':''}</button>})}</div></td><td><div className="rep-trial-controls">{(['zhishu','agent'] as const).map(product=>{const label=product==='zhishu'?'知数':'中台 Agent',stage=stageOf(serverRows[`${x.potentialId}:${product}`]),stageLabel=STAGES[stage as keyof typeof STAGES]||STAGES.unknown;return <div className="rep-trial-item" key={product}><button className={`rep-potential ${stage!=='unknown'?'selected':''}`} type="button" aria-label={`${x.customer} ${label} ${stageLabel}，点击选择试用进度`} aria-haspopup="dialog" disabled={!trialReady||!progressReady||x.potentialId==null} title="选择试用进度与方式" onClick={()=>setEditingProduct({customer:x.customer,id:x.potentialId!,product})}>{label}{stage!=='unknown'?' ✓':''}<span aria-hidden="true"> ▾</span></button><span className="rep-trial-previous">{stageLabel}</span></div>})}</div></td></tr>)}</tbody></table>{!rowCount&&<div className="rep-empty">没有符合条件的客户，请调整筛选。</div>}</div><div className="rep-pagination"><span>第 {page} / {pageCount} 页</span><button disabled={page<=1} onClick={()=>setPage(p=>p-1)}>上一页</button><button disabled={page>=pageCount} onClick={()=>setPage(p=>p+1)}>下一页</button></div></section>
  <footer className="page-footer"><span>客户复购跟进</span><span>{databaseSync?'跟进与成交状态以跟进清单为准':'源表未记录拜访进度或成交情况'}</span></footer></>}
{editingProduct&&<ProductEditor key={`${editingProduct.id}:${editingProduct.product}`} customer={editingProduct.customer} product={editingProduct.product} record={serverRows[`${editingProduct.id}:${editingProduct.product}`]} onClose={()=>setEditingProduct(null)} onSave={(payload,version)=>submitProgress(editingProduct.customer,editingProduct.product,payload,version)}/>}
{editingCustomer&&<CustomerEditor anchor={contactAnchor} contactsOnly={contactsOnly} customer={editingCustomer} onClose={()=>setEditingCustomer('')} onSaved={refreshCustomerData}/>} </main>;
}
