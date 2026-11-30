import {opsFetch} from './fetch';
import {useEffect,useState} from 'react';

type Fields={sale_name:string|null;contact_name:string|null};
type CustomerRecord={customer:string;customerId:number;fields:Fields;message?:string};

export default function CustomerEditor({customer,onClose,onSaved,anchor,contactsOnly=true}:{anchor?:{top:number;left:number};contactsOnly?:boolean;customer:string;onClose:()=>void;onSaved:()=>Promise<void>}){
 const [record,setRecord]=useState<CustomerRecord|null>(null),[sale,setSale]=useState(''),[contact,setContact]=useState('');
 const [busy,setBusy]=useState(true),[error,setError]=useState('');
 useEffect(()=>{let active=true;opsFetch(`/api/ops/repurchase/customer?customer=${encodeURIComponent(customer)}`,{cache:'no-store'}).then(async response=>{
  const body=await response.json() as CustomerRecord;if(!response.ok)throw new Error(body.message||'读取失败，请重试。');
  if(active){setRecord(body);setSale(body.fields.sale_name||'');setContact(body.fields.contact_name||'');}
 }).catch(e=>{if(active)setError(e instanceof Error?e.message:'读取失败，请重试。');}).finally(()=>{if(active)setBusy(false);});return()=>{active=false;};},[customer]);
 async function save(){
  if(!record)return;
  const fields:Partial<Record<keyof Fields,string>>={},expected:Partial<Fields>={};
  if(sale!==(record.fields.sale_name||'')){fields.sale_name=sale;expected.sale_name=record.fields.sale_name;}
  if(contact!==(record.fields.contact_name||'')){fields.contact_name=contact;expected.contact_name=record.fields.contact_name;}
  if(!Object.keys(fields).length){onClose();return;}
  setBusy(true);setError('');
  try{
   const response=await opsFetch('/api/ops/repurchase/customer',{method:'POST',headers:{'Content-Type':'application/json','X-Dashboard-Refresh':'1'},body:JSON.stringify({customer,customerId:record.customerId,fields,expected})});
   const body=await response.json() as CustomerRecord;
   if(!response.ok)throw new Error(body.message||'保存失败，请重新打开后检查。');
   try{await onSaved();onClose();}catch{setRecord(body);setError('资料已保存，但页面刷新失败，请关闭窗口并刷新后确认。');}
  }catch(e){setError(e instanceof Error?e.message:'保存失败，请重新打开后检查。');}finally{setBusy(false);}
 }
 return <div className="follow-overlay"><div className="follow-dialog rep-contact-dialog" style={anchor&&window.innerWidth>700?{position:'fixed',top:Math.max(16,Math.min(anchor.top,window.innerHeight-460)),left:Math.max(16,Math.min(anchor.left,window.innerWidth-560)),width:520,maxHeight:'calc(100vh - 32px)'}:undefined} role="dialog" aria-modal="true" aria-labelledby="customer-edit-title">
  <div className="follow-dialog-head"><div><h3 id="customer-edit-title">{contactsOnly?'编辑对接人与联系方式':'编辑客户资料'}</h3><p>{customer}</p></div><button type="button" className="follow-close" aria-label="关闭" disabled={busy} onClick={onClose}>×</button></div>
  {record?<div className="follow-form">{!contactsOnly&&<label className="follow-full">销售<input value={sale} maxLength={60} onChange={e=>setSale(e.target.value)} /></label>}<label className="follow-full">客户对接人与联系方式<textarea value={contact} maxLength={400} rows={5} onChange={e=>setContact(e.target.value)} /></label><p className="follow-full follow-hint">可同时修改姓名、电话或微信，已有联系人和备注均保留在下方。多个联系人用分号隔开；BI 联系人可加“【BI】”，未标注的归中台。例如：张三（微信）；【BI】李四（电话：13800138000）。请保留仍需要的联系人和备注。</p></div>:<p className="follow-hint">{busy?'正在读取客户资料…':'无法读取客户资料。'}</p>}
  {error&&<p className="follow-error" role="alert">{error}</p>}
  <div className="follow-dialog-actions"><button type="button" className="follow-secondary" disabled={busy} onClick={onClose}>取消</button><button type="button" className="follow-save" disabled={busy||!record} onClick={()=>void save()}>{busy?'处理中…':'保存资料'}</button></div>
 </div></div>;
}
