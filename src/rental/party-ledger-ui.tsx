'use client';
import {companyUrl} from '@/shared/company-client';
import {partyStatement,balanceText} from './party-ledger';
export default function PartyLedger({data,ledgerId,from,to,onOpen,onDelete}:{data:any;ledgerId:string;from:string;to:string;onOpen:(record:any)=>void;onDelete?:(record:any)=>void}){
 if(!ledgerId)return <p className="m-help">Select a party or account to see every posted entry and payment.</p>;
 const start=from||'1900-01-01',end=to||data.today;
 if(start>end)return <p className="alert error">From date must be on or before To date.</p>;
 const report=partyStatement(data.vouchers,ledgerId,start,end);
 const url='/api/rental/accounting/party-ledger?'+new URLSearchParams({ledger:ledgerId,start,end});
 return <><div className="m-row-actions"><a className="secondary" target="_blank" rel="noopener noreferrer" href={companyUrl(url+'&format=pdf')}>Print / PDF</a><a className="secondary" href={companyUrl(url+'&format=xlsx')}>Export Excel</a></div>
 <p className="m-help">Finalizing an invoice automatically charges this account. Credits and receipts reduce its balance. Reversal entries remain visible for audit. Amounts are INR.</p>
 <section className="m-panel m-table"><table><thead><tr>{['Date','Vhty','Reference','Particulars','Debit','Credit','Balance',...(onDelete?['Owner action']:[])].map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>
 <tr><th colSpan={6}>Opening Balance</th><td>{balanceText(report.opening)}</td></tr>
 {report.rows.map((r:any)=><tr key={r.id}><td>{r.date}</td><td>{r.type}</td><td><button className="text-button" onClick={()=>onOpen(data.vouchers.find((v:any)=>v.id===r.id))}>{r.reference}</button></td><td>{r.narration}</td><td>{Number(r.debit).toFixed(2)}</td><td>{Number(r.credit).toFixed(2)}</td><td>{balanceText(r.balance)}</td>{onDelete&&<td>{r.source_invoice_id?<small>Final invoice charge</small>:!data.vouchers.some((v:any)=>v.reverses_id===r.id)&&!data.vouchers.find((v:any)=>v.id===r.id)?.reverses_id?<button className="text-button" onClick={()=>onDelete(data.vouchers.find((v:any)=>v.id===r.id))}>Delete / cancel</button>:<small>Reversal recorded</small>}</td>}</tr>)}
 </tbody><tfoot><tr><th colSpan={4}>Closing Balance</th><th>{report.debit}</th><th>{report.credit}</th><th>{balanceText(report.closing)}</th></tr></tfoot></table></section></>;
}
