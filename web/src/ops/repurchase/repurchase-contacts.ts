export type ContactTeam = 'BI' | '中台';
export type ContactDetail = {team:ContactTeam;contact:string;method:string};
export type ContactRow = {contact:string;method:string;contactDetails?:ContactDetail[]};

// Customer product groups and individual contact affiliations are independent.
export function projectContacts<T extends ContactRow>(row:T, view:string):T {
 if (!Array.isArray(row.contactDetails)) return row;
 const details = row.contactDetails.filter(x=>view==='bi'?x.team==='BI':view==='platform'?x.team==='中台':true);
 const join = (key:'contact'|'method') => Array.from(new Set(details.flatMap(x=>x[key].split('；')).filter(Boolean))).join('；');
 return {...row, contact:join('contact'), method:join('method'), contactDetails:details};
}
