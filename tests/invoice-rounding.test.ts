import test from 'node:test';
import assert from 'node:assert/strict';
import {roundInvoice,roundDraft} from '../src/rental/invoice-rounding';
test('round payable after GST to nearest rupee, including exactly fifty paise',()=>{
 for(const [amount,grand_total,round_off] of [['1.32','1.00','-0.32'],['1.49','1.00','-0.49'],['1.50','2.00','0.50'],['1.63','2.00','0.37'],['2.00','2.00','0.00'],['0.32','0.00','-0.32']])assert.deepEqual(roundInvoice({subtotal:amount,gst_amount:'0.00'}),{subtotal:amount,gst_amount:'0.00',grand_total,round_off});
 assert.deepEqual(roundInvoice({subtotal:'100.28',gst_amount:'18.05'}),{subtotal:'100.28',gst_amount:'18.05',grand_total:'118.00',round_off:'-0.33'});
});
test('old drafts round without mutation and finalized invoices remain unchanged',()=>{
 const record={status:'DRAFT',grand_total:'1.63',snapshot:{subtotal:'1.63',gst_amount:'0',grand_total:'1.63'}};
 assert.equal(roundDraft(record).grand_total,'2.00');assert.equal(record.grand_total,'1.63');
 const final={...record,status:'FINAL'};assert.equal(roundDraft(final),final);
});
