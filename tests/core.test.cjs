const {test}=require('node:test')
const assert=require('node:assert/strict')
const {mkdtempSync,rmSync}=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {backup,DatabaseSync}=require('node:sqlite')
const {totals,rupees,invoiceHtml,defaults,blankItem}=require('../dist/core')
const {Store}=require('../dist/db')
const item={...blankItem(),name:'Shaft',description:'Precision turned shaft',part:'S1',hsn:'8483',qty:'2.5',rate:'100.1234'}
const input={date:'2026-12-26',due:'2027-01-26',po:'',dc:'',terms:'',customer:{name:'Sample customer',address:'Chennai',gstin:''},items:[item],igst:false}

test('decimal billing, mixed tax, Indian number words, and optional invoice fields',()=>{
  const result=totals(input)
  assert.deepEqual(result,{rows:[{base:25031,cgst:2253,sgst:2253,igst:0}],base:25031,cgst:2253,sgst:2253,igst:0,total:29537})
  const odd=totals({igst:false,items:[{...item,qty:'1',rate:'0.03'}]})
  assert.deepEqual(odd.rows,[{base:3,cgst:0,sgst:1,igst:0}])
  assert.equal(totals({igst:true,items:[item,{...item,qty:'3',rate:'0.1',gst:'5'}]}).total,29569)
  assert.equal(rupees(123456789),'Rupees Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven and Eighty Nine Paise Only')
  assert.throws(()=>totals({...input,items:[{...item,qty:'-1'}]}),/non-negative/)
  const html=invoiceHtml({...input,number:40},defaults)
  assert.match(html,/INV-000040/)
  assert.match(html,/data:image\/png;base64/)
  assert.match(html,/HDFC0002064/)
  assert.doesNotMatch(html,/DC No\.|Your Order No\.|Remarks/)
  assert.match(invoiceHtml({...input,dc:'<script>'},defaults),/&lt;script&gt;/)
})

test('draft, numbering, product and customer persistence, payments, revisions and SQLite backup',async()=>{
  const root=mkdtempSync(join(tmpdir(),'invoice-db-test-'))
  const filename=join(root,'studio.sqlite')
  const archive=join(root,'backup.sqlite')
  let store
  try {
    store=new Store(filename)
    const cid=store.master('customers',input.customer)
    const pid=store.master('products',item)
    const draft=store.save({...input,customer:{...input.customer,id:cid}},'draft')
    assert.equal(draft.number,undefined)
    assert.equal(store.settings().next,40)
    const issued=store.save(draft,'issue')
    assert.equal(issued.number,40)
    assert.equal(store.settings().next,41)
    assert.throws(()=>store.save(issued,'draft'),/correction/)
    assert.throws(()=>store.saveSettings({...store.settings(),next:40}),/higher/)
    assert.throws(()=>store.payment(issued.id,{date:input.date,amount:'9999',note:''}),/outstanding/)
    store.payment(issued.id,{date:input.date,amount:'100.25',note:'Transfer'})
    assert.equal(store.get(issued.id).received,10025)
    assert.throws(()=>store.save({...issued,items:[{...item,rate:'1'}]},'revise','Too low'),/payments/)
    const corrected=store.save({...issued,po:'PO-40'},'revise','Purchase order added')
    assert.equal(corrected.version,3)
    assert.equal(store.details(issued.id).revisions[0].data.po,'')
    assert.throws(()=>store.save(issued,'revise','Stale'),/changed/)
    assert.equal(store.save(input,'issue').number,41)
    await backup(store.db,archive)
    store.db.close()
    store=new Store(filename)
    assert.equal(store.get(issued.id).po,'PO-40')
    assert.equal(store.master('customers')[0].id,cid)
    assert.equal(store.master('products')[0].id,pid)
    assert.equal(store.details(issued.id).payments[0].amount,10025)
    const restored=new DatabaseSync(archive,{readOnly:true})
    try{
      assert.equal(restored.prepare('SELECT COUNT(*) n FROM invoices').get().n,2)
      assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    } finally {restored.close()}
  } finally {
    store?.db.close()
    rmSync(root,{recursive:true,force:true})
  }
})


test('manual invoice numbers, uniqueness, and reservations after correction',()=>{
  const store=new Store(':memory:')
  try {
    const draft=store.save({...input,numberText:'INV-000057'},'draft')
    assert.equal(draft.numberText,'INV-000057')
    assert.equal(store.settings().next,40)
    const issued=store.save(draft,'issue')
    assert.equal(issued.number,57)
    assert.equal(store.settings().next,58)
    assert.throws(()=>store.save({...input,numberText:'57'},'issue'),/already been used/)
    assert.throws(()=>store.save({...input,numberText:'INV-NOT-A-NUMBER'},'issue'),/Enter an invoice number/)
    const corrected=store.save({...issued,numberText:'60'},'revise','Correct invoice number')
    assert.equal(corrected.number,60)
    assert.equal(store.get(issued.id).id,issued.id)
    assert.equal(store.settings().next,61)
    assert.equal(store.details(issued.id).revisions[0].data.number,57)
    assert.throws(()=>store.save({...input,numberText:'57'},'issue'),/already been used/)
    assert.equal(store.save({...input,numberText:'40'},'issue').number,40)
    assert.equal(store.save(input,'issue').number,61)
  } finally {store.db.close()}
})

test('delete drafts and issued invoices and release deleted numbers',()=>{
  const store=new Store(':memory:')
  try {
    const draft=store.save(input,'draft')
    store.remove(draft.id,draft.version)
    assert.deepEqual(store.list(),[])
    assert.throws(()=>store.get(draft.id),/no longer exists/)
    assert.equal(store.settings().next,40)
    const issued=store.save(input,'issue')
    const corrected=store.save({...issued,numberText:'42'},'revise','Correct the number')
    store.payment(issued.id,{date:input.date,amount:'1.00',note:'Bank'})
    assert.throws(()=>store.remove(issued.id,issued.version),/invoice changed/)
    store.remove(corrected.id,corrected.version)
    assert.deepEqual(store.list(),[])
    assert.throws(()=>store.get(issued.id),/no longer exists/)
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM payments WHERE invoice_id=?').get(issued.id).n,0)
    const retained=store.db.prepare('SELECT data FROM revisions WHERE invoice_id=? ORDER BY id').all(issued.id)
    assert.deepEqual(retained.map(row=>JSON.parse(row.data)),[{number:40},{number:42}])
    assert.equal(store.settings().next,42)
    assert.equal(store.save(input,'issue').number,42)
    assert.equal(store.save({...input,numberText:'40'},'issue').number,40)
    for(const numberText of ['40','42'])assert.throws(()=>store.save({...input,numberText},'issue'),/already been used/)
  } finally {store.db.close()}
})

test('rates entered in paise without a leading zero',()=>{
  const store=new Store(':memory:')
  try {
    const product={...item,rate:'.50',gst:'0'}
    assert.ok(store.master('products',product))
    const issued=store.save({...input,items:[{...product,qty:'3'}]},'issue')
    assert.equal(issued.total,150)
    assert.match(invoiceHtml(issued,defaults),/>0[.]50</)
    assert.equal(totals({...input,items:[{...product,rate:'.05',qty:'1'}]}).total,5)
    assert.throws(()=>totals({...input,items:[{...product,rate:'.',qty:'1'}]}),/non-negative number/)
  } finally {store.db.close()}
})

test('non-taxable invoices retain item rates without charging GST',()=>{
  const store=new Store(':memory:')
  try {
    const invoice=store.save({...input,igst:true,nonTaxable:true,items:[item,{...item,qty:'1',rate:'10',gst:''}]},'issue')
    const saved=store.get(invoice.id)
    assert.equal(saved.nonTaxable,true)
    assert.equal(saved.igst,false)
    assert.equal(saved.items[0].gst,'18')
    assert.equal(saved.total,26031)
    assert.deepEqual([totals(saved).cgst,totals(saved).sgst,totals(saved).igst],[0,0,0])
    assert.match(invoiceHtml(saved,defaults),/NON-TAXABLE INVOICE/)
    assert.match(invoiceHtml(saved,defaults),/GST \(not charged\)/)
    assert.doesNotMatch(invoiceHtml(saved,defaults),/CGST|SGST|IGST|GST 18%/)
    assert.throws(()=>store.save({...input,nonTaxable:'true'},'issue'),/Invalid tax treatment/)
    assert.equal(store.save(input,'issue').total,29537)
  } finally {store.db.close()}
})

test('an invoice number deleted by an earlier build can be reissued',()=>{
  const store=new Store(':memory:')
  try{
    const issued=store.save({...input,numberText:'41'},'issue')
    const next=store.settings()
    store.remove(issued.id,issued.version)
    store.db.prepare("UPDATE revisions SET reason='Number retained after deletion' WHERE invoice_id=?").run(issued.id)
    store.saveSettings(next)
    assert.equal(store.settings().next,42)
    assert.equal(store.save({...input,numberText:'41'},'issue').number,41)
    assert.throws(()=>store.save({...input,numberText:'41'},'issue'),/already been used/)
    assert.equal(store.save(input,'issue').number,42)
  } finally {store.db.close()}
})
